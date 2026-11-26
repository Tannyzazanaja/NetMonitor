/**
 * Switch Interface Classifier & PromQL Instance Matcher
 *
 * Accurately separates physical front-panel LAN/SFP switch ports from:
 * - Unpopulated stack slots (RFC 2863 ifOperStatus === 6 / notPresent)
 * - Cisco SMB (SG/CBS/SF) numeric VLAN interfaces (ifIndex >= 1000, e.g. 100000+)
 * - VLAN / SVI interfaces (VLAN120, VLAN-1, DEFAULT_VLAN, Vl1)
 * - Link Aggregation / Port-Channel / Trunk (Po1, Port-Channel1, LAG, TRK1, Trk24)
 * - Loopback, Null, Tunnel, Stack, Bluetooth, CPU, AppGigabitEthernet, Cisco SMB logical/dummy ports
 * - Rear Out-of-Band Management ports (Gi0/0, Fa0, management, mgmt, oob)
 */

/**
 * Build an exact regex matching a specific switch IP (with optional :port suffix),
 * preventing IP prefix collisions (e.g. 192.168.111.1 matching 192.168.111.10).
 */
export function buildExactInstanceRegex(ip) {
  const clean = String(ip || '').trim().replace(/:\d+$/, '');
  if (!clean) return '';
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return `^${escaped}(:.*)?$`;
}

/**
 * Build a PromQL double-quoted-string-safe exact instance regex.
 * In PromQL double-quoted strings ("..."), backslashes must be doubled (e.g. \\.)
 * so PromQL passes \. to RE2 instead of throwing "unknown escape sequence".
 */
export function buildPromQLInstanceRegex(ip) {
  return buildExactInstanceRegex(ip).replace(/\\/g, '\\\\');
}

/**
 * Classify a switch interface from SNMP / Prometheus metadata.
 *
 * @param {object} info
 * @param {string|number} [info.ifIndex]
 * @param {string} [info.name]
 * @param {string} [info.descr]
 * @param {string} [info.alias]
 * @param {number} [info.status] - RFC 2863 ifOperStatus (1=up, 2=down, 6=notPresent)
 * @returns {{ isPhysical: boolean, category: string, categoryLabel: string }}
 */
