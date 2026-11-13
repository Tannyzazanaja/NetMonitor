/**
 * test_multi_site.cjs
 * Unit & Integration Tests for Multi-Site Registry, Target Labels, and Switch Helpers
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const {
  server,
  sessions,
  generateTargetsYaml,
  resolveTargetPaths,
  gracefulShutdown,
} = require('../server/server.js');

const DB_FILE = path.join(__dirname, '..', 'data', 'db.json');

function makeRequest(url, options = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method: options.method || 'GET',
        headers: options.headers || {},
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          try {
            resolve({
              statusCode: res.statusCode,
              headers: res.headers,
              body: body ? JSON.parse(body) : {},
            });
          } catch {
            resolve({ statusCode: res.statusCode, headers: res.headers, body });
          }
        });
      }
    );
    req.on('error', reject);
    if (options.body) {
      req.write(typeof options.body === 'string' ? options.body : JSON.stringify(options.body));
    }
    req.end();
  });
}

async function runTests() {
  console.log('====================================================');
  console.log('🏭 STARTING MULTI-SITE & ALL-SWITCHES VERIFICATION SUITE');
  console.log('====================================================\n');

  const hadOriginalDb = fs.existsSync(DB_FILE);
  const originalDbRaw = hadOriginalDb ? fs.readFileSync(DB_FILE, 'utf8') : null;
  const targetPaths = resolveTargetPaths();
  const snapshotFiles = [targetPaths.blackboxFile, targetPaths.snmpFile].map((filePath) => ({
    filePath,
    existed: fs.existsSync(filePath),
    raw: fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null,
  }));

  try {
    // 1. Test siteUtils ESM helpers
    const siteUtils = await import('../src/services/siteUtils.js');

    const sites = [
      siteUtils.normalizeSite({
        id: 'site_fac1',
        name: 'Factory 1 Bangpoo',
        code: 'FAC1',
        color: '#00d4ff',
        subnets: ['10.10.0.0/16', '192.168.10.1-50'],
      }),
      siteUtils.normalizeSite({
        id: 'site_hq',
        name: 'Headquarters',
        code: 'HQ',
        color: '#10b981',
        subnets: ['172.16.1.0/24'],
      }),
    ];

    assert.strictEqual(siteUtils.findSiteBySubnet('10.10.5.25', sites)?.id, 'site_fac1', 'CIDR /16 match failed');
    assert.strictEqual(siteUtils.findSiteBySubnet('192.168.10.30', sites)?.id, 'site_fac1', 'IP range match failed');
    assert.strictEqual(siteUtils.findSiteBySubnet('172.16.1.99', sites)?.id, 'site_hq', 'CIDR /24 match failed');
    assert.strictEqual(siteUtils.findSiteBySubnet('8.8.8.8', sites), null, 'Unrelated IP should return null');

    assert.strictEqual(siteUtils.resolveDeviceSiteId({ ip: '10.10.1.1', siteId: 'site_fac1' }, sites), 'site_fac1');
    assert.strictEqual(siteUtils.resolveDeviceSiteId({ ip: '10.10.1.1', siteId: 'deleted_site' }, sites), siteUtils.UNASSIGNED_SITE_ID);

    assert.strictEqual(siteUtils.isSwitchDevice({ ip: '10.10.1.10', type: 'l2switch', name: 'SW-BP-01' }), true);
    assert.strictEqual(siteUtils.isSwitchDevice({ ip: '10.10.1.1', type: 'l3switch', name: 'CORE-BP-01', isCore: true }), true);
    assert.strictEqual(siteUtils.isSwitchDevice({ ip: '10.10.1.254', type: 'firewall', name: 'FW-BP-01' }), false);
    assert.strictEqual(siteUtils.isSwitchDevice({ ip: '10.10.1.253', type: 'router', name: 'RTR-WAN-01' }), false);
    assert.strictEqual(siteUtils.isSwitchDevice({ ip: '10.10.2.10', type: 'server', name: 'SRV-AD-01' }), false);
    console.log('✅ Step 1 Passed: siteUtils CIDR matching, fallback resolution & isSwitchDevice classification work accurately.');

    // 2. Test Prometheus Target YAML generation with site labels
    const yamlRes = generateTargetsYaml(
      [
        { ip: '10.10.1.10', name: 'SW-FAC1-01', type: 'l2switch', vendor: 'Cisco', location: 'Line-A', siteId: 'site_fac1' },
        { ip: '172.16.1.10', name: 'SW-HQ-01', type: 'l3switch', vendor: 'Aruba', location: 'MDF', siteId: 'site_missing' },
      ],
      { defaultCommunity: 'public', defaultModule: 'if_mib' },
      sites
    );
    assert(yamlRes.snmpYaml.includes("site_id: 'site_fac1'"), 'Expected site_id label in snmpYaml');
    assert(yamlRes.snmpYaml.includes("site: 'FAC1'"), 'Expected site code label in snmpYaml');
    assert(!yamlRes.snmpYaml.includes("site_id: 'site_missing'"), 'Missing site should not emit dangling site_id');
    console.log('✅ Step 2 Passed: generateTargetsYaml emits site_id & site labels cleanly.');

    // 3. Test HTTP /api/storage/sites CRUD, RBAC & Orphan Device Cleanup
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const viewerToken = crypto.randomBytes(16).toString('hex');
    const editorToken = crypto.randomBytes(16).toString('hex');
    sessions.set(viewerToken, { username: 'viewer_test', role: 'Viewer', expires: Date.now() + 60000 });
    sessions.set(editorToken, { username: 'editor_test', role: 'Editor', expires: Date.now() + 60000 });

    // Viewer blocked from POST /api/storage/sites
    const viewerPost = await makeRequest(`${baseUrl}/api/storage/sites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${viewerToken}` },
      body: { sites },
    });
    assert.strictEqual(viewerPost.statusCode, 403, 'Viewer must receive 403 on POST /api/storage/sites');

    // Editor saves devices and sites
    const saveDevs = await makeRequest(`${baseUrl}/api/storage/devices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${editorToken}` },
      body: {
        devices: [
          { ip: '10.10.1.10', name: 'SW-FAC1-01', type: 'l2switch', siteId: 'site_fac1' },
          { ip: '172.16.1.10', name: 'SW-HQ-01', type: 'l3switch', siteId: 'site_hq' },
        ],
      },
    });
    assert.strictEqual(saveDevs.statusCode, 200);

    const saveSites = await makeRequest(`${baseUrl}/api/storage/sites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${editorToken}` },
      body: { sites },
    });
    assert.strictEqual(saveSites.statusCode, 200);
    assert.strictEqual(saveSites.body.count, 2);

    // GET /api/storage/all includes sites
    const getAll = await makeRequest(`${baseUrl}/api/storage/all`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${viewerToken}` },
    });
    assert.strictEqual(getAll.statusCode, 200);
    assert.strictEqual(getAll.body.data.sites.length, 2);

    // Delete site_hq and confirm device siteId is safely cleared
    const deleteHqSite = await makeRequest(`${baseUrl}/api/storage/sites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${editorToken}` },
      body: { sites: [sites[0]] },
    });
    assert.strictEqual(deleteHqSite.statusCode, 200);
    assert.strictEqual(deleteHqSite.body.count, 1);

    const getAllAfter = await makeRequest(`${baseUrl}/api/storage/all`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${viewerToken}` },
    });
    const swFac1 = getAllAfter.body.data.devices.find(d => d.ip === '10.10.1.10');
    const swHq = getAllAfter.body.data.devices.find(d => d.ip === '172.16.1.10');
    assert.strictEqual(swFac1.siteId, 'site_fac1', 'Remaining site device keeps its siteId');
    assert.strictEqual(swHq.siteId, '', 'Deleted site device must clear orphaned siteId');
    console.log('✅ Step 3 Passed: /api/storage/sites RBAC, persistence, /all payload & orphan siteId cleanup verified.');

    sessions.delete(viewerToken);
    sessions.delete(editorToken);
  } finally {
    gracefulShutdown('TEST_CLEANUP');
    if (server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
    // Restore original db.json and generated target YAMLs cleanly so workspace state stays untouched
    if (hadOriginalDb && originalDbRaw !== null) {
      fs.writeFileSync(DB_FILE, originalDbRaw, 'utf8');
    } else if (!hadOriginalDb && fs.existsSync(DB_FILE)) {
      fs.unlinkSync(DB_FILE);
    }
    for (const snap of snapshotFiles) {
      if (snap.existed && snap.raw !== null) {
        fs.writeFileSync(snap.filePath, snap.raw, 'utf8');
      } else if (!snap.existed && fs.existsSync(snap.filePath)) {
        fs.unlinkSync(snap.filePath);
      }
    }
  }

  console.log('\n====================================================');
  console.log('🎉 ALL MULTI-SITE TESTS PASSED SUCCESSFULLY!');
  console.log('====================================================');
  process.exit(0);
}

runTests().catch((err) => {
  console.error('❌ MULTI-SITE TEST FAILED:', err);
  process.exit(1);
});
