/**
 * Multi-Site / Multi-Factory & Switch Classification Utilities
 */

export const UNASSIGNED_SITE_ID = 'unassigned';

export const SITE_COLOR_PALETTE = [
  { id: 'cyan', label: 'Cyan Blue', hex: '#00d4ff' },
  { id: 'blue', label: 'Royal Blue', hex: '#3b82f6' },
  { id: 'emerald', label: 'Emerald Green', hex: '#10b981' },
  { id: 'amber', label: 'Amber Gold', hex: '#f59e0b' },
  { id: 'violet', label: 'Violet Purple', hex: '#8b5cf6' },
  { id: 'rose', label: 'Crimson Rose', hex: '#f43f5e' },
  { id: 'teal', label: 'Teal Mint', hex: '#14b8a6' },
  { id: 'orange', label: 'Industrial Orange', hex: '#f97316' },
];

export const UNASSIGNED_SITE_META = {
  id: UNASSIGNED_SITE_ID,
  name: 'ยังไม่ระบุ Site',
  code: 'N/A',
  color: '#64748b',
  description: 'อุปกรณ์ที่ยังไม่ได้จัดหมวดหมู่โรงงาน / Site งาน',
  subnets: [],
};

/**
 * Convert an IPv4 string to a 32-bit unsigned integer.
 * Returns null if invalid.
 */
export function ipToInt(ip) {
  if (!ip || typeof ip !== 'string') return null;
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (let i = 0; i < 4; i++) {
    const oct = Number(parts[i]);
    if (!Number.isInteger(oct) || oct < 0 || oct > 255 || parts[i] === '') {
      return null;
    }
    num = ((num << 8) | oct) >>> 0;
  }
  return num;
}

/**
 * Check if an IPv4 address belongs to a CIDR block (e.g., "10.10.0.0/16")
 * or a plain IP prefix (e.g., "10.10." or "10.10.1.1-50").
 */
export function matchIpToSubnetRule(ip, rule) {
  if (!ip || !rule || typeof rule !== 'string') return false;
  const cleanRule = rule.trim();
  if (!cleanRule) return false;

  // CIDR notation: a.b.c.d/mask
  if (cleanRule.includes('/')) {
    const [baseIp, maskStr] = cleanRule.split('/');
    const maskBits = Number(maskStr);
    const ipInt = ipToInt(ip);
    const baseInt = ipToInt(baseIp);
    if (ipInt === null || baseInt === null || !Number.isInteger(maskBits) || maskBits < 0 || maskBits > 32) {
      return false;
    }
    if (maskBits === 0) return true;
    const mask = (~((1 << (32 - maskBits)) - 1)) >>> 0;
    return (ipInt & mask) === (baseInt & mask);
  }

  // Range notation: a.b.c.start-end
  if (cleanRule.includes('-')) {
    const dashParts = cleanRule.split('-');
    if (dashParts.length === 2) {
      const startInt = ipToInt(dashParts[0].trim());
      const ipInt = ipToInt(ip);
      if (startInt !== null && ipInt !== null) {
        const endTrim = dashParts[1].trim();
        let endInt = ipToInt(endTrim);
        if (endInt === null && /^\d+$/.test(endTrim)) {
          const octets = dashParts[0].trim().split('.');
          octets[3] = endTrim;
          endInt = ipToInt(octets.join('.'));
        }
        if (endInt !== null) {
          return ipInt >= Math.min(startInt, endInt) && ipInt <= Math.max(startInt, endInt);
        }
      }
    }
  }

  // Simple prefix match
  return ip.trim().startsWith(cleanRule);
}

/**
 * Find the best matching Site object for a given IP or CIDR input based on configured subnets.
 */
export function findSiteBySubnet(ipOrRange, sites = []) {
  if (!ipOrRange || !Array.isArray(sites) || sites.length === 0) return null;
  const probeIp = String(ipOrRange).split('/')[0].split('-')[0].trim();
  for (const site of sites) {
    const subnets = Array.isArray(site.subnets) ? site.subnets : [];
    for (const rule of subnets) {
      if (matchIpToSubnetRule(probeIp, rule) || rule.trim() === String(ipOrRange).trim()) {
        return site;
      }
    }
  }
  return null;
}

/**
 * Normalize a Site definition object with safe defaults.
 */
