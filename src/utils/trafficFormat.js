/**
 * trafficFormat.js
 * Centralized Traffic Rate & Unit Formatting Engine
 *
 * Adheres strictly to Section 20, 21, and 22 of Master Development Prompt:
 * - Eliminates unit confusion (Mbps vs MB/s)
 * - Explicitly differentiates between "0.00 Mbps" (Zero traffic) and "No Data" (Missing/Disconnected)
 * - Canonical scale: bps <-> Kbps <-> Mbps <-> Gbps
 */

/**
 * Format traffic from Megabits per second (Mbps)
 * @param {number|string|null|undefined} mbps 
 * @returns {{ val: string, unit: string, isNoData: boolean, formatted: string }}
 */
export function formatTrafficMbps(mbps) {
  if (mbps === null || mbps === undefined || mbps === '' || mbps === 'No Data' || (typeof mbps === 'number' && isNaN(mbps))) {
    return { val: 'No Data', unit: '', isNoData: true, formatted: 'No Data' };
  }
  const val = Number(mbps);
  if (isNaN(val)) {
    return { val: 'No Data', unit: '', isNoData: true, formatted: 'No Data' };
  }
  if (val <= 0) {
    return { val: '0.00', unit: 'Mbps', isNoData: false, formatted: '0.00 Mbps' };
  }
  if (val >= 1000) {
    const v = (val / 1000).toFixed(2);
    return { val: v, unit: 'Gbps', isNoData: false, formatted: `${v} Gbps` };
  }
  if (val >= 0.1) {
    const v = val.toFixed(2);
    return { val: v, unit: 'Mbps', isNoData: false, formatted: `${v} Mbps` };
  }
  if (val >= 0.0001) {
    const v = (val * 1000).toFixed(1);
    return { val: v, unit: 'Kbps', isNoData: false, formatted: `${v} Kbps` };
  }
  const v = (val * 1000000).toFixed(0);
  return { val: v, unit: 'bps', isNoData: false, formatted: `${v} bps` };
}

/**
 * Format traffic from raw bits per second (bps)
 * @param {number|string|null|undefined} bps 
 * @returns {{ val: string, unit: string, isNoData: boolean, formatted: string }}
 */
export function formatTrafficRate(bps) {
  if (bps === null || bps === undefined || bps === '' || isNaN(Number(bps))) {
    return { val: 'No Data', unit: '', isNoData: true, formatted: 'No Data' };
  }
  return formatTrafficMbps(Number(bps) / 1000000);
}

/**
 * Format byte transfer rate from Bytes per second (B/s)
 * Used specifically for disk storage or memory transfers, strictly distinct from network bits/s (bps)
 * @param {number|string|null|undefined} bytesPerSec 
 * @returns {{ val: string, unit: string, isNoData: boolean, formatted: string }}
 */
export function formatTrafficBytesPerSec(bytesPerSec) {
  if (bytesPerSec === null || bytesPerSec === undefined || isNaN(Number(bytesPerSec))) {
    return { val: 'No Data', unit: '', isNoData: true, formatted: 'No Data' };
  }
  const bytes = Number(bytesPerSec);
  if (bytes <= 0) return { val: '0.00', unit: 'B/s', isNoData: false, formatted: '0.00 B/s' };
  if (bytes >= 1073741824) {
    const v = (bytes / 1073741824).toFixed(2);
    return { val: v, unit: 'GB/s', isNoData: false, formatted: `${v} GB/s` };
  }
  if (bytes >= 1048576) {
    const v = (bytes / 1048576).toFixed(2);
    return { val: v, unit: 'MB/s', isNoData: false, formatted: `${v} MB/s` };
  }
  if (bytes >= 1024) {
    const v = (bytes / 1024).toFixed(1);
    return { val: v, unit: 'KB/s', isNoData: false, formatted: `${v} KB/s` };
  }
  return { val: bytes.toFixed(0), unit: 'B/s', isNoData: false, formatted: `${bytes.toFixed(0)} B/s` };
}

// Backward-compatible alias
export const formatTrafficSpeed = formatTrafficMbps;

/**
 * Format interface link speed from ifHighSpeed (Mbps) into standard Mbps / Gbps.
 * Preserves fractional speeds like 2.5 Gbps without rounding to 3 Gbps.
 * @param {number|string|null|undefined} speedMbps
 * @returns {string}
 */
export function formatLinkSpeedMbps(speedMbps) {
  const val = Number(speedMbps);
  if (speedMbps === null || speedMbps === undefined || isNaN(val) || val <= 0) return '';
  if (val >= 1000) {
    const gbps = val / 1000;
    const formatted = Number.isInteger(gbps) ? String(gbps) : parseFloat(gbps.toFixed(1)).toString();
    return `${formatted} Gbps`;
  }
  return `${Math.round(val)} Mbps`;
}

