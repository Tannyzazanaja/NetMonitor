/**
 * server/middleware/rateLimit.js
 * Centralized Rate Limiter for Login and Telemetry Queries
 *
 * Implements Section 10, 11, 15, and 46 of Master Development Prompt:
 * - Brute-force protection for login attempts
 * - Query throttling for TSDB/Prometheus/Analytics endpoints
 */

// Login Rate Limiter: Max 5 failed attempts per 5 minutes per IP
const loginAttemptsMap = new Map();
const LOGIN_RATE_LIMIT_WINDOW = 5 * 60 * 1000; // 5 minutes
const MAX_FAILED_LOGIN_ATTEMPTS = 5;

function normalizeIp(raw) {
  if (!raw) return '127.0.0.1';
  const ip = String(raw).trim();
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

function ipToUint32(ip) {
  const parts = String(ip || '').trim().split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (let i = 0; i < 4; i++) {
    const oct = Number(parts[i]);
    if (!Number.isInteger(oct) || oct < 0 || oct > 255 || parts[i] === '') return null;
    num = ((num << 8) | oct) >>> 0;
  }
  return num;
}

function isIpInCidr(ip, cidr) {
  const cleanIp = normalizeIp(ip);
  const cleanCidr = String(cidr || '').trim();
  if (!cleanCidr) return false;
  if (!cleanCidr.includes('/')) return cleanIp === normalizeIp(cleanCidr);
  const [base, maskStr] = cleanCidr.split('/');
  const bits = Number(maskStr);
  const ipNum = ipToUint32(cleanIp);
  const baseNum = ipToUint32(base);
  if (ipNum === null || baseNum === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  if (bits === 0) return true;
  const mask = (~((1 << (32 - bits)) - 1)) >>> 0;
  return (ipNum & mask) === (baseNum & mask);
}

function isTrustedProxyAddress(remoteAddr) {
  const ip = normalizeIp(remoteAddr);
  if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') return true;
  const configured = String(process.env.TRUSTED_PROXY_CIDR || '').trim();
  if (!configured) return false;
  return configured
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
    .some(cidr => isIpInCidr(ip, cidr));
}

function getClientIp(req) {
  const remoteAddr = normalizeIp(req.socket?.remoteAddress || '127.0.0.1');
  const forwarded = req.headers && req.headers['x-forwarded-for'];
  if (forwarded && isTrustedProxyAddress(remoteAddr)) {
    const firstHop = String(forwarded).split(',')[0].trim();
    if (firstHop) return normalizeIp(firstHop);
  }
  return remoteAddr;
}

// Per-username brute-force tracker shares loginAttemptsMap under 'user:<name>' prefix
// so clearing loginAttemptsMap in tests resets both IP and username counters cleanly.
const loginUserAttemptsMap = loginAttemptsMap;

function checkLoginRateLimit(ip, username = '') {
  const now = Date.now();
  const keys = [ip];
  const cleanUser = String(username || '').trim().toLowerCase();
  if (cleanUser) keys.push(`user:${cleanUser}`);

  let minRemaining = MAX_FAILED_LOGIN_ATTEMPTS;
  for (const key of keys) {
    const record = loginAttemptsMap.get(key);
    if (!record) continue;
    if (now - record.firstAttemptTime > LOGIN_RATE_LIMIT_WINDOW) {
      loginAttemptsMap.delete(key);
      continue;
    }
    if (record.failedCount >= MAX_FAILED_LOGIN_ATTEMPTS) {
      const retryAfter = Math.ceil((record.firstAttemptTime + LOGIN_RATE_LIMIT_WINDOW - now) / 1000);
      return { allowed: false, retryAfter: Math.max(1, retryAfter) };
    }
    minRemaining = Math.min(minRemaining, MAX_FAILED_LOGIN_ATTEMPTS - record.failedCount);
  }

  return { allowed: true, remaining: minRemaining };
}

function recordFailedLogin(ip, username = '') {
  const now = Date.now();
  const record = loginAttemptsMap.get(ip);
  if (!record || (now - record.firstAttemptTime > LOGIN_RATE_LIMIT_WINDOW)) {
    loginAttemptsMap.set(ip, { failedCount: 1, firstAttemptTime: now });
  } else {
    record.failedCount += 1;
  }

  const cleanUser = String(username || '').trim().toLowerCase();
  if (cleanUser) {
    const uKey = `user:${cleanUser}`;
    const uRec = loginAttemptsMap.get(uKey);
    if (!uRec || (now - uRec.firstAttemptTime > LOGIN_RATE_LIMIT_WINDOW)) {
      loginAttemptsMap.set(uKey, { failedCount: 1, firstAttemptTime: now });
    } else {
      uRec.failedCount += 1;
    }
  }
}

function recordSuccessfulLogin(ip, username = '') {
  loginAttemptsMap.delete(ip);
  const cleanUser = String(username || '').trim().toLowerCase();
  if (cleanUser) loginAttemptsMap.delete(`user:${cleanUser}`);
}

// Telemetry & PromQL Query Rate Limiter: Max 240 queries per minute per session/IP
const queryRateLimitMap = new Map();
const QUERY_RATE_LIMIT_WINDOW = 60 * 1000; // 1 minute
const MAX_QUERIES_PER_MINUTE = 240;

function checkQueryRateLimit(identifier) {
  const now = Date.now();
  const record = queryRateLimitMap.get(identifier);
  if (!record || (now - record.firstTime > QUERY_RATE_LIMIT_WINDOW)) {
    queryRateLimitMap.set(identifier, { count: 1, firstTime: now });
    return { allowed: true, remaining: MAX_QUERIES_PER_MINUTE - 1 };
  }
  if (record.count >= MAX_QUERIES_PER_MINUTE) {
    const retryAfter = Math.ceil((record.firstTime + QUERY_RATE_LIMIT_WINDOW - now) / 1000);
    return { allowed: false, retryAfter: Math.max(1, retryAfter) };
  }
  record.count += 1;
  return { allowed: true, remaining: MAX_QUERIES_PER_MINUTE - record.count };
}

module.exports = {
  getClientIp,
  isTrustedProxyAddress,
  checkLoginRateLimit,
  recordFailedLogin,
  recordSuccessfulLogin,
  loginAttemptsMap,
  loginUserAttemptsMap,
  checkQueryRateLimit,
  queryRateLimitMap,
  MAX_QUERIES_PER_MINUTE
};