export function normalizeSite(raw = {}) {
  const name = String(raw.name || '').trim();
  const rawCode = String(raw.code || '').trim().toUpperCase();
  const generatedCode = rawCode || name.replace(/[^A-Za-z0-9ก-ฮ]/g, '').slice(0, 6).toUpperCase() || 'SITE';
  const subnets = Array.isArray(raw.subnets)
    ? raw.subnets.map(s => String(s || '').trim()).filter(Boolean)
    : String(raw.subnets || '')
        .split(/[\n,;]+/)
        .map(s => s.trim())
        .filter(Boolean);

  return {
    id: String(raw.id || `site_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`).trim(),
    name,
    code: generatedCode,
    color: raw.color || SITE_COLOR_PALETTE[0].hex,
    description: String(raw.description || '').trim(),
    subnets,
    createdAt: raw.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Resolve effective siteId for a device (falls back to 'unassigned' if missing or deleted).
 */
export function resolveDeviceSiteId(device, sites = []) {
  const rawId = device?.siteId ? String(device.siteId).trim() : '';
  if (!rawId || rawId === UNASSIGNED_SITE_ID) return UNASSIGNED_SITE_ID;
  const exists = sites.some(s => s.id === rawId);
  return exists ? rawId : UNASSIGNED_SITE_ID;
}

/**
 * Resolve full Site metadata object for a device.
 */
export function getSiteMetaForDevice(device, sites = []) {
  const siteId = resolveDeviceSiteId(device, sites);
  if (siteId === UNASSIGNED_SITE_ID) return UNASSIGNED_SITE_META;
  return sites.find(s => s.id === siteId) || UNASSIGNED_SITE_META;
}

/**
 * Canonical Network Device Types (Single Source of Truth — BUG-LIVE-003)
 */
export const NETWORK_DEVICE_TYPES = [
  'switch',
  'l2switch',
  'l3switch',
  'accessswitch',
  'coreswitch',
  'distswitch',
  'core',
  'dist',
  'firewall',
  'router',
  'ap',
];

/**
 * Resolve mutually exclusive device category: 'network' | 'server' | 'endpoint'.
 * Auto-corrects legacy db.json records where l2switch/l3switch/accessswitch were saved as 'endpoint'.
 */
export function resolveDeviceCategory(dev) {
  if (!dev) return 'endpoint';
  const t = String(dev.type || '').toLowerCase().trim();
  const nt = String(dev.nodeType || '').toLowerCase().trim();
  if (
    NETWORK_DEVICE_TYPES.includes(t) ||
    t.includes('switch') ||
    t.includes('router') ||
    t.includes('firewall') ||
    nt.includes('switch') ||
    dev.isNetwork === true ||
    dev.isCore === true ||
    dev.isFirewall === true
  ) {
    return 'network';
  }
  if (t === 'server' || t === 'nas' || t === 'storage' || String(dev.category || '').toLowerCase() === 'server') {
    return 'server';
  }
  return 'endpoint';
}

/**
 * Identify whether a device is a Switch (L2, L3, Core, Dist, Access).
 */
export function isSwitchDevice(dev) {
  if (!dev) return false;
  const t = (dev.type || '').toLowerCase();
  const nt = (dev.nodeType || '').toLowerCase();
  const n = (dev.name || '').toLowerCase();
  if (t === 'firewall' || t === 'router' || t === 'server' || t === 'ap' || t === 'phone') {
    return false;
  }
  return (
    t.includes('switch') ||
    t === 'core' ||
    t === 'dist' ||
    nt.includes('switch') ||
    dev.isCore === true ||
    /\b(sw|switch|core|dist)\b/.test(n) ||
    n.includes('-sw')
  );
}

/**
 * Single Source of Truth for device warning state across AllSwitchesTab & ServicesView (BUG-LIVE-004).
 * Reads thresholds dynamically from AlertContext's alertRules when provided.
 */
export function isDeviceWarning(dev, alertRules = null) {
  if (!dev || dev.status === 'offline') return false;
  const cpuWarn = Number(alertRules?.cpuWarning ?? alertRules?.cpuThreshold ?? 80);
  const memWarn = Number(alertRules?.memoryWarning ?? alertRules?.memoryThreshold ?? 85);
  const tempWarn = Number(alertRules?.tempWarning ?? alertRules?.tempThreshold ?? 65);
  const latencyWarn = Number(alertRules?.latencyWarning ?? alertRules?.latencyThreshold ?? 100);

  return Boolean(
    dev.status === 'warning' ||
    dev.switchHealth === 'warning' ||
    dev.switchHealth === 'critical' ||
    (dev.cpu != null && Number(dev.cpu) >= cpuWarn) ||
    (dev.memory != null && Number(dev.memory) >= memWarn) ||
    (dev.temp != null && Number(dev.temp) >= tempWarn) ||
    (dev.latency != null && Number(dev.latency) > latencyWarn) ||
    dev.rebootRecent
  );
}

/**
 * Format SNMP sysUpTime ticks (1/100s) into human-readable uptime string.
 */
export function formatUptimeTicks(ticks) {
  if (ticks == null || isNaN(ticks) || ticks <= 0) return '—';
  const seconds = Math.floor(Number(ticks) / 100);
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}