export function classifyInterface({
  ifIndex = '',
  name = '',
  descr = '',
  alias = '',
  status = 0,
} = {}) {
  const statusNum = Number(status);
  // 1. Uninstalled stack member / unconfigured logical slot (RFC 2863 notPresent = 6)
  if (statusNum === 6) {
    return { isPhysical: false, category: 'not_present', categoryLabel: 'Not Present' };
  }

  const trimmedName = String(name || '').trim();
  const trimmedDescr = String(descr || '').trim();
  const str = `${trimmedName} ${trimmedDescr} ${alias || ''}`.toLowerCase();
  const idxNum = parseInt(ifIndex, 10);

  // 2. Cisco SMB (SG/CBS/SF) VLANs exported as purely numeric names ("1", "2", "130") at ifIndex >= 1000 (typically 100000+)
  //    HP / Aruba ProCurve physical ports also use numeric names ("1".."52"), but at low ifIndex (< 1000).
  if (/^\d+$/.test(trimmedName) && !Number.isNaN(idxNum) && idxNum >= 1000) {
    return { isPhysical: false, category: 'vlan', categoryLabel: 'VLAN' };
  }

  // 3. VLAN / SVI interfaces (covers VLAN-1, VLAN120, DEFAULT_VLAN, Vl1, SVI)
  if (/vlan/i.test(str) || /\bvl\d+\b/i.test(str) || /\bsvi\b/i.test(str)) {
    return { isPhysical: false, category: 'vlan', categoryLabel: 'VLAN' };
  }

  // 4. Link Aggregation / Port-Channel / HP Trunk
  if (
    /\bport-channel\d*\b/i.test(str) ||
    /\bpo\d+\b/i.test(str) ||
    /\blag\d*\b/i.test(str) ||
    /\bbundle\b/i.test(str) ||
    /\btrunk\d*\b/i.test(str) ||
    /\btrk\d+\b/i.test(str)
  ) {
    return { isPhysical: false, category: 'port_channel', categoryLabel: 'Port-Channel' };
  }

  // 5. Loopback / Null
  if (
    /\bloopback\d*\b/i.test(str) ||
    /\blo\d+\b/i.test(str) ||
    /\bnull\d*\b/i.test(str) ||
    /\bnu\d*\b/i.test(str)
  ) {
    return { isPhysical: false, category: 'loopback', categoryLabel: 'Loopback' };
  }

  // 6. Tunnel / Overlay
  if (
    /\btunnel\d*\b/i.test(str) ||
    /\btu\d+\b/i.test(str) ||
    /\bgre\b/i.test(str) ||
    /\beoip\b/i.test(str) ||
    /\btap\b/i.test(str)
  ) {
    return { isPhysical: false, category: 'tunnel', categoryLabel: 'Tunnel' };
  }

  // 7. Stack interconnects
  if (/\bstack/i.test(str)) {
    return { isPhysical: false, category: 'stack', categoryLabel: 'Stack' };
  }

  // 8. Rear Out-of-Band Management ports (Option A: exclude from front-panel count, keep under "All Interfaces")
  //    Covers: management, mgmt, mgmt0, mgmteth, oob, Catalyst Gi0/0 (GigabitEthernet0/0), Catalyst 2960 Fa0 (FastEthernet0)
  if (
    /\bmanagement\b/i.test(str) ||
    /\bmgmt\d*\b/i.test(str) ||
    /\bmgmteth/i.test(str) ||
    /\boob\b/i.test(str) ||
    /^(gi|gigabitethernet)0\/0$/i.test(trimmedName) ||
    /^(gi|gigabitethernet)0\/0$/i.test(trimmedDescr) ||
    /^(fa|fastethernet)0$/i.test(trimmedName) ||
    /^(fa|fastethernet)0$/i.test(trimmedDescr)
  ) {
    return { isPhysical: false, category: 'management', categoryLabel: 'Management' };
  }

  // 9. Virtual / Internal / Bluetooth / App Hosting / Cisco SMB dummy logical interfaces
  if (
    /\bcpu\b/i.test(str) ||
    /\binternal\b/i.test(str) ||
    /\bcontrol plane\b/i.test(str) ||
    /\bbluetooth\b/i.test(str) ||
    /^bl\d+\/\d+$/i.test(trimmedName) ||
    /\blogical-int\b/i.test(str) ||
    /\bwbanat-int\b/i.test(str) ||
    /\buser defined port\b/i.test(str) ||
    /\bmtplap\b/i.test(str) ||
    /\bappgigabitethernet/i.test(str) ||
    /^ap\d+\/\d+\/\d+$/i.test(trimmedName)
  ) {
    return { isPhysical: false, category: 'virtual', categoryLabel: 'Virtual' };
  }

  // 10. Fallback synthetic name "Port X" where X >= 60 is typically an internal SNMP virtual index
  const portMatch = trimmedName.match(/^Port\s+(\d+)$/i);
  if (portMatch && parseInt(portMatch[1], 10) >= 60) {
    return { isPhysical: false, category: 'virtual', categoryLabel: 'Virtual' };
  }

  return { isPhysical: true, category: 'physical', categoryLabel: '' };
}

/**
 * Format raw SNMP ifName / ifDescr into a clean, consistent human-readable port label.
 *
 * Examples:
 * - HP/Aruba bare numeric physical port "1"          -> "Port 1"
 * - Cisco SMB bare numeric VLAN "130" (category vlan)-> "VLAN 130"
 * - Cisco SMB "gi1", "gi1/0/1", "te1/0/1"            -> "Gi1", "Gi1/0/1", "Te1/0/1"
 * - Cisco Catalyst "Gi1/0/1", "Vl109", "Po1"         -> "Gi1/0/1", "VLAN 109", "Po1"
 * - Ruckus ICX "ethernet1/1/1", "management"         -> "Ethernet 1/1/1", "Management"
 * - Virtuals "loopback1", "lo0", "tunnel1"           -> "Loopback 1", "Loopback 0", "Tunnel 1"
 */
