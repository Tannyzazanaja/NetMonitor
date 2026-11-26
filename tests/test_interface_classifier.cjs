/**
 * Unit Verification Suite: Switch Interface Classifier & Exact Instance Regex
 * Covers Cisco SMB (SG/CBS), Cisco Catalyst (IOS-XE & 2960-X), HP/Aruba ProCurve, Ruckus ICX,
 * RFC 2863 notPresent stack slots, and PromQL IP prefix collision prevention.
 */
const assert = require('assert');
const path = require('path');
const { pathToFileURL } = require('url');

(async () => {
  const classifierUrl = pathToFileURL(path.resolve(__dirname, '../src/utils/interfaceClassifier.js')).href;
  const topologyUrl = pathToFileURL(path.resolve(__dirname, '../src/services/topologyEngine.js')).href;

  const {
    buildExactInstanceRegex,
    buildPromQLInstanceRegex,
    classifyInterface,
    formatInterfaceDisplayName,
    isPhysicalInterface,
  } = await import(classifierUrl);
  const { isPhysicalPort } = await import(topologyUrl);

  let passed = 0;
  let failed = 0;

  function test(name, fn) {
    try {
      fn();
      console.log(`✅ PASS: ${name}`);
      passed++;
    } catch (err) {
      console.error(`❌ FAIL: ${name} -> ${err.message}`);
      failed++;
    }
  }

  console.log('====================================================');
  console.log('🧪 Starting Interface Classifier Verification Suite');
  console.log('====================================================\n');

  test('1. buildExactInstanceRegex & buildPromQLInstanceRegex prevent IP prefix collisions', () => {
    const regexStr = buildExactInstanceRegex('192.168.111.1');
    const re = new RegExp(regexStr);
    assert.strictEqual(re.test('192.168.111.1'), true);
    assert.strictEqual(re.test('192.168.111.1:161'), true);
    assert.strictEqual(re.test('192.168.111.10'), false);
    assert.strictEqual(re.test('192.168.111.100'), false);
    assert.strictEqual(re.test('192.168.111.15'), false);
    assert.strictEqual(re.test('10.192.168.111.1'), false);

    // PromQL double-quoted string safety: \. must be double-escaped as \\.
    const promRegex = buildPromQLInstanceRegex('192.168.255.85');
    assert.strictEqual(promRegex, '^192\\\\.168\\\\.255\\\\.85(:.*)?$');
  });

  test('2. Cisco SMB (SW-WH5-CAN): physical gi1..gi52 kept, numeric VLANs (ifIndex 100000+) & virtuals excluded', () => {
    assert.deepStrictEqual(
      classifyInterface({ ifIndex: '1', name: 'gi1', descr: 'GigabitEthernet1', status: 1 }),
      { isPhysical: true, category: 'physical', categoryLabel: '' }
    );
    assert.deepStrictEqual(
      classifyInterface({ ifIndex: '52', name: 'gi52', descr: 'GigabitEthernet52', status: 2 }),
      { isPhysical: true, category: 'physical', categoryLabel: '' }
    );

    // Numeric VLANs at ifIndex >= 100000
    assert.deepStrictEqual(
      classifyInterface({ ifIndex: '100000', name: '1', descr: '1', status: 1 }),
      { isPhysical: false, category: 'vlan', categoryLabel: 'VLAN' }
    );
    assert.deepStrictEqual(
      classifyInterface({ ifIndex: '100129', name: '130', descr: '130', status: 1 }),
      { isPhysical: false, category: 'vlan', categoryLabel: 'VLAN' }
    );

    // Attached-digit virtuals & Cisco SMB internal ports
    assert.strictEqual(classifyInterface({ ifIndex: '7000', name: 'loopback1', descr: 'loopback1', status: 1 }).category, 'loopback');
    assert.strictEqual(classifyInterface({ ifIndex: '3000', name: 'tunnel1', descr: 'tunnel1', status: 2 }).category, 'tunnel');
    assert.strictEqual(classifyInterface({ ifIndex: '1800', name: 'bluetooth 0', descr: 'bluetooth 0', status: 2 }).category, 'virtual');
    assert.strictEqual(classifyInterface({ ifIndex: '8000', name: 'User Defined Port 1', descr: 'User Defined Port 1', status: 1 }).category, 'virtual');
    assert.strictEqual(classifyInterface({ ifIndex: '8000', name: 'MTPLAP point to point Port 1', descr: 'MTPLAP point to point Port 1', status: 1 }).category, 'virtual');
    assert.strictEqual(classifyInterface({ ifIndex: '20000', name: 'Logical-int 1', descr: 'Logical-int 1', status: 1 }).category, 'virtual');
    assert.strictEqual(classifyInterface({ ifIndex: '20000', name: 'WBANAT-int 1', descr: 'WBANAT-int 1', status: 1 }).category, 'virtual');
    assert.strictEqual(classifyInterface({ ifIndex: '1000', name: 'Port-Channel1', descr: 'Port-Channel1', status: 2 }).category, 'port_channel');
    assert.strictEqual(classifyInterface({ ifIndex: '9000', name: 'stack-port', descr: 'stack-port', status: 1 }).category, 'stack');
  });

  test('3. RFC 2863 ifOperStatus === 6 (notPresent) excludes unpopulated stack member slots', () => {
    const res = classifyInterface({ ifIndex: '53', name: 'gi2/0/1', descr: 'GigabitEthernet2/0/1', status: 6 });
    assert.strictEqual(res.isPhysical, false);
    assert.strictEqual(res.category, 'not_present');
    assert.strictEqual(res.categoryLabel, 'Not Present');
  });

  test('4. HP / Aruba ProCurve: numeric physical ports (1..52, low ifIndex) kept; VLAN120, DEFAULT_VLAN, TRK1, lo0 excluded', () => {
    assert.strictEqual(isPhysicalInterface('1', '', '1', '1', 1), true);
    assert.strictEqual(isPhysicalInterface('52', '', '52', '52', 2), true);
    assert.strictEqual(classifyInterface({ ifIndex: '221', name: 'VLAN120', descr: 'VLAN120', status: 1 }).category, 'vlan');
    assert.strictEqual(classifyInterface({ ifIndex: '102', name: 'DEFAULT_VLAN', descr: 'DEFAULT_VLAN', status: 1 }).category, 'vlan');
    assert.strictEqual(classifyInterface({ ifIndex: '54', name: 'TRK1', descr: 'TRK1', status: 2 }).category, 'port_channel');
    assert.strictEqual(classifyInterface({ ifIndex: '77', name: 'Trk24', descr: 'Trk24', status: 2 }).category, 'port_channel');
    assert.strictEqual(classifyInterface({ ifIndex: '4324', name: 'lo0', descr: 'Switch loopback interface', status: 1 }).category, 'loopback');
    assert.strictEqual(classifyInterface({ ifIndex: '53', name: 'CPU', descr: 'CPU Interface', status: 1 }).category, 'virtual');
  });

  test('5. Option A: Rear OOB Management ports excluded from front-panel physical count (Gi0/0, Fa0, management)', () => {
    assert.deepStrictEqual(
      classifyInterface({ ifIndex: '1', name: 'Gi0/0', descr: 'GigabitEthernet0/0', status: 2 }),
      { isPhysical: false, category: 'management', categoryLabel: 'Management' }
    );
    assert.deepStrictEqual(
      classifyInterface({ ifIndex: '14002', name: 'Fa0', descr: 'FastEthernet0', status: 2 }),
      { isPhysical: false, category: 'management', categoryLabel: 'Management' }
    );
    assert.deepStrictEqual(
      classifyInterface({ ifIndex: '49', name: 'management', descr: 'Management', status: 2 }),
      { isPhysical: false, category: 'management', categoryLabel: 'Management' }
    );
    // Front-panel ports remain physical
    assert.strictEqual(isPhysicalInterface('Gi1/0/1', '', 'GigabitEthernet1/0/1', '9', 1), true);
    assert.strictEqual(isPhysicalInterface('Gi0/1', '', 'GigabitEthernet0/1', '2', 1), true);
    assert.strictEqual(isPhysicalInterface('Fa0/1', '', 'FastEthernet0/1', '10001', 1), true);
    assert.strictEqual(isPhysicalInterface('Twe1/1/1', '', 'TwentyFiveGigE1/1/1', '41', 2), true);
    assert.strictEqual(isPhysicalInterface('Hu1/1/1', '', 'HundredGigE1/1/1', '57', 2), true);
    assert.strictEqual(isPhysicalInterface('ethernet1/1/1', '', 'GigabitEthernet1/1/1', '1', 1), true);
    assert.strictEqual(isPhysicalInterface('ethernet1/3/1', '', '10GigabitEthernet1/3/1', '129', 2), true);
  });

  test('6. Cisco Catalyst virtuals (Bl0/4 Bluetooth, Ap1/0/1 AppGigabitEthernet, Nu0, StackPort1) excluded', () => {
    assert.strictEqual(classifyInterface({ ifIndex: '2', name: 'Bl0/4', descr: 'Bluetooth0/4', status: 2 }).isPhysical, false);
    assert.strictEqual(classifyInterface({ ifIndex: '61', name: 'Ap1/0/1', descr: 'AppGigabitEthernet1/0/1', status: 1 }).isPhysical, false);
    assert.strictEqual(classifyInterface({ ifIndex: '3', name: 'Nu0', descr: 'Null0', status: 1 }).isPhysical, false);
    assert.strictEqual(classifyInterface({ ifIndex: '63', name: 'StackPort1', descr: 'StackPort1', status: 1 }).isPhysical, false);
    assert.strictEqual(classifyInterface({ ifIndex: '64', name: 'StackSub-St1-1', descr: 'StackSub-St1-1', status: 1 }).isPhysical, false);
  });

  test('7. topologyEngine.isPhysicalPort stays aligned with virtual & management exclusions', () => {
    assert.strictEqual(isPhysicalPort('Gi1/0/1'), true);
    assert.strictEqual(isPhysicalPort('ethernet1/2/1'), true);
    assert.strictEqual(isPhysicalPort('24'), true);
    assert.strictEqual(isPhysicalPort('Gi0/0'), false);
    assert.strictEqual(isPhysicalPort('Fa0'), false);
    assert.strictEqual(isPhysicalPort('management'), false);
    assert.strictEqual(isPhysicalPort('Bl0/4'), false);
    assert.strictEqual(isPhysicalPort('Ap1/0/1'), false);
    assert.strictEqual(isPhysicalPort('Logical-int 1'), false);
    assert.strictEqual(isPhysicalPort('WBANAT-int 1'), false);
    assert.strictEqual(isPhysicalPort('User Defined Port 1'), false);
    assert.strictEqual(isPhysicalPort('TRK1'), false);
    assert.strictEqual(isPhysicalPort('loopback1'), false);
    assert.strictEqual(isPhysicalPort('VLAN120'), false);
  });

  test('8. formatInterfaceDisplayName produces clean human-readable names across all vendors', () => {
    // HP/Aruba bare numeric physical port -> "Port X"
    assert.strictEqual(formatInterfaceDisplayName({ name: '1', category: 'physical', ifIndex: '1' }), 'Port 1');
    assert.strictEqual(formatInterfaceDisplayName({ name: '28', category: 'physical', ifIndex: '28' }), 'Port 28');
    // Cisco SMB bare numeric VLAN -> "VLAN X"
    assert.strictEqual(formatInterfaceDisplayName({ name: '1', category: 'vlan', ifIndex: '100000' }), 'VLAN 1');
    assert.strictEqual(formatInterfaceDisplayName({ name: '130', category: 'vlan', ifIndex: '100129' }), 'VLAN 130');
    // Cisco SMB lowercase prefixes -> standard Cisco capitalization
    assert.strictEqual(formatInterfaceDisplayName({ name: 'gi1', descr: 'GigabitEthernet1', category: 'physical' }), 'Gi1');
    assert.strictEqual(formatInterfaceDisplayName({ name: 'gi1/0/1', category: 'physical' }), 'Gi1/0/1');
    assert.strictEqual(formatInterfaceDisplayName({ name: 'te1/0/1', category: 'physical' }), 'Te1/0/1');
    assert.strictEqual(formatInterfaceDisplayName({ name: 'GigabitEthernet1', category: 'physical' }), 'Gi1');
    assert.strictEqual(formatInterfaceDisplayName({ name: 'TenGigabitEthernet1', category: 'physical' }), 'Te1');
    // Cisco Catalyst VLAN & ports
    assert.strictEqual(formatInterfaceDisplayName({ name: 'Vl109', category: 'vlan' }), 'VLAN 109');
    assert.strictEqual(formatInterfaceDisplayName({ name: 'VLAN-1', category: 'vlan' }), 'VLAN 1');
    assert.strictEqual(formatInterfaceDisplayName({ name: 'VLAN120', category: 'vlan' }), 'VLAN 120');
    assert.strictEqual(formatInterfaceDisplayName({ name: 'Gi1/0/1', category: 'physical' }), 'Gi1/0/1');
    // Ruckus ICX
    assert.strictEqual(formatInterfaceDisplayName({ name: 'ethernet1/1/1', category: 'physical' }), 'Ethernet 1/1/1');
    assert.strictEqual(formatInterfaceDisplayName({ name: 'ethernet1/3/1', category: 'physical' }), 'Ethernet 1/3/1');
    assert.strictEqual(formatInterfaceDisplayName({ name: 'management', category: 'management' }), 'Management');
    // Virtuals
    assert.strictEqual(formatInterfaceDisplayName({ name: 'loopback1', category: 'loopback' }), 'Loopback 1');
    assert.strictEqual(formatInterfaceDisplayName({ name: 'lo0', category: 'loopback' }), 'Loopback 0');
    assert.strictEqual(formatInterfaceDisplayName({ name: 'tunnel1', category: 'tunnel' }), 'Tunnel 1');
    assert.strictEqual(formatInterfaceDisplayName({ name: 'bluetooth 0', category: 'virtual' }), 'Bluetooth 0');
    assert.strictEqual(formatInterfaceDisplayName({ name: 'Trk24', category: 'port_channel' }), 'TRK24');
  });

  console.log('\n====================================================');
  console.log(`TOTAL TESTS: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
  console.log('====================================================');
  process.exit(failed > 0 ? 1 : 0);
})();
