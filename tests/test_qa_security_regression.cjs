/**
 * tests/test_qa_security_regression.cjs
 * Comprehensive Automated Regression Test Suite covering:
 * - P0 Security: BUG-001..BUG-007, BUG-010, BUG-LIVE-001 (including Dashboard ViewOnly preservation)
 * - P1 Data Accuracy & Backup: BUG-008, BUG-009, BUG-LIVE-002
 * - P2 Functional, RBAC & Backend: BUG-LIVE-003, BUG-LIVE-004, BUG-011..BUG-016
 * - P3 UI/UX, Responsive & API: BUG-017..BUG-022
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const yaml = require('js-yaml');

const ROOT = path.resolve(__dirname, '..');
const DB_FILE = path.join(ROOT, 'data', 'db.json');

// Snapshot existing data/db.json before tests and restore cleanly afterward
const originalDbExisted = fs.existsSync(DB_FILE);
const originalDbContent = originalDbExisted ? fs.readFileSync(DB_FILE, 'utf8') : null;

const {
  server,
  readDb,
  writeDb,
  sessions,
  getClientIp,
  loginAttemptsMap,
  loginUserAttemptsMap,
  generateTargetsYaml,
  devicePerfHistory,
  synthesizePerfHistorySeries,
  purgeDeletedDeviceTelemetry,
  MAX_QUERIES_PER_MINUTE,
} = require('../server/server.js');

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
        let raw = '';
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          let body = raw;
          try { body = raw ? JSON.parse(raw) : {}; } catch {}
          resolve({ statusCode: res.statusCode, headers: res.headers, body, raw });
        });
      }
    );
    req.on('error', reject);
    if (options.rawBody !== undefined) {
      req.write(options.rawBody);
    } else if (options.body !== undefined) {
      req.write(typeof options.body === 'string' ? options.body : JSON.stringify(options.body));
    }
    req.end();
  });
}

function extractSessionCookie(headers) {
  const setCookie = headers['set-cookie'];
  if (!setCookie) return '';
  const list = Array.isArray(setCookie) ? setCookie : [setCookie];
  const nm = list.find((c) => c.startsWith('nm_session='));
  return nm ? nm.split(';')[0] : '';
}

async function runTests() {
  console.log('==================================================================');
  console.log('🛡️  STARTING QA SECURITY, DATA ACCURACY & VIEWONLY REGRESSION SUITE');
  console.log('==================================================================\n');

  let passed = 0;
  let failed = 0;

  async function test(name, fn) {
    try {
      await fn();
      console.log(`  ✅ [PASS] ${name}`);
      passed++;
    } catch (err) {
      console.error(`  ❌ [FAIL] ${name}: ${err.message}`);
      failed++;
    }
  }

  // Ensure configured DB state for auth tests
  const seedDb = readDb();
  seedDb.settings = {
    ...(seedDb.settings || {}),
    isConfigured: true,
    orgName: 'QA Test NOC',
    dashboardShareKey: 'readonly',
    defaultCommunity: 'secret_comm_v2',
    wanInterface: 'Gi0/0/0',
    refreshInterval: 10,
  };
  seedDb.sites = [
    { id: 'site_hq', name: 'HQ Factory', code: 'HQ', color: '#00d4ff', subnets: ['10.0.0.0/24'] }
  ];
  seedDb.devices = [
    { ip: '10.0.0.10', name: 'SW-HQ-01', type: 'l2switch', category: 'endpoint', siteId: 'site_hq', community: '', hasCustomCommunity: false }
  ];
  seedDb.alert_rules = { cpuWarning: 82, memoryWarning: 88, tempWarning: 64, latencyWarning: 95 };
  seedDb.deletedIps = [];
  writeDb(seedDb);

  const TEST_PORT = 5097;
  const BASE = `http://127.0.0.1:${TEST_PORT}`;
  await new Promise((resolve) => server.listen(TEST_PORT, '127.0.0.1', resolve));

  const adminToken = crypto.randomBytes(32).toString('hex');
  const editorToken = crypto.randomBytes(32).toString('hex');
  const operatorToken = crypto.randomBytes(32).toString('hex');
  const viewerToken = crypto.randomBytes(32).toString('hex');

  sessions.set(adminToken, { username: 'qa_admin', name: 'QA Admin', role: 'Admin', expires: Date.now() + 300000 });
  sessions.set(editorToken, { username: 'qa_editor', name: 'QA Editor', role: 'Editor', expires: Date.now() + 300000 });
  sessions.set(operatorToken, { username: 'qa_operator', name: 'QA Operator', role: 'Operator', expires: Date.now() + 300000 });
  sessions.set(viewerToken, { username: 'qa_viewer', name: 'QA Viewer', role: 'Viewer', expires: Date.now() + 300000 });

  const authHeader = (tok) => ({ Cookie: `nm_session=${tok}`, 'Content-Type': 'application/json' });

  // ── P0 SECURITY TESTS ───────────────────────────────────────────────────
  console.log('[P0] Critical & High Security Tests:');

  await test('BUG-001 & BUG-LIVE-001: Nginx /api/prometheus/ proxies via Node.js backend + OWASP headers in HTTP & HTTPS', () => {
    const nginx = fs.readFileSync(path.join(ROOT, 'config/nginx/netmonitor.conf'), 'utf8');
    assert.ok(!nginx.includes('upstream prometheus_backend'), 'Direct prometheus_backend upstream must be removed');
    assert.ok(!nginx.includes('proxy_pass http://prometheus_backend'), 'Direct proxy_pass to prometheus_backend must be removed');
    assert.ok(nginx.includes('proxy_pass http://netmonitor_backend/api/prometheus/;'), '/api/prometheus/ must route through netmonitor_backend');
    assert.ok(nginx.includes('proxy_read_timeout 60s;'), '/api/prometheus/ must preserve 60s timeout');
    for (const hdr of ['X-Frame-Options', 'X-Content-Type-Options', 'Referrer-Policy', 'Permissions-Policy', 'Content-Security-Policy']) {
      const matches = nginx.match(new RegExp(hdr, 'g')) || [];
      assert.ok(matches.length >= 2, `Expected ${hdr} in both HTTP and HTTPS blocks (found ${matches.length})`);
    }
  });

  await test('BUG-002: POST /api/storage/settings hashes emergencyPassword without saving plaintext, and readDb auto-migrates legacy plaintext', async () => {
    const res = await makeRequest(`${BASE}/api/storage/settings`, {
      method: 'POST',
      headers: authHeader(adminToken),
      body: { emergencyPassword: 'SuperSecretBreakGlass99!' },
    });
    assert.strictEqual(res.statusCode, 200);
    const rawDisk = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    assert.strictEqual(rawDisk.settings.emergencyPassword, undefined, 'Plaintext emergencyPassword MUST NOT be written to db.json');
    assert.ok(rawDisk.settings.emergencyPasswordHash && rawDisk.settings.emergencyPasswordHash.length === 128, 'PBKDF2-SHA512 hash must exist');
    assert.ok(rawDisk.settings.emergencyPasswordSalt && rawDisk.settings.emergencyPasswordSalt.length >= 16, 'Salt must exist');

    // Simulate legacy plaintext in db.json and test readDb() auto-migration
    rawDisk.settings.emergencyPassword = 'OldPlaintextPassword!';
    delete rawDisk.settings.emergencyPasswordHash;
    delete rawDisk.settings.emergencyPasswordSalt;
    fs.writeFileSync(DB_FILE, JSON.stringify(rawDisk, null, 2));

    const migrated = readDb();
    assert.strictEqual(migrated.settings.emergencyPassword, undefined, 'readDb() must strip legacy plaintext');
    assert.ok(migrated.settings.emergencyPasswordHash, 'readDb() must hash legacy plaintext');
    const diskAfterMigrate = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    assert.strictEqual(diskAfterMigrate.settings.emergencyPassword, undefined, 'Disk db.json must be scrubbed after auto-migration');
  });

  await test('BUG-003: /api/topology requires Auth on GET (401) and Editor on POST (401 unauth, 403 viewer, never 500)', async () => {
    const unauthGet = await makeRequest(`${BASE}/api/topology`);
    assert.strictEqual(unauthGet.statusCode, 401);

    const unauthPost = await makeRequest(`${BASE}/api/topology`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { nodes: [], edges: [] },
    });
    assert.strictEqual(unauthPost.statusCode, 401);

    const viewerPost = await makeRequest(`${BASE}/api/topology`, {
      method: 'POST',
      headers: authHeader(viewerToken),
      body: { nodes: [], edges: [] },
    });
    assert.strictEqual(viewerPost.statusCode, 403);

    const editorPost = await makeRequest(`${BASE}/api/topology`, {
      method: 'POST',
      headers: authHeader(editorToken),
      body: { nodes: [], edges: [] },
    });
    assert.strictEqual(editorPost.statusCode, 200);
  });

  await test('BUG-004 & BUG-010: /api/targets/sync & /api/prometheus/sync-targets require POST + Editor (401 unauth, 405 GET, 403 Viewer, 200 Editor)', async () => {
    for (const ep of ['/api/targets/sync', '/api/prometheus/sync-targets']) {
      const getRes = await makeRequest(`${BASE}${ep}`, { headers: authHeader(adminToken) });
      assert.strictEqual(getRes.statusCode, 405, `GET ${ep} must return 405`);

      const unauthPost = await makeRequest(`${BASE}${ep}`, { method: 'POST' });
      assert.strictEqual(unauthPost.statusCode, 401, `Unauth POST ${ep} must return 401`);

      const viewerPost = await makeRequest(`${BASE}${ep}`, { method: 'POST', headers: authHeader(viewerToken) });
      assert.strictEqual(viewerPost.statusCode, 403, `Viewer POST ${ep} must return 403`);

      const editorPost = await makeRequest(`${BASE}${ep}`, { method: 'POST', headers: authHeader(editorToken) });
      assert.strictEqual(editorPost.statusCode, 200, `Editor POST ${ep} must return 200`);
      assert.strictEqual(editorPost.body.ok, true);
    }
  });

  await test('BUG-005: Hardened Dashboard ViewOnly (?share=readonly) blocks direct query bypass, enforces strict scope, and allows key rotation', async () => {
    // 1. Direct ?share=readonly without session cookie MUST return 401
    const leakSettings = await makeRequest(`${BASE}/api/storage/settings?share=readonly`);
    assert.strictEqual(leakSettings.statusCode, 401, 'Direct /api/storage/settings?share=readonly must be 401');

    const leakTargets = await makeRequest(`${BASE}/api/storage/prometheus-targets?share=readonly`);
    assert.strictEqual(leakTargets.statusCode, 401, 'Direct /api/storage/prometheus-targets?share=readonly must be 401');

    // 2. Establish ViewOnly session via POST /api/auth/share-session
    const shareRes = await makeRequest(`${BASE}/api/auth/share-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { shareKey: 'readonly' },
    });
    assert.strictEqual(shareRes.statusCode, 200);
    assert.strictEqual(shareRes.body.user?.isShared, true);
    const shareCookie = extractSessionCookie(shareRes.headers);
    assert.ok(shareCookie.startsWith('nm_session=share_'), 'Must issue nm_session cookie');

    // 3. Verify ALL Dashboard ViewOnly endpoints work (200 / no 401 or 403)
    const meRes = await makeRequest(`${BASE}/api/auth/me`, { headers: { Cookie: shareCookie } });
    assert.strictEqual(meRes.statusCode, 200);
    assert.strictEqual(meRes.body.user?.isShared, true);

    const allRes = await makeRequest(`${BASE}/api/storage/all`, { headers: { Cookie: shareCookie } });
    assert.strictEqual(allRes.statusCode, 200);
    assert.ok(Array.isArray(allRes.body.data.devices), 'ViewOnly /api/storage/all must return devices');
    assert.ok(Array.isArray(allRes.body.data.sites), 'ViewOnly /api/storage/all must return sites');
    assert.strictEqual(allRes.body.data.settings.orgName, 'QA Test NOC');
    assert.strictEqual(allRes.body.data.settings.prometheusUrl, undefined, 'ViewOnly must NOT leak prometheusUrl');
    assert.strictEqual(allRes.body.data.settings.grafanaUrl, undefined, 'ViewOnly must NOT leak grafanaUrl');
    assert.strictEqual(allRes.body.data.settings.defaultCommunity, undefined, 'ViewOnly must NOT leak defaultCommunity');
    assert.strictEqual(allRes.body.data.settings.dashboardShareKey, undefined, 'ViewOnly must NOT leak dashboardShareKey');
    assert.strictEqual(allRes.body.data.topology, undefined, 'ViewOnly must NOT leak topology');

    const perfRes = await makeRequest(`${BASE}/api/storage/device_performance`, { headers: { Cookie: shareCookie } });
    assert.strictEqual(perfRes.statusCode, 200);

    const trafficRes = await makeRequest(`${BASE}/api/traffic`, { headers: { Cookie: shareCookie } });
    assert.strictEqual(trafficRes.statusCode, 200);

    const alertsRes = await makeRequest(`${BASE}/api/alerts/active`, { headers: { Cookie: shareCookie } });
    assert.strictEqual(alertsRes.statusCode, 200);

    const promAllowed = await makeRequest(`${BASE}/api/prometheus/api/v1/query?query=up`, { headers: { Cookie: shareCookie } });
    assert.ok(promAllowed.statusCode === 200 || promAllowed.statusCode === 502, `Allowed Prometheus query must not be 401/403 (got ${promAllowed.statusCode})`);

    // 4. Verify restricted endpoints return 403 Forbidden for isShared session
    for (const forbiddenEp of [
      '/api/storage/settings',
      '/api/storage/prometheus-targets',
      '/api/topology',
      '/api/alerts/history',
      '/api/admin/backup',
      '/api/prometheus/api/v1/targets',
    ]) {
      const fRes = await makeRequest(`${BASE}${forbiddenEp}`, { headers: { Cookie: shareCookie } });
      assert.strictEqual(fRes.statusCode, 403, `Shared session must get 403 on ${forbiddenEp}, got ${fRes.statusCode}`);
    }

    // 5. Rotate dashboardShareKey -> old 'readonly' rejected with 403, new key accepted with 200
    const rotRes = await makeRequest(`${BASE}/api/storage/settings`, {
      method: 'POST',
      headers: authHeader(adminToken),
      body: { dashboardShareKey: 'tv-wallboard-2026' },
    });
    assert.strictEqual(rotRes.statusCode, 200);

    // Old share cookie was revoked on rotation
    const revokedCheck = await makeRequest(`${BASE}/api/auth/me`, { headers: { Cookie: shareCookie } });
    assert.strictEqual(revokedCheck.statusCode, 401, 'Existing shared sessions must be revoked after key rotation');

    const oldKeyRes = await makeRequest(`${BASE}/api/auth/share-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { shareKey: 'readonly' },
    });
    assert.strictEqual(oldKeyRes.statusCode, 403, 'Old readonly key must be rejected with 403 after rotation');

    const newKeyRes = await makeRequest(`${BASE}/api/auth/share-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { shareKey: 'tv-wallboard-2026' },
    });
    assert.strictEqual(newKeyRes.statusCode, 200, 'New rotated dashboardShareKey must work');
  });

  await test('BUG-006: POST /api/setup/complete sanitizes settings and does not leak hash, salt, or plaintext community', async () => {
    const res = await makeRequest(`${BASE}/api/setup/complete`, {
      method: 'POST',
      headers: authHeader(adminToken),
      body: {
        orgName: 'QA Hardened Org',
        defaultCommunity: 'super_secret_snmp',
        adminUsername: 'admin',
        adminPassword: 'SetupPassword99!',
      },
    });
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.settings.emergencyPasswordHash, undefined, 'Hash must not be leaked');
    assert.strictEqual(res.body.settings.emergencyPasswordSalt, undefined, 'Salt must not be leaked');
    assert.strictEqual(res.body.settings.defaultCommunity, '***', 'Community must be masked');
    assert.strictEqual(res.body.settings.emergencyPassword, '***', 'Emergency password must be masked');
  });

  await test('BUG-007: generateTargetsYaml prevents YAML newline/control-char injection', () => {
    const { snmpYaml, blackboxYaml } = generateTargetsYaml(
      [
        {
          ip: '10.1.1.5',
          name: "SW-Evil'\n    injected_key: 'pwned",
          type: 'switch\r\n  - targets:',
          vendor: 'Cisco\tInc',
          location: 'Room1\nLine2',
          siteId: 's1',
        },
      ],
      { defaultCommunity: 'public', defaultModule: 'if_mib' },
      [{ id: 's1', name: "Plant1\n    evil: '1'", code: 'P1\nX' }]
    );
    const parsedSnmp = yaml.load(snmpYaml);
    const parsedBb = yaml.load(blackboxYaml);
    assert.strictEqual(Array.isArray(parsedSnmp), true);
    assert.strictEqual(parsedSnmp.length, 1, 'Injected newline must not create extra YAML target entries');
    assert.strictEqual(parsedSnmp[0].labels.injected_key, undefined, 'Must not contain injected YAML label');
    assert.strictEqual(parsedSnmp[0].labels.evil, undefined, 'Must not contain injected site label');
    assert.strictEqual(parsedBb.length, 1);
  });

  // ── P1 DATA ACCURACY & BACKUP INTEGRITY TESTS ───────────────────────────
  console.log('\n[P1] Data Accuracy & Backup Integrity Tests:');

  await test('BUG-008: DashboardView does not hardcode 247.30 Mbps and resets to null (No Data) when offline', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/components/dashboard/DashboardView.jsx'), 'utf8');
    assert.ok(!src.includes('totalBandwidth: 247.3'), 'Hardcoded 247.3 Mbps must be removed');
    assert.ok(!src.includes('currentIn: 184.5'), 'Hardcoded 184.5 Mbps must be removed');
    assert.ok(src.includes("status === 'no_data'"), 'Must handle SSE no_data reset');
  });

  await test('BUG-LIVE-002: Analytics Latency Trend (RTT) PromQL filters probe_success == 1', async () => {
    const mod = await import(pathToFileURL(path.join(ROOT, 'src/services/analyticsService.js')).href);
    const q = mod.ANALYTICS_MODULES.latency.query;
    assert.ok(q.includes('probe_success') && q.includes('== 1'), `Latency query must filter probe_success == 1, got: ${q}`);
  });

  await test('BUG-009: Backup & Restore preserves Multi-Site (sites) and alert_rules (and never exports plaintext emergencyPassword)', async () => {
    const bkRes = await makeRequest(`${BASE}/api/admin/backup`, { headers: authHeader(adminToken) });
    assert.strictEqual(bkRes.statusCode, 200);
    const backup = bkRes.body.backup;
    assert.ok(Array.isArray(backup.data.sites) && backup.data.sites.length === 1, 'Backup must include sites');
    assert.strictEqual(backup.data.sites[0].id, 'site_hq');
    assert.ok(backup.data.alert_rules && backup.data.alert_rules.cpuWarning === 82, 'Backup must include alert_rules');
    assert.strictEqual(backup.data.settings.emergencyPassword, undefined, 'Backup must not leak plaintext emergencyPassword');

    // Wipe sites & alert_rules in DB, then restore from backup
    const wiped = readDb();
    wiped.sites = [];
    wiped.alert_rules = { cpuWarning: 50 };
    writeDb(wiped);

    const restRes = await makeRequest(`${BASE}/api/admin/restore`, {
      method: 'POST',
      headers: authHeader(adminToken),
      body: { backup },
    });
    assert.strictEqual(restRes.statusCode, 200);

    const after = readDb();
    assert.strictEqual(after.sites.length, 1, 'Restore must bring back sites');
    assert.strictEqual(after.sites[0].id, 'site_hq');
    assert.strictEqual(after.alert_rules.cpuWarning, 82, 'Restore must bring back alert_rules');
  });

  // ── P2 FUNCTIONAL, RBAC & BACKEND DEFECTS ───────────────────────────────
  console.log('\n[P2] Functional, RBAC & Backend Defect Tests:');

  await test('BUG-LIVE-003 & BUG-LIVE-004: l2switch/l3switch/accessswitch classify as network with mutually exclusive counts & unified warning logic', async () => {
    const siteUtils = await import(pathToFileURL(path.join(ROOT, 'src/services/siteUtils.js')).href);
    const fleet = [
      { ip: '10.0.0.1', name: 'SW-L2', type: 'l2switch', category: 'endpoint', status: 'online', cpu: 85 },
      { ip: '10.0.0.2', name: 'SW-L3', type: 'l3switch', category: 'endpoint', status: 'online', cpu: 20 },
      { ip: '10.0.0.3', name: 'SW-ACC', type: 'accessswitch', category: 'endpoint', status: 'offline', cpu: 99 },
      { ip: '10.0.0.4', name: 'SRV-01', type: 'server', category: 'server', status: 'online', cpu: 10 },
      { ip: '10.0.0.5', name: 'PC-01', type: 'computer', category: 'endpoint', status: 'online', cpu: 10 },
    ];
    let net = 0, srv = 0, end = 0;
    fleet.forEach((d) => {
      const c = siteUtils.resolveDeviceCategory(d);
      if (c === 'network') net++;
      else if (c === 'server') srv++;
      else end++;
    });
    assert.strictEqual(net, 3, 'All 3 switch variants must classify as network');
    assert.strictEqual(srv, 1);
    assert.strictEqual(end, 1);
    assert.strictEqual(net + srv + end, fleet.length, 'Categories must be mutually exclusive and sum to total');

    assert.strictEqual(siteUtils.isDeviceWarning(fleet[0], { cpuWarning: 80 }), true, 'CPU 85 >= 80 must be warning');
    assert.strictEqual(siteUtils.isDeviceWarning(fleet[0], { cpuWarning: 90 }), false, 'CPU 85 < 90 must not be warning');
    assert.strictEqual(siteUtils.isDeviceWarning(fleet[2], { cpuWarning: 80 }), false, 'Offline device must not be counted as warning');
  });

  await test('BUG-011: Deleted devices are excluded from synthesizePerfHistorySeries and purged on deletion', () => {
    const now = Date.now();
    devicePerfHistory['10.99.99.99'] = [{ t: now - 5000, cpu: 55, mem: 44 }];
    const series = synthesizePerfHistorySeries(true, Math.floor((now - 60000) / 1000), Math.floor(now / 1000));
    assert.ok(!series.some((s) => s.metric.instance === '10.99.99.99'), 'Unlisted/deleted IP must not appear in Analytics synthesis');
    purgeDeletedDeviceTelemetry(['10.99.99.99']);
    assert.strictEqual(devicePerfHistory['10.99.99.99'], undefined);
  });

  await test('BUG-012 & BUG-022: Export YAML button reachable, no duplicate ➕, Desktop username maxWidth expanded, LoginPage uses <h1>', () => {
    const dm = fs.readFileSync(path.join(ROOT, 'src/components/devices/DeviceManagerView.jsx'), 'utf8');
    assert.ok(dm.includes('onOpenExportYaml') && dm.includes('Export YAML'), 'DeviceManagerView must expose Export YAML button');
    assert.ok(!dm.includes('➕ เพิ่มอุปกรณ์'), 'Duplicate ➕ emoji must be removed');

    const nav = fs.readFileSync(path.join(ROOT, 'src/components/common/Navbar.jsx'), 'utf8');
    assert.ok(nav.includes('maxWidth: 180'), 'Navbar username maxWidth must be expanded');

    const login = fs.readFileSync(path.join(ROOT, 'src/components/auth/LoginPage.jsx'), 'utf8');
    assert.ok(login.includes('<h1 '), 'LoginPage must use <h1> heading');
  });

  await test('BUG-013 & BUG-014: Query quota >= 180/min, X-Forwarded-For ignored from untrusted peers, and login rate-limited per username', async () => {
    assert.ok(MAX_QUERIES_PER_MINUTE >= 180, `Expected MAX_QUERIES_PER_MINUTE >= 180, got ${MAX_QUERIES_PER_MINUTE}`);

    const untrustedIp = getClientIp({
      socket: { remoteAddress: '203.0.113.50' },
      headers: { 'x-forwarded-for': '1.2.3.4' },
    });
    assert.strictEqual(untrustedIp, '203.0.113.50', 'Must ignore spoofed X-Forwarded-For from untrusted peer');

    const trustedIp = getClientIp({
      socket: { remoteAddress: '127.0.0.1' },
      headers: { 'x-forwarded-for': '198.51.100.77, 10.0.0.1' },
    });
    assert.strictEqual(trustedIp, '198.51.100.77', 'Must trust X-Forwarded-For from loopback Nginx proxy');

    // Per-username brute-force protection across different spoofed IPs
    loginAttemptsMap.clear();
    loginUserAttemptsMap.clear();
    for (let i = 0; i < 5; i++) {
      await makeRequest(`${BASE}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `198.51.100.${i + 10}` },
        body: { username: 'victim_user', password: 'wrong', isEmergency: true },
      });
    }
    const sixth = await makeRequest(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.99' },
      body: { username: 'victim_user', password: 'wrong', isEmergency: true },
    });
    assert.strictEqual(sixth.statusCode, 429, '6th attempt on same username from different IP must be rate-limited (429)');
    loginAttemptsMap.clear();
    loginUserAttemptsMap.clear();
  });

  await test('BUG-015: Operator role is consistently permitted on Editor write endpoints (topology & devices)', async () => {
    const topoRes = await makeRequest(`${BASE}/api/topology`, {
      method: 'POST',
      headers: authHeader(operatorToken),
      body: { nodes: [], edges: [] },
    });
    assert.strictEqual(topoRes.statusCode, 200, 'Operator must be allowed to save topology');

    const devRes = await makeRequest(`${BASE}/api/storage/devices`, {
      method: 'POST',
      headers: authHeader(operatorToken),
      body: { devices: seedDb.devices },
    });
    assert.strictEqual(devRes.statusCode, 200, 'Operator must be allowed to save devices');
  });

  await test('BUG-016: Backend /api/auth/status & /api/setup/test-connection health-check endpoints work cleanly', async () => {
    const statusRes = await makeRequest(`${BASE}/api/auth/status`);
    assert.strictEqual(statusRes.statusCode, 200);
    assert.strictEqual(statusRes.body.ok, true);
    assert.ok(typeof statusRes.body.grafana?.online === 'boolean');

    const badTest = await makeRequest(`${BASE}/api/setup/test-connection`, {
      method: 'POST',
      headers: authHeader(adminToken),
      body: { type: 'prometheus', url: 'not-a-url' },
    });
    assert.strictEqual(badTest.statusCode, 400);
  });

  // ── P3 UI/UX, RESPONSIVE & API POLISH ───────────────────────────────────
  console.log('\n[P3] UI/UX, Responsive & API Polish Tests:');

  await test('BUG-017 & BUG-019: Collapsed sidebar gutter is 0px & mobile toast positioning rules present', () => {
    const css = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');
    assert.ok(/\.app-container\.collapsed-sidebar\s+\.main-content\s*\{\s*margin-left:\s*0;/.test(css), 'Collapsed sidebar margin-left must be 0');
    assert.ok(css.includes('@media (max-width: 640px)') && css.includes('.toast-container'), 'Mobile responsive toast positioning must exist');
  });

  await test('BUG-020 & BUG-021: Malformed JSON -> 400, Oversized scan (>512 IPs) -> 400, DELETE /api/storage/devices -> 405', async () => {
    const badJson = await makeRequest(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      rawBody: '{bad json',
    });
    assert.strictEqual(badJson.statusCode, 400, 'Malformed JSON on /api/auth/login must return 400, not 500');

    const bigScan = await makeRequest(`${BASE}/api/storage/scan`, {
      method: 'POST',
      headers: authHeader(editorToken),
      body: { ipRange: '10.0.1.0/24,10.0.2.0/24,10.0.3.0/24' }, // 762 IPs > 512
    });
    assert.strictEqual(bigScan.statusCode, 400, 'Oversized scan (>512 IPs) must return 400, not 500');

    const delDev = await makeRequest(`${BASE}/api/storage/devices`, {
      method: 'DELETE',
      headers: authHeader(editorToken),
    });
    assert.strictEqual(delDev.statusCode, 405, 'DELETE /api/storage/devices must return 405');
  });

  console.log('\n==================================================================');
  console.log(`TOTAL QA REGRESSION TESTS: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
  console.log('==================================================================\n');

  // Restore original data/db.json cleanly
  try {
    if (originalDbExisted && originalDbContent !== null) {
      fs.writeFileSync(DB_FILE, originalDbContent, 'utf8');
    }
  } catch (e) {
    console.warn('Warning: could not restore original db.json:', e.message);
  }

  server.close();
  process.exit(failed > 0 ? 1 : 0);
}

runTests().catch((err) => {
  try {
    if (originalDbExisted && originalDbContent !== null) {
      fs.writeFileSync(DB_FILE, originalDbContent, 'utf8');
    }
  } catch {}
  console.error('Uncaught error in QA regression suite:', err);
  process.exit(1);
});