/**
 * Format ICMP latency in standard milliseconds ("12 ms", "< 1 ms").
 * @param {number|string|null|undefined} ms
 * @param {{ fallback?: string, decimals?: number }} [opts]
 * @returns {string}
 */
export function formatLatencyMs(ms, { fallback = '—', decimals = 0 } = {}) {
  if (ms === null || ms === undefined || ms === '' || isNaN(Number(ms))) return fallback;
  const val = Number(ms);
  if (val < 0) return fallback;
  if (val > 0 && val < 1 && decimals === 0) return '< 1 ms';
  const num = decimals > 0 ? Number(val.toFixed(decimals)) : Math.round(val);
  return `${num} ms`;
}

/**
 * Format chassis temperature in standard degrees Celsius ("42°C", "42.5°C").
 * @param {number|string|null|undefined} tempC
 * @param {{ fallback?: string }} [opts]
 * @returns {string}
 */
export function formatTemperatureC(tempC, { fallback = '—' } = {}) {
  if (tempC === null || tempC === undefined || tempC === '' || isNaN(Number(tempC))) return fallback;
  const val = Math.round(Number(tempC) * 10) / 10;
  return `${val}°C`;
}

/**
 * Format electrical power (PoE) in standard Watts ("125 W", "14.2 W").
 * @param {number|string|null|undefined} watts
 * @param {{ fallback?: string }} [opts]
 * @returns {string}
 */
export function formatPowerWatts(watts, { fallback = '—' } = {}) {
  if (watts === null || watts === undefined || watts === '' || isNaN(Number(watts))) return fallback;
  const val = Math.round(Number(watts) * 10) / 10;
  return `${val} W`;
}

/**
 * Format percentage values cleanly ("47%", "47.5%").
 * @param {number|string|null|undefined} pct
 * @param {{ decimals?: number, fallback?: string }} [opts]
 * @returns {string}
 */
export function formatPercent(pct, { decimals = 1, fallback = '—' } = {}) {
  if (pct === null || pct === undefined || pct === '' || isNaN(Number(pct))) return fallback;
  const clamped = Math.min(Math.max(Number(pct), 0), 100);
  const formatted = decimals > 0 ? clamped.toFixed(decimals) : String(Math.round(clamped));
  return `${formatted}%`;
}

/**
 * Format packet/error counts with thousand separators.
 * @param {number|string|null|undefined} count
 * @param {{ includeUnit?: boolean, fallback?: string }} [opts]
 * @returns {string}
 */
export function formatPackets(count, { includeUnit = false, fallback = '—' } = {}) {
  if (count === null || count === undefined || count === '' || isNaN(Number(count))) return fallback;
  const formatted = Math.round(Number(count)).toLocaleString('en-US');
  return includeUnit ? `${formatted} pkts` : formatted;
}

/**
 * Format a numeric value paired with a canonical Analytics unit ('%', 'Mbps', 'ms', '°C', 'W').
 * @param {number|string|null|undefined} value
 * @param {string} unit
 * @param {{ decimals?: number, fallback?: string }} [opts]
 * @returns {{ val: string, unit: string, formatted: string }}
 */
export function formatMetricWithUnit(value, unit = '', { decimals = 2, fallback = '—' } = {}) {
  if (value === null || value === undefined || value === '' || isNaN(Number(value))) {
    return { val: fallback, unit: '', formatted: fallback };
  }
  const num = Number(value);
  if (unit === 'Mbps') {
    const res = formatTrafficMbps(num);
    return { val: res.val, unit: res.unit, formatted: res.formatted };
  }
  if (unit === '%') {
    const v = decimals > 0 ? num.toFixed(decimals) : String(Math.round(num));
    return { val: v, unit: '%', formatted: `${v}%` };
  }
  if (unit === 'ms') {
    const v = decimals > 0 ? num.toFixed(decimals) : String(Math.round(num));
    return { val: v, unit: 'ms', formatted: `${v} ms` };
  }
  if (unit === '°C') {
    const v = String(Math.round(num * 10) / 10);
    return { val: v, unit: '°C', formatted: `${v}°C` };
  }
  if (unit === 'W') {
    const v = String(Math.round(num * 10) / 10);
    return { val: v, unit: 'W', formatted: `${v} W` };
  }
  const v = decimals > 0 ? num.toFixed(decimals) : String(Math.round(num));
  return { val: v, unit, formatted: unit ? `${v} ${unit}` : v };
}

export default {
  formatTrafficMbps,
  formatTrafficRate,
  formatTrafficBytesPerSec,
  formatTrafficSpeed,
  formatLinkSpeedMbps,
  formatLatencyMs,
  formatTemperatureC,
  formatPowerWatts,
  formatPercent,
  formatPackets,
  formatMetricWithUnit,
};
