/**
 * test_default_community.cjs
 * Regression suite verifying Default SNMP Community inheritance,
 * settings propagation to existing devices, custom per-device overrides,
 * and Prometheus SNMP target auth profile generation.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const {
  server,
  sessions,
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
              body: body ? JSON.parse(body) : {},
            });
          } catch {
            resolve({ statusCode: res.statusCode, body });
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
  console.log('🔐 STARTING DEFAULT SNMP COMMUNITY REGRESSION SUITE');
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
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const adminToken = crypto.randomBytes(16).toString('hex');
    sessions.set(adminToken, { username: 'admin_test', role: 'Admin', expires: Date.now() + 60000 });
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    };

    // Seed baseline defaultCommunity = 'public'
    const resetSettings = await makeRequest(`${baseUrl}/api/storage/settings`, {
      method: 'POST',
      headers: authHeaders,
      body: { settings: { defaultCommunity: 'public' } },
    });
    assert.strictEqual(resetSettings.statusCode, 200);

    // Seed:
    // 1) Legacy device stamped with community: 'public' (no hasCustomCommunity)
    // 2) New device using blank community (inherits default)
    // 3) Device with explicit custom override 'printer_secret'
    const seedDevices = await makeRequest(`${baseUrl}/api/storage/devices`, {
      method: 'POST',
      headers: authHeaders,
      body: {
        devices: [
          { ip: '10.10.1.10', name: 'SW-LEGACY-PUBLIC', type: 'l2switch', community: 'public' },
          { ip: '10.10.1.11', name: 'SW-INHERIT-BLANK', type: 'l2switch', community: '' },
          { ip: '10.10.1.12', name: 'SW-CUSTOM-OVR', type: 'l2switch', community: 'printer_secret', hasCustomCommunity: true },
        ],
      },
    });
    assert.strictEqual(seedDevices.statusCode, 200);

    // Step 1: Before changing Default SNMP Community, verify sanitized GET flags and target preview
    const getDevsBefore = await makeRequest(`${baseUrl}/api/storage/devices`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(getDevsBefore.statusCode, 200);
    const devBlankBefore = getDevsBefore.body.devices.find(d => d.ip === '10.10.1.11');
    const devCustomBefore = getDevsBefore.body.devices.find(d => d.ip === '10.10.1.12');
    assert.strictEqual(devBlankBefore.community, undefined, 'Frontend must never receive plaintext community');
    assert.strictEqual(devBlankBefore.hasCustomCommunity, false);
    assert.strictEqual(devCustomBefore.hasCustomCommunity, true);
    console.log('✅ Step 1 Passed: Sanitized device list exposes hasCustomCommunity without leaking secrets.');

    // Step 2: Change Default SNMP Community in settings to 'corp_ro_snmp'
    const updateSettingsRes = await makeRequest(`${baseUrl}/api/storage/settings`, {
      method: 'POST',
      headers: authHeaders,
      body: { settings: { defaultCommunity: 'corp_ro_snmp' } },
    });
    assert.strictEqual(updateSettingsRes.statusCode, 200);
    assert.strictEqual(updateSettingsRes.body.settings.hasDefaultCommunity, true);
    assert.strictEqual(updateSettingsRes.body.settings.defaultCommunity, '***');

    const targetsRes = await makeRequest(`${baseUrl}/api/storage/prometheus-targets`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(targetsRes.statusCode, 200);
    const snmpYaml = targetsRes.body.snmp || '';

    // 10.10.1.10 (legacy 'public' without override) & 10.10.1.11 (blank) must BOTH switch to corp_ro_snmp_v2
    assert(
      !snmpYaml.includes("auth: 'public_v2'"),
      `Legacy/blank devices must NOT stay stuck on public_v2:\n${snmpYaml}`
    );
    const corpMatches = snmpYaml.match(/auth: 'corp_ro_snmp_v2'/g) || [];
    assert.strictEqual(corpMatches.length, 2, 'Expected both default-following devices to use corp_ro_snmp_v2');
    assert(snmpYaml.includes("auth: 'printer_secret_v2'"), 'Explicit custom override must remain printer_secret_v2');
    console.log('✅ Step 2 Passed: Updating Default SNMP Community immediately updates existing default-following targets away from public_v2 while preserving custom overrides.');

    // Step 3: Clear custom override via clearCommunity: true -> device inherits corp_ro_snmp_v2
    const clearOvrRes = await makeRequest(`${baseUrl}/api/storage/devices`, {
      method: 'POST',
      headers: authHeaders,
      body: {
        devices: [
          { ip: '10.10.1.10', name: 'SW-LEGACY-PUBLIC', type: 'l2switch', hasCustomCommunity: false },
          { ip: '10.10.1.11', name: 'SW-INHERIT-BLANK', type: 'l2switch', hasCustomCommunity: false },
          { ip: '10.10.1.12', name: 'SW-CUSTOM-OVR', type: 'l2switch', clearCommunity: true },
        ],
      },
    });
    assert.strictEqual(clearOvrRes.statusCode, 200);

    const targetsAfterClear = await makeRequest(`${baseUrl}/api/storage/prometheus-targets`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const allCorpMatches = (targetsAfterClear.body.snmp || '').match(/auth: 'corp_ro_snmp_v2'/g) || [];
    assert.strictEqual(allCorpMatches.length, 3, 'All 3 devices should now inherit corp_ro_snmp_v2');
    console.log('✅ Step 3 Passed: Clearing custom override cleanly reverts device to Default SNMP Community.');

    sessions.delete(adminToken);
  } finally {
    gracefulShutdown('TEST_CLEANUP');
    if (server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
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
  console.log('🎉 ALL DEFAULT SNMP COMMUNITY TESTS PASSED!');
  console.log('====================================================');
  process.exit(0);
}

runTests().catch((err) => {
  console.error('❌ DEFAULT SNMP COMMUNITY TEST FAILED:', err);
  process.exit(1);
});