export function formatInterfaceDisplayName({
  name = '',
  descr = '',
  category = 'physical',
  ifIndex = '',
} = {}) {
  const raw = String(name || descr || (ifIndex ? `Port ${ifIndex}` : '')).trim();
  if (!raw) return 'Unknown Port';

  // 1. Bare numeric names: distinguish HP/Aruba physical ports vs Cisco SMB numeric VLANs
  if (/^\d+$/.test(raw)) {
    return category === 'vlan' ? `VLAN ${raw}` : `Port ${raw}`;
  }

  // 2. Cisco/HP VLAN shorthands: Vl1, VLAN120, VLAN-1 -> "VLAN 1", "VLAN 120"
  const vlanMatch = raw.match(/^(?:vlan[-_\s]?|vl)(\d+)$/i);
  if (vlanMatch) {
    return `VLAN ${vlanMatch[1]}`;
  }

  // 3. Cisco standard interface prefix normalization (gi1 -> Gi1, te1/0/1 -> Te1/0/1, twe1/1/1 -> Twe1/1/1, etc.)
  const ciscoShortMatch = raw.match(/^(gi|fa|te|twe|fo|hu|po|nu|bl|ap)(\d[\d/]*)$/i);
  if (ciscoShortMatch) {
    const prefixMap = {
      gi: 'Gi',
      fa: 'Fa',
      te: 'Te',
      twe: 'Twe',
      fo: 'Fo',
      hu: 'Hu',
      po: 'Po',
      nu: 'Nu',
      bl: 'Bl',
      ap: 'Ap',
    };
    const prefix = prefixMap[ciscoShortMatch[1].toLowerCase()] || ciscoShortMatch[1];
    return `${prefix}${ciscoShortMatch[2]}`;
  }

  // 4. Full Cisco/SMB names like GigabitEthernet1 -> Gi1, TenGigabitEthernet1 -> Te1
  const fullEthMatch = raw.match(/^(gigabitethernet|tengigabitethernet|twentyfivegige|fortygigabitethernet|hundredgige|fastethernet)(\d[\d/]*)$/i);
  if (fullEthMatch) {
    const fullMap = {
      gigabitethernet: 'Gi',
      tengigabitethernet: 'Te',
      twentyfivegige: 'Twe',
      fortygigabitethernet: 'Fo',
      hundredgige: 'Hu',
      fastethernet: 'Fa',
    };
    return `${fullMap[fullEthMatch[1].toLowerCase()]}${fullEthMatch[2]}`;
  }

  // 5. Ruckus ICX "ethernet1/1/1" -> "Ethernet 1/1/1"
  const ruckusMatch = raw.match(/^ethernet\s*(\d+(?:\/\d+)*)$/i);
  if (ruckusMatch) {
    return `Ethernet ${ruckusMatch[1]}`;
  }

  // 6. Common virtual / management names
  const loMatch = raw.match(/^(?:loopback|lo)\s*(\d+)$/i);
  if (loMatch) return `Loopback ${loMatch[1]}`;

  const tunMatch = raw.match(/^(?:tunnel|tu)\s*(\d+)$/i);
  if (tunMatch) return `Tunnel ${tunMatch[1]}`;

  const btMatch = raw.match(/^bluetooth\s*(\d[\d/]*)$/i);
  if (btMatch) return `Bluetooth ${btMatch[1]}`;

  const trkMatch = raw.match(/^trk(\d+)$/i);
  if (trkMatch) return `TRK${trkMatch[1]}`;

  if (/^management$/i.test(raw)) return 'Management';
  if (/^stack-port$/i.test(raw)) return 'Stack-Port';

  return raw;
}

/**
 * Convenience boolean wrapper for checking whether an interface is a physical front-panel switch port.
 */
export function isPhysicalInterface(name = '', alias = '', descr = '', ifIndex = '', status = 0) {
  return classifyInterface({ ifIndex, name, descr, alias, status }).isPhysical;
}
