/**
 * NetMonitor Server-Side Storage API
 * High-performance, lightweight backend server (zero external dependencies).
 * Stores devices, settings, topology coordinates, and deleted IPs on server disk.
 */

const http = require('http');
const crypto = require('crypto');

const sessions = new Map();
const SESSION_EXPIRY = 24 * 60 * 60 * 1000; // 24 hours

// Adaptive In-Memory Cache Layer for Prometheus Historical Analytics
const analyticsServerCache = new Map();
const ANALYTICS_CACHE_TTL = 5 * 60 * 1000; // baseline 5 minutes

function getAnalyticsCacheTtl(start, end) {
  const rangeSec = Math.abs((parseInt(end, 10) || 0) - (parseInt(start, 10) || 0));
  if (rangeSec > 14 * 86400) return 30 * 60 * 1000; // 30 minutes for > 14 days (e.g. 30d)
  if (rangeSec > 2 * 86400) return 15 * 60 * 1000;  // 15 minutes for > 2 days (e.g. 7d)
  if (rangeSec > 86400) return 10 * 60 * 1000;      // 10 minutes for > 24 hours
  if (rangeSec > 21600) return 5 * 60 * 1000;       // 5 minutes for 6h-24h
  return 2 * 60 * 1000;                             // 2 minutes for 1h
}

const fs = require('fs');
const path = require('path');
const { scanNetwork } = require('./scanner');
const { resolveDeviceModule, resolveAuthProfile } = require('./snmpMapper');
const ping = require('ping');
const snmp = require('net-snmp');
const { createDatabaseBackup, validateBackupPayload, restoreDatabaseFromBackup } = require('./services/backup');
const {
  getClientIp,
  isTrustedProxyAddress,
  checkLoginRateLimit,
  recordFailedLogin,
  recordSuccessfulLogin,
  loginAttemptsMap,
  loginUserAttemptsMap,
  checkQueryRateLimit,
  queryRateLimitMap,
  MAX_QUERIES_PER_MINUTE,
} = require('./middleware/rateLimit');



const PORT = parseInt(process.env.PORT, 10) || 5001;
const DATA_DIR = path.resolve(__dirname, '../data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const DEFAULT_DEVICES_FILE = path.resolve(__dirname, '../src/services/defaultDevices.json');
const PERF_HISTORY_FILE = path.join(DATA_DIR, 'perf_history.json');

// Topology Discovery State Machine & Lock (Prevents duplicate concurrent discovery)
const topologyDiscoveryState = {
  status: 'IDLE', // 'IDLE' | 'RUNNING' | 'COMPLETED' | 'FAILED'
  jobId: null,
  startedAt: null,
  completedAt: null,
  lastDurationMs: 0,
  summary: null,
  edges: [],
  errors: [],
};

// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

// Load default seed data
function getDefaultData() {
  let devices = [];
  try {
    if (fs.existsSync(DEFAULT_DEVICES_FILE)) {
      devices = JSON.parse(fs.readFileSync(DEFAULT_DEVICES_FILE, 'utf8'));
    }
  } catch (e) {
    console.warn('[Server] Could not load defaultDevices.json:', e.message);
  }

  return {
    devices,
    settings: {
      prometheusUrl: 'http://localhost:9090',
      grafanaUrl: 'http://localhost:3000',
      snmpJob: 'snmp',
      blackboxJob: 'blackbox-icmp',
      refreshInterval: parseInt(process.env.PROMETHEUS_SCRAPE_INTERVAL, 10) || 10,
      orgName: process.env.ORG_NAME || 'Enterprise Network Monitoring Platform',
      wanInterface: process.env.WAN_INTERFACE || 'auto',
      defaultCommunity: (process.env.DEFAULT_SNMP_COMMUNITY || 'public').trim(),
      defaultModule: process.env.DEFAULT_SNMP_MODULE || 'if_mib',
      defaultDiscoveryCidr: process.env.DEFAULT_DISCOVERY_CIDR || '192.168.1.0/24',
      emergencyUsername: process.env.EMERGENCY_USERNAME || 'emergency',
      emergencyPassword: process.env.EMERGENCY_PASSWORD || 'emergency@netmon',
      isConfigured: false,
      lineChannelToken: process.env.LINE_CHANNEL_ACCESS_TOKEN || '',
      lineTargetId: process.env.LINE_USER_ID || '',
    },
    topology: {
      nodes: [],
      edges: [],
      positions: {},
      metadata: {
        lastDiscovered: null,
        algorithm: 'semi-automatic',
        layoutType: 'hierarchical',
        nodeCount: 0,
        edgeCount: 0,
      },
    },
    topologyPositions: {},
    sites: [],
    deletedIps: [],
    updatedAt: new Date().toISOString(),
  };
}

// Read database from disk
function readDb() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const raw = fs.readFileSync(DB_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      const settings = parsed.settings || getDefaultData().settings;
      let needsMigration = false;

      // BUG-002 Auto-migration: convert legacy plaintext emergencyPassword to PBKDF2-SHA512 hash and scrub plaintext immediately
      if (settings && typeof settings === 'object' && Object.prototype.hasOwnProperty.call(settings, 'emergencyPassword')) {
        const rawPlain = typeof settings.emergencyPassword === 'string' ? settings.emergencyPassword.trim() : '';
        if (rawPlain && (!settings.emergencyPasswordHash || !settings.emergencyPasswordSalt)) {
          const salt = crypto.randomBytes(16).toString('hex');
          settings.emergencyPasswordSalt = salt;
          settings.emergencyPasswordHash = hashPassword(rawPlain, salt);
        }
        delete settings.emergencyPassword;
        needsMigration = true;
      }

      const dbObj = {
        ...parsed, // Include any dynamic keys like alert_history, alert_rules, etc.
        devices: Array.isArray(parsed.devices) ? parsed.devices : [],
        sites: Array.isArray(parsed.sites) ? parsed.sites : [],
        settings,
        topology: parsed.topology || {
          nodes: [],
          edges: [],
          positions: parsed.topologyPositions || {},
          metadata: { lastDiscovered: null, algorithm: 'semi-automatic', layoutType: 'hierarchical' },
        },
        topologyPositions: parsed.topologyPositions || (parsed.topology && parsed.topology.positions) || {},
        deletedIps: Array.isArray(parsed.deletedIps) ? parsed.deletedIps : [],
        updatedAt: parsed.updatedAt || new Date().toISOString(),
      };

      if (needsMigration) {
        console.log('[Server] Auto-migrated legacy plaintext emergencyPassword to PBKDF2-SHA512 hash.');
        writeDb(dbObj);
      }

      return dbObj;
    }
  } catch (err) {
    console.error('[Server] Read db.json error, resetting to defaults:', err.message);
  }

  const initial = getDefaultData();
  writeDb(initial);
  return initial;
}

// Write database to disk safely (atomic write via temp file)
function writeDb(data) {
  try {
    data.updatedAt = new Date().toISOString();
    const tempFile = `${DB_FILE}.tmp`;
    fs.writeFileSync(tempFile, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tempFile, DB_FILE);
    return true;
  } catch (err) {
    console.error('[Server] Write db.json error:', err.message);
    return false;
  }
}

// Global DB write lock to prevent race conditions during simultaneous requests
let dbLock = Promise.resolve();

async function updateDb(updateFn) {
  dbLock = dbLock.then(async () => {
    const db = readDb();
    await updateFn(db);
    writeDb(db);
  }).catch(err => {
    console.error('[Server] DB Write Error:', err);
  });
  return dbLock;
}

// =============================================================================
// RUNTIME SETTINGS VALIDATION & SENSITIVE DATA SANITIZATION
// =============================================================================

const ALLOWED_MODULES = ['if_mib', 'cisco_switch', 'aruba_switch', 'host_resources', 'synology', 'apcups'];

function validateSettings(inputSettings) {
  if (!inputSettings || typeof inputSettings !== 'object') {
    return { valid: false, errors: ['Settings must be an object'], cleanSettings: {} };
  }

  const errors = [];
  const cleanSettings = {};

  // refreshInterval: integer 3 - 120 (seconds)
  if (inputSettings.refreshInterval !== undefined) {
    const val = Number(inputSettings.refreshInterval);
    if (!Number.isFinite(val) || val < 3 || val > 120) {
      errors.push('refreshInterval must be between 3 and 120 seconds');
    } else {
      cleanSettings.refreshInterval = Math.round(val);
    }
  }

  // prometheusUrl: valid HTTP/HTTPS URL
  if (inputSettings.prometheusUrl !== undefined) {
    const val = String(inputSettings.prometheusUrl).trim();
    if (!/^https?:\/\/.+/i.test(val)) {
      errors.push('prometheusUrl must be a valid HTTP or HTTPS URL (e.g. http://localhost:9090)');
    } else {
      cleanSettings.prometheusUrl = val.replace(/\/+$/, '');
    }
  }

  // grafanaUrl: optional valid HTTP/HTTPS URL
  if (inputSettings.grafanaUrl !== undefined) {
    const val = String(inputSettings.grafanaUrl).trim();
    if (val && !/^https?:\/\/.+/i.test(val)) {
      errors.push('grafanaUrl must be a valid HTTP or HTTPS URL if specified');
    } else {
      cleanSettings.grafanaUrl = val.replace(/\/+$/, '');
    }
  }

  // defaultModule: must be one of the known supported SNMP profiles
  if (inputSettings.defaultModule !== undefined) {
    const val = String(inputSettings.defaultModule).trim();
    if (!ALLOWED_MODULES.includes(val)) {
      errors.push(`defaultModule must be one of: ${ALLOWED_MODULES.join(', ')}`);
    } else {
      cleanSettings.defaultModule = val;
    }
  }

  // defaultCommunity: sensitive SNMP community string
  if (inputSettings.defaultCommunity !== undefined) {
    const val = String(inputSettings.defaultCommunity).trim();
    // Ignore placeholder '***' so backend doesn't overwrite real community with mask
    if (val && val !== '***') {
      if (val.length > 64) {
        errors.push('defaultCommunity must not exceed 64 characters');
      } else {
        cleanSettings.defaultCommunity = val;
      }
    }
  }

  // wanInterface: string identifier
  if (inputSettings.wanInterface !== undefined) {
    const val = String(inputSettings.wanInterface).trim();
    cleanSettings.wanInterface = val;
  }

  // wanIp: optional string IP
  if (inputSettings.wanIp !== undefined) {
    cleanSettings.wanIp = String(inputSettings.wanIp).trim();
  }

  // orgName: organization display name
  if (inputSettings.orgName !== undefined) {
    const val = String(inputSettings.orgName).trim();
    cleanSettings.orgName = val || 'Enterprise Network Monitoring Platform';
  }

  // defaultDiscoveryCidr: default CIDR subnet for network discovery
  if (inputSettings.defaultDiscoveryCidr !== undefined) {
    cleanSettings.defaultDiscoveryCidr = String(inputSettings.defaultDiscoveryCidr).trim() || '192.168.1.0/24';
  }

  // isConfigured: system initialization flag
  if (inputSettings.isConfigured !== undefined) {
    cleanSettings.isConfigured = Boolean(inputSettings.isConfigured);
  }

  // lineChannelToken: sensitive token or empty
  if (inputSettings.lineChannelToken !== undefined) {
    const val = String(inputSettings.lineChannelToken).trim();
    if (val && val !== '***') {
      cleanSettings.lineChannelToken = val;
    } else if (val === '') {
      cleanSettings.lineChannelToken = '';
    }
  }

  // lineTargetId: sensitive target or empty
  if (inputSettings.lineTargetId !== undefined) {
    const val = String(inputSettings.lineTargetId).trim();
    if (val && val !== '***') {
      cleanSettings.lineTargetId = val;
    } else if (val === '') {
      cleanSettings.lineTargetId = '';
    }
  }

  // emergencyUsername: local emergency admin username (default 'emergency')
  if (inputSettings.emergencyUsername !== undefined) {
    const val = String(inputSettings.emergencyUsername).trim();
    if (val.length > 32) {
      errors.push('emergencyUsername must not exceed 32 characters');
    } else {
      cleanSettings.emergencyUsername = val || 'emergency';
    }
  }

  // emergencyPassword: local break-glass password (sensitive — NEVER store plaintext, PBKDF2-SHA512 only)
  if (inputSettings.emergencyPassword !== undefined) {
    const val = String(inputSettings.emergencyPassword).trim();
    if (val && val !== '***') {
      if (val.length < 6) {
        errors.push('emergencyPassword must be at least 6 characters');
      } else if (val.length > 64) {
        errors.push('emergencyPassword must not exceed 64 characters');
      } else {
        const salt = crypto.randomBytes(16).toString('hex');
        cleanSettings.emergencyPasswordSalt = salt;
        cleanSettings.emergencyPasswordHash = hashPassword(val, salt);
      }
    }
  }

  // dashboardShareKey: key for public TV/Wallboard ViewOnly share links (BUG-005)
  if (inputSettings.dashboardShareKey !== undefined) {
    const val = String(inputSettings.dashboardShareKey).trim();
    if (!val) {
      cleanSettings.dashboardShareKey = 'readonly';
    } else if (val.length > 64 || /[\s\r\n]/.test(val)) {
      errors.push('dashboardShareKey must be 1-64 characters without spaces');
    } else {
      cleanSettings.dashboardShareKey = val;
    }
  }

  // Pass-through harmless options
  if (inputSettings.enableAutoRefresh !== undefined) {
    cleanSettings.enableAutoRefresh = !!inputSettings.enableAutoRefresh;
  }
  if (inputSettings.theme !== undefined) {
    cleanSettings.theme = String(inputSettings.theme);
  }

  return {
    valid: errors.length === 0,
    errors,
    cleanSettings
  };
}

// Sanitize DB payload for frontend consumption
// Strips plaintext SNMP communities, masks sensitive credentials, and scopes down ViewOnly shared sessions
function sanitizeDbForFrontend(data, userRole = 'Viewer', { isShared = false } = {}) {
  if (!data || typeof data !== 'object') return data;
  const copy = JSON.parse(JSON.stringify(data));

  // 1. Strip community strings from devices, exposing only whether a custom override exists
  if (Array.isArray(copy.devices)) {
    const defaultComm = String(copy.settings?.defaultCommunity || 'public').trim();
    copy.devices = copy.devices.map(d => {
      if (d && typeof d === 'object') {
        const { community, ...safeDevice } = d;
        const cleanComm = community ? String(community).trim() : '';
        const isLegacyDefault = d.hasCustomCommunity === undefined && (cleanComm === 'public' || cleanComm === defaultComm);
        safeDevice.hasCustomCommunity = Boolean(
          cleanComm && cleanComm !== '***' && !isLegacyDefault && d.hasCustomCommunity !== false
        );
        return safeDevice;
      }
      return d;
    });
  }

  // 2. Shared ViewOnly (TV Wallboard) minimal safe projection (BUG-005)
  if (isShared) {
    const rawSettings = copy.settings && typeof copy.settings === 'object' ? copy.settings : {};
    return {
      devices: Array.isArray(copy.devices) ? copy.devices : [],
      sites: Array.isArray(copy.sites) ? copy.sites : [],
      deletedIps: Array.isArray(copy.deletedIps) ? copy.deletedIps : [],
      settings: {
        orgName: rawSettings.orgName || 'Enterprise Network Monitoring Platform',
        wanInterface: rawSettings.wanInterface || '',
        refreshInterval: rawSettings.refreshInterval || 10,
        enableAutoRefresh: rawSettings.enableAutoRefresh !== false,
        theme: rawSettings.theme || 'dark',
      },
      updatedAt: copy.updatedAt || new Date().toISOString(),
    };
  }

  // 3. Protect sensitive settings for authenticated sessions
  if (copy.settings && typeof copy.settings === 'object') {
    const hasComm = !!copy.settings.defaultCommunity;
    const hasLineToken = !!copy.settings.lineChannelToken;
    const hasLineTarget = !!copy.settings.lineTargetId;

    copy.settings.hasDefaultCommunity = hasComm;
    copy.settings.hasLineChannelToken = hasLineToken;
    copy.settings.hasLineTargetId = hasLineTarget;

    // Mask sensitive fields
    copy.settings.defaultCommunity = hasComm ? '***' : '';
    copy.settings.lineChannelToken = hasLineToken ? '***' : '';
    copy.settings.lineTargetId = hasLineTarget ? '***' : '';

    // Emergency authentication credentials & share key - Admin only!
    if (userRole === 'Admin') {
      copy.settings.emergencyUsername = copy.settings.emergencyUsername || 'emergency';
      copy.settings.emergencyPassword = '***';
      copy.settings.hasEmergencyAuth = Boolean(copy.settings.emergencyPasswordHash || copy.settings.emergencyPassword);
      copy.settings.dashboardShareKey = copy.settings.dashboardShareKey || 'readonly';
    } else {
      delete copy.settings.emergencyUsername;
      delete copy.settings.emergencyPassword;
      delete copy.settings.hasEmergencyAuth;
      delete copy.settings.dashboardShareKey;
    }

    // Prevent password hash or salt exposure
    delete copy.settings.emergencyPasswordHash;
    delete copy.settings.emergencyPasswordSalt;
  }

  return copy;
}

/**
 * Applies validated settings updates onto db and migrates default-following devices
 * when Default SNMP Community changes so existing devices do not stay stuck on 'public'.
 */
function applySettingsUpdate(db, cleanSettings = {}) {
  const prev = db.settings || {};
  const next = { ...prev, ...cleanSettings };
  // Always strip plaintext emergencyPassword once hashed credentials exist (BUG-002)
  if (next.emergencyPasswordHash) {
    delete next.emergencyPassword;
  }
  const snmpChanged =
    prev.defaultCommunity !== next.defaultCommunity ||
    prev.defaultModule !== next.defaultModule ||
    prev.prometheusUrl !== next.prometheusUrl;
  const pollerChanged = prev.refreshInterval !== next.refreshInterval;

  // If dashboardShareKey rotated, immediately revoke existing shared wallboard sessions (BUG-005)
  if (
    cleanSettings.dashboardShareKey !== undefined &&
    (prev.dashboardShareKey || 'readonly') !== (next.dashboardShareKey || 'readonly')
  ) {
    for (const [tok, sess] of sessions.entries()) {
      if (sess && sess.isShared) {
        sessions.delete(tok);
      }
    }
  }

  if (cleanSettings.defaultCommunity !== undefined && Array.isArray(db.devices)) {
    const prevComm = String(prev.defaultCommunity || 'public').trim();
    const nextComm = String(next.defaultCommunity || 'public').trim();
    if (prevComm !== nextComm || nextComm !== 'public') {
      db.devices = db.devices.map(d => {
        if (!d || typeof d !== 'object') return d;
        const devComm = String(d.community || '').trim();
        const isDefaultInherited = !d.hasCustomCommunity && (!devComm || devComm === prevComm || devComm === 'public');
        if (isDefaultInherited) {
          return { ...d, community: '', hasCustomCommunity: false };
        }
        return d;
      });
    }
  }

  db.settings = next;
  return { snmpChanged, pollerChanged };
}

/**
 * Merges incoming device payloads without hardcoding 'public' onto devices
 * that intend to inherit the system Default SNMP Community dynamically.
 */
function mergeIncomingDevices(existingDevices = [], incomingDevices = [], currentDefaultCommunity = 'public') {
  const defaultComm = String(currentDefaultCommunity || 'public').trim();
  const existingMap = new Map();
  (existingDevices || []).forEach(d => {
    if (d && d.ip) {
      const cleanComm = d.community ? String(d.community).trim() : '';
      const isLegacyDefault = d.hasCustomCommunity === undefined && (cleanComm === 'public' || cleanComm === defaultComm);
      existingMap.set(d.ip, {
        community: cleanComm,
        hasCustomCommunity: Boolean(cleanComm && cleanComm !== '***' && !isLegacyDefault && d.hasCustomCommunity !== false),
      });
    }
  });

  return incomingDevices.map(d => {
    if (!d || typeof d !== 'object') return d;
    const { clearCommunity, useDefaultCommunity, ...rest } = d;
    const prev = existingMap.get(d.ip);

    if (clearCommunity === true || useDefaultCommunity === true) {
      return { ...rest, community: '', hasCustomCommunity: false };
    }

    const rawComm = d.community !== undefined && d.community !== null ? String(d.community).trim() : '';
    if (rawComm && rawComm !== '***') {
      if (d.hasCustomCommunity === false) {
        return { ...rest, community: '', hasCustomCommunity: false };
      }
      const isIncomingLegacyDefault =
        d.hasCustomCommunity === undefined &&
        (rawComm === 'public' || rawComm === defaultComm) &&
        !prev?.hasCustomCommunity;
      if (isIncomingLegacyDefault) {
        return { ...rest, community: '', hasCustomCommunity: false };
      }
      return { ...rest, community: rawComm, hasCustomCommunity: true };
    }

    if (d.hasCustomCommunity === false) {
      return { ...rest, community: '', hasCustomCommunity: false };
    }

    if (prev && prev.hasCustomCommunity && prev.community) {
      return { ...rest, community: prev.community, hasCustomCommunity: true };
    }

    return { ...rest, community: '', hasCustomCommunity: false };
  });
}

// CORS & Response Helper

// PBKDF2 Password Hashing Helper (SHA-512, 100,000 iterations)
function hashPassword(password, salt) {
  return crypto.pbkdf2Sync(String(password), String(salt), 100000, 64, 'sha512').toString('hex');
}

// Auth & Session Helpers
function parseCookies(req) {
  const list = {};
  const rc = req.headers?.cookie;
  if (rc) {
    rc.split(';').forEach(cookie => {
      const parts = cookie.split('=');
      list[parts.shift().trim()] = decodeURIComponent(parts.join('='));
    });
  }
  return list;
}

function getSessionFromReq(req) {
  // 1. Cookies: nm_session
  const cookies = parseCookies(req);
  let token = cookies['nm_session'];

  // 2. Authorization Header: Bearer <token>
  if (!token && req.headers?.authorization) {
    const parts = req.headers.authorization.split(' ');
    if (parts.length === 2 && parts[0].toLowerCase() === 'bearer') {
      token = parts[1].trim();
    }
  }

  // 3. Query string token for native EventSource (SSE) or client fallback
  if (!token && req.url) {
    try {
      const parsedUrl = new URL(req.url, `http://${req.headers?.host || 'localhost'}`);
      token = parsedUrl.searchParams.get('token') || parsedUrl.searchParams.get('session');
    } catch {}
  }

  // Note (BUG-005): Do NOT create virtual sessions from ?share=readonly query parameters.
  // Public TV Wallboard ViewOnly access must authenticate via POST /api/auth/share-session
  // and receive a scoped HttpOnly nm_session cookie.

  if (!token) return null;
  const session = sessions.get(token);
  if (session && session.expires > Date.now()) {
    session.expires = Date.now() + (session.isShared ? 30 * 24 * 60 * 60 * 1000 : SESSION_EXPIRY); // rolling session
    return session;
  }
  if (session) sessions.delete(token);
  return null;
}

const checkSession = getSessionFromReq;
const getSession = checkSession;

// Strict Read-Only Allowlist for Shared Dashboard ViewOnly Sessions (BUG-005)
const SHARED_PROMETHEUS_ALLOWED_METRICS = [
  'up',
  'probe_success',
  'probe_duration_seconds',
  'sysName',
  'sysUpTime',
  'hwEntityCpuUsage',
  'cpmCPUTotal5minRev',
  'rlCpuUtilDuringLast5Minutes',
  'hpSwitchCpuStat',
  'hrProcessorLoad',
  'snAgGblDynMemUtil',
  'hwEntityMemUsage',
  'cpmCPUMemoryUsed',
  'cpmCPUMemoryFree',
  'ciscoMemoryPoolUsed',
  'ciscoMemoryPoolFree',
  'hpSwitchMemoryAllocated',
  'hpSwitchMemoryTotal',
  'hrStorageUsed',
  'hrStorageSize',
  'ifHCInOctets',
  'ifHCOutOctets',
  'ifInOctets',
  'ifOutOctets',
];

function isAllowedSharedPrometheusQuery(queryStr) {
  const q = String(queryStr || '').trim();
  if (!q || q.length > 2048) return false;
  // Must reference at least one allowed dashboard telemetry metric and must not contain admin/destructive tokens
  return SHARED_PROMETHEUS_ALLOWED_METRICS.some((m) => q.includes(m));
}

function isAllowedForSharedSession(req) {
  if (!req || !req.url) return false;
  let parsedUrl;
  try {
    parsedUrl = new URL(req.url, `http://${req.headers?.host || 'localhost'}`);
  } catch {
    return false;
  }
  const pathname = parsedUrl.pathname;
  const method = (req.method || 'GET').toUpperCase();

  if (method === 'POST' && pathname === '/api/auth/logout') return true;
  if (method !== 'GET') return false;

  const allowedGetPaths = new Set([
    '/api/auth/me',
    '/api/storage',
    '/api/storage/all',
    '/api/storage/device_performance',
    '/api/storage/devices/performance',
    '/api/devices/performance',
    '/api/storage/stream/traffic',
    '/api/traffic',
    '/api/traffic/latest',
    '/api/storage/stream/alerts',
    '/api/alerts/active',
  ]);

  if (allowedGetPaths.has(pathname)) return true;

  if (pathname === '/api/prometheus/api/v1/query') {
    const queryParam = parsedUrl.searchParams.get('query');
    return isAllowedSharedPrometheusQuery(queryParam);
  }

  return false;
}

// Unified Authentication & RBAC Middleware
function requireAuth(req, res, { allowUnconfigured = false } = {}) {
  const session = getSessionFromReq(req);
  if (session) {
    if (session.isShared && !isAllowedForSharedSession(req)) {
      sendJson(res, 403, {
        success: false,
        ok: false,
        error: 'Forbidden. Shared Dashboard ViewOnly sessions are restricted to read-only dashboard telemetry.',
        code: 'FORBIDDEN_SHARED_SCOPE'
      });
      return null;
    }
    req.user = session;
    return session;
  }

  const db = readDb();
  const isConfigured = Boolean(db.settings && db.settings.isConfigured === true);
  if (!isConfigured && allowUnconfigured) {
    req.user = { username: 'bootstrap', role: 'Admin', isEmergency: false };
    return req.user;
  }

  sendJson(res, 401, {
    success: false,
    ok: false,
    error: 'Unauthorized. Valid authentication session required.',
    code: 'UNAUTHORIZED'
  });
  return null;
}

function requireRole(req, res, allowedRoles = [], options = {}) {
  if (!req.user) {
    const session = requireAuth(req, res, options);
    if (!session) return false;
  }
  if (req.user.isShared) {
    sendJson(res, 403, {
      success: false,
      ok: false,
      error: 'Forbidden. Shared Dashboard ViewOnly session cannot perform this action.',
      code: 'FORBIDDEN_SHARED_SCOPE'
    });
    return false;
  }
  if (!allowedRoles.includes(req.user.role)) {
    sendJson(res, 403, {
      success: false,
      ok: false,
      error: `Forbidden. Required role: ${allowedRoles.join(' or ')} (current: ${req.user.role})`,
      code: 'FORBIDDEN'
    });
    return false;
  }
  return true;
}

// Editor-level roles (aligned with AuthContext.jsx: Editor, Operator, Admin — BUG-015)
const EDITOR_ROLES = ['Editor', 'Operator', 'Admin'];

function requireEditor(req, res, options = {}) {
  return requireRole(req, res, EDITOR_ROLES, options);
}

function requireAdmin(req, res, options = {}) {
  return requireRole(req, res, ['Admin'], options);
}

// Short-TTL In-Memory Cache & Request Coalescing for Prometheus Proxy GET Queries
// Prevents duplicate upstream Prometheus load and rate-limit exhaustion when multiple
// NOC wallboards or dashboard panels query identical metrics within a 3-second window.
const promProxyCache = new Map();
const promProxyInFlight = new Map();
const PROM_PROXY_CACHE_TTL_MS = 3000;
const PROM_PROXY_ERROR_CACHE_TTL_MS = 4000; // Negative cache on 502 upstream errors (BUG-013)
const PROM_PROXY_CACHE_MAX_ENTRIES = 200;

// Emergency Break-Glass Authentication Helper
function verifyEmergencyCredentials(username, password, dbSettings = {}) {
  const configuredUser = (dbSettings.emergencyUsername || 'emergency').trim().toLowerCase();
  const inputUser = String(username || '').trim().toLowerCase();
  const inputPass = String(password || '');

  // Accept configured emergency username, 'emergency', 'localadmin', and 'admin' in emergency mode
  const allowedUsers = [configuredUser, 'emergency', 'localadmin', 'admin'];
  if (!allowedUsers.includes(inputUser)) {
    return false;
  }

  // 1. Check PBKDF2 hashed credentials (modern hardened format)
  if (dbSettings.emergencyPasswordHash && dbSettings.emergencyPasswordSalt) {
    try {
      const computedHash = hashPassword(inputPass, dbSettings.emergencyPasswordSalt);
      const expectedHash = String(dbSettings.emergencyPasswordHash);
      if (computedHash.length !== expectedHash.length) return false;
      return crypto.timingSafeEqual(Buffer.from(computedHash, 'utf8'), Buffer.from(expectedHash, 'utf8'));
    } catch (e) {
      return false;
    }
  }

  // 2. Legacy / plaintext fallback (for backwards compatibility with test harnesses and unmigrated DBs)
  const configuredPass = dbSettings.emergencyPassword || process.env.EMERGENCY_PASSWORD || 'emergency@netmon';
  if (inputPass.length !== configuredPass.length) {
    return false;
  }
  try {
    return crypto.timingSafeEqual(Buffer.from(inputPass), Buffer.from(configuredPass));
  } catch (e) {
    return inputPass === configuredPass;
  }
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
  });
  res.end(JSON.stringify(payload));
}

// Parse request JSON body
function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 1e7) { // 10MB limit
        req.destroy();
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      if (!body.trim()) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch (err) {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

// Initialize database on startup
readDb();

const trafficSubscribers = new Set();
let latestTrafficData = null;
let trafficPollerStarted = false;

function buildWanPromQL(dir = 'in', wanIf = '', wanIp = '') {
  const metricHC = dir === 'in' ? 'ifHCInOctets' : 'ifHCOutOctets';
  const metricStd = dir === 'in' ? 'ifInOctets' : 'ifOutOctets';

  const clauses = [];

  // Clause 1: Explicit interface configured by user (if specified and not 'auto'/'default')
  const cleanIf = (wanIf || '').trim();
  const cleanIp = (wanIp || '').trim();
  if (cleanIf && !['auto', 'default', 'none'].includes(cleanIf.toLowerCase())) {
    if (cleanIp) {
      clauses.push(`((sum(rate(${metricHC}{instance=~".*${cleanIp}.*", ifDescr=~".*${cleanIf}.*"}[5m]) or rate(${metricStd}{instance=~".*${cleanIp}.*", ifDescr=~".*${cleanIf}.*"}[5m])) * 8 / 1000000) > 0)`);
    } else {
      clauses.push(`((sum(rate(${metricHC}{ifDescr=~".*${cleanIf}.*"}[5m]) or rate(${metricStd}{ifDescr=~".*${cleanIf}.*"}[5m])) * 8 / 1000000) > 0)`);
      clauses.push(`((sum(rate(${metricHC}{ifName=~".*${cleanIf}.*"}[5m]) or rate(${metricStd}{ifName=~".*${cleanIf}.*"}[5m])) * 8 / 1000000) > 0)`);
      clauses.push(`((sum(rate(${metricHC}{ifAlias=~".*${cleanIf}.*"}[5m]) or rate(${metricStd}{ifAlias=~".*${cleanIf}.*"}[5m])) * 8 / 1000000) > 0)`);
    }
  }

  // Clause 2: Standard WAN/Internet/ISP aliases
  clauses.push(`((sum(rate(${metricHC}{ifAlias=~"(?i).*(internet|palo|wan|tot|ais|true|isp|gateway).*"}[5m]) or rate(${metricStd}{ifAlias=~"(?i).*(internet|palo|wan|tot|ais|true|isp|gateway).*"}[5m])) * 8 / 1000000) > 0)`);

  // Clause 3: Uplink / Backbone aliases and TenGigabit/Port-channel interfaces
  clauses.push(`((sum(rate(${metricHC}{ifAlias=~"(?i).*(uplink|core|backbone).*"}[5m]) or rate(${metricStd}{ifAlias=~"(?i).*(uplink|core|backbone).*"}[5m])) * 8 / 1000000) > 0)`);
  clauses.push(`((sum(rate(${metricHC}{ifDescr=~"(?i)(ten|twenty|port-channel).*"}[5m]) or rate(${metricStd}{ifDescr=~"(?i)(ten|twenty|port-channel).*"}[5m])) * 8 / 1000000) > 0)`);

  // Clause 4: Top switch / Core throughput fallback
  clauses.push(`((max(sum by (instance) (rate(${metricHC}[5m]) or rate(${metricStd}[5m]))) * 8 / 1000000) > 0)`);

  // Clause 5: Safe zero baseline
  clauses.push(`vector(0)`);

  return clauses.join(' or ');
}



let trafficTimer = null;
let alertTimer = null;
let perfTimer = null;

function getBackendRefreshIntervalMs() {
  try {
    const db = readDb();
    const sec = parseInt(db.settings?.refreshInterval, 10);
    if (!isNaN(sec) && sec >= 3 && sec <= 120) {
      return sec * 1000;
    }
  } catch {}
  return 10000;
}

async function pollTraffic() {
  try {
    const db = readDb();
    const promUrl = db.settings.prometheusUrl || 'http://127.0.0.1:9090';
    const wanIf = (db.settings && db.settings.wanInterface) ? db.settings.wanInterface : '';
    const wanIp = (db.settings && db.settings.wanIp) ? db.settings.wanIp : '';
    
    const syncTime = Math.floor(Date.now() / 15000) * 15;
    const start = syncTime - 60 * 15;
    const step = '15s';
    
    const wanInPromQL = buildWanPromQL('in', wanIf, wanIp);
    const wanOutPromQL = buildWanPromQL('out', wanIf, wanIp);
    
    const queries = [
      encodeURIComponent(wanInPromQL),
      encodeURIComponent(wanOutPromQL),
      encodeURIComponent('sum by (instance) (rate(ifHCInOctets[5m]) or rate(ifInOctets[5m])) * 8 / 1000000'),
      encodeURIComponent('sum by (instance) (rate(ifHCOutOctets[5m]) or rate(ifOutOctets[5m])) * 8 / 1000000')
    ];
    
    const timeoutMs = parseInt(process.env.TRAFFIC_QUERY_TIMEOUT, 10) || 8000;
    const fetchWithTimeout = (u) => {
      const controller = new AbortController();
      const tid = setTimeout(() => controller.abort(), timeoutMs);
      return fetch(u, { signal: controller.signal })
        .then(r => r.json())
        .catch(() => null)
        .finally(() => clearTimeout(tid));
    };

    const [rIn, rOut, rDevIn, rDevOut] = await Promise.all([
      fetchWithTimeout(promUrl + '/api/v1/query_range?query=' + queries[0] + '&start=' + start + '&end=' + syncTime + '&step=' + step),
      fetchWithTimeout(promUrl + '/api/v1/query_range?query=' + queries[1] + '&start=' + start + '&end=' + syncTime + '&step=' + step),
      fetchWithTimeout(promUrl + '/api/v1/query?query=' + queries[2] + '&time=' + syncTime),
      fetchWithTimeout(promUrl + '/api/v1/query?query=' + queries[3] + '&time=' + syncTime)
    ]);

    const hasValidIn = rIn && rIn.status === 'success' && Array.isArray(rIn.data?.result) && rIn.data.result.length > 0;
    const hasValidOut = rOut && rOut.status === 'success' && Array.isArray(rOut.data?.result) && rOut.data.result.length > 0;
    const hasData = Boolean(hasValidIn || hasValidOut);

    latestTrafficData = {
      time: syncTime,
      status: hasData ? 'ok' : 'no_data',
      resIn: hasValidIn ? rIn.data.result : null,
      resOut: hasValidOut ? rOut.data.result : null,
      resDevIn: rDevIn && rDevIn.data ? rDevIn.data.result : null,
      resDevOut: rDevOut && rDevOut.data ? rDevOut.data.result : null
    };

    const payload = JSON.stringify(latestTrafficData);
    trafficSubscribers.forEach(res => {
      try {
        res.write('data: ' + payload + '\n\n');
      } catch {
        trafficSubscribers.delete(res);
      }
    });
  } catch (e) {
    console.warn('[Server] Traffic poller error:', e.message);
    latestTrafficData = {
      time: Math.floor(Date.now() / 15000) * 15,
      status: 'no_data',
      error: e.message,
      resIn: null,
      resOut: null,
      resDevIn: null,
      resDevOut: null
    };
  }
}

function restartBackendPollers() {
  const intervalMs = getBackendRefreshIntervalMs();
  console.log(`[Pollers] Rescheduling runtime pollers: traffic=${intervalMs/1000}s, alerts=${Math.max(intervalMs, 5000)/1000}s, perf=${Math.max(intervalMs * 2, 10000)/1000}s`);

  if (trafficTimer) clearInterval(trafficTimer);
  if (alertTimer) clearInterval(alertTimer);
  if (perfTimer) clearInterval(perfTimer);

  trafficTimer = setInterval(pollTraffic, intervalMs);
  if (typeof pollAlerts === 'function') {
    alertTimer = setInterval(pollAlerts, Math.max(intervalMs, 5000));
  }
  if (typeof pollPerf === 'function') {
    perfTimer = setInterval(pollPerf, Math.max(intervalMs * 2, 10000));
  }
}

/// --- Unified Alert Engine & LINE Integration (Backend Source of Truth) ---
const ALERT_HISTORY_FILE = path.join(DATA_DIR, 'alert_history.json');
const ALERT_ACK_FILE = path.join(DATA_DIR, 'alert_ack.json');
const ALERT_NOTIFIED_FILE = path.join(DATA_DIR, 'alert_notified.json');

const alertSubscribers = new Set();
// Periodic SSE keepalive comment (: keepalive\n\n) every 15s to prevent timeouts
setInterval(() => {
  if (alertSubscribers.size > 0) {
    for (const sub of alertSubscribers) {
      try { sub.write(': keepalive\n\n'); } catch { alertSubscribers.delete(sub); }
    }
  }
  if (trafficSubscribers && trafficSubscribers.size > 0) {
    for (const sub of trafficSubscribers) {
      try { sub.write(': keepalive\n\n'); } catch { trafficSubscribers.delete(sub); }
    }
  }
}, 15000);
let activeAlertsMap = new Map(); // id -> normalized alert
let acknowledgedAlertIds = new Set(); // Set of alert IDs
let backendAlertHistory = []; // Array of resolved alert records
let notifiedAlertIds = new Set(); // Set of firing alert IDs that have already notified LINE
let offlinePendingMap = new Map(); // ip -> timestamp when first seen offline (anti-flapping grace period)
let isPollingAlerts = false; // Mutex to prevent overlapping pollAlerts executions
let latestAlerts = []; // Array of normalized alerts for SSE & GET
let latestIcmpStatus = {};

function formatThaiTime(ts = Date.now()) {
  try {
    return new Date(ts).toLocaleTimeString('th-TH', { timeZone: 'Asia/Bangkok', hour12: false });
  } catch {
    return new Date(ts).toLocaleTimeString('th-TH');
  }
}

function formatThaiDateTime(ts = Date.now()) {
  try {
    return new Date(ts).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', hour12: false });
  } catch {
    return new Date(ts).toLocaleString('th-TH');
  }
}

function loadAlertState() {
  try {
    if (fs.existsSync(ALERT_ACK_FILE)) {
      const raw = fs.readFileSync(ALERT_ACK_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        acknowledgedAlertIds = new Set(parsed);
        console.log(`[AlertEngine] Loaded ${acknowledgedAlertIds.size} acknowledged alert IDs.`);
      }
    }
  } catch (err) {
    console.warn('[AlertEngine] Could not load alert_ack.json:', err.message);
  }

  try {
    if (fs.existsSync(ALERT_HISTORY_FILE)) {
      const raw = fs.readFileSync(ALERT_HISTORY_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        backendAlertHistory = parsed;
        console.log(`[AlertEngine] Loaded ${backendAlertHistory.length} alert history records.`);
      }
    }
  } catch (err) {
    console.warn('[AlertEngine] Could not load alert_history.json:', err.message);
  }

  try {
    if (fs.existsSync(ALERT_NOTIFIED_FILE)) {
      const raw = fs.readFileSync(ALERT_NOTIFIED_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        notifiedAlertIds = new Set(parsed);
        console.log(`[AlertEngine] Loaded ${notifiedAlertIds.size} notified alert IDs.`);
      }
    }
  } catch (err) {
    console.warn('[AlertEngine] Could not load alert_notified.json:', err.message);
  }
}

function saveAcknowledgedAlerts() {
  try {
    const tmp = `${ALERT_ACK_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(Array.from(acknowledgedAlertIds)), 'utf8');
    fs.renameSync(tmp, ALERT_ACK_FILE);
  } catch (err) {
    console.warn('[AlertEngine] Could not save alert_ack.json:', err.message);
  }
}

function saveAlertHistory() {
  try {
    const tmp = `${ALERT_HISTORY_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(backendAlertHistory.slice(-1000)), 'utf8');
    fs.renameSync(tmp, ALERT_HISTORY_FILE);
  } catch (err) {
    console.warn('[AlertEngine] Could not save alert_history.json:', err.message);
  }
}

function saveNotifiedAlerts() {
  try {
    const tmp = `${ALERT_NOTIFIED_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(Array.from(notifiedAlertIds)), 'utf8');
    fs.renameSync(tmp, ALERT_NOTIFIED_FILE);
  } catch (err) {
    console.warn('[AlertEngine] Could not save alert_notified.json:', err.message);
  }
}

loadAlertState();

function broadcastActiveAlerts() {
  latestAlerts = Array.from(activeAlertsMap.values());
  const payload = JSON.stringify(latestAlerts);
  alertSubscribers.forEach(sub => {
    try {
      sub.write('data: ' + payload + '\n\n');
    } catch {}
  });
}

function normalizeAlert(raw) {
  const cleanIp = (raw.deviceIp || raw.instance || raw.target || '').replace(/:\d+$/, '').trim();
  const alertName = raw.title || raw.name || 'Alert';
  const startsAt = typeof raw.startsAt === 'number' ? raw.startsAt : (raw.startsAt ? new Date(raw.startsAt).getTime() : Date.now());

  return {
    id: raw.id,
    type: raw.type || 'prometheus',
    severity: raw.severity === 'critical' ? 'critical' : (raw.severity === 'warning' ? 'warning' : 'info'),
    deviceIp: cleanIp,
    deviceName: raw.deviceName || cleanIp,
    title: alertName,
    message: raw.message || raw.description || 'Threshold exceeded',
    startsAt,
    status: raw.status || 'firing',
    acknowledged: !!raw.acknowledged,
    // UI compatibility aliases
    name: alertName,
    description: raw.message || raw.description || 'Threshold exceeded',
    instance: cleanIp,
    time: formatThaiTime(startsAt)
  };
}

async function pollAlerts() {
    if (isPollingAlerts) return;
    isPollingAlerts = true;
    try {
      const db = readDb();
      const promUrl = (db.settings?.prometheusUrl || 'http://127.0.0.1:9090').replace(/\/+$/, '');
      const alertRules = {
        cpuThreshold: 80,
        memoryThreshold: 85,
        latencyThreshold: 150,
        poeThreshold: 80,
        tempThreshold: 65,
        offlineTimeout: 10,
        offlineEnabled: true,
        cpuEnabled: true,
        memoryEnabled: true,
        latencyEnabled: true,
        poeEnabled: true,
        tempEnabled: true,
        hardwareEnabled: true,
        rebootEnabled: true,
        ...(db.alert_rules || {})
      };

      const [resAlerts, probeRes, latencyRes, upRes] = await Promise.allSettled([
        fetch(promUrl + '/api/v1/query?query=' + encodeURIComponent('ALERTS{alertstate="firing"}'), { signal: AbortSignal.timeout(5000) }).then(r => r.json()),
        fetch(promUrl + '/api/v1/query?query=' + encodeURIComponent('probe_success'), { signal: AbortSignal.timeout(5000) }).then(r => r.json()),
        fetch(promUrl + '/api/v1/query?query=' + encodeURIComponent('probe_duration_seconds'), { signal: AbortSignal.timeout(5000) }).then(r => r.json()),
        fetch(promUrl + '/api/v1/query?query=' + encodeURIComponent('up'), { signal: AbortSignal.timeout(5000) }).then(r => r.json())
      ]);

      const newAlertsMap = new Map();

      // Device IP -> Device Name map
      const devNameMap = {};
      (db.devices || []).forEach(d => {
        if (d && d.ip) devNameMap[d.ip.trim()] = d.name || d.ip.trim();
      });

      // 1. Process Prometheus Native ALERTS{alertstate="firing"}
      if (resAlerts.status === 'fulfilled' && resAlerts.value?.status === 'success' && Array.isArray(resAlerts.value?.data?.result)) {
        resAlerts.value.data.result.forEach(r => {
          const rawInst = r.metric?.instance || r.metric?.target || 'unknown';
          const cleanIp = rawInst.replace(/:\d+$/, '').trim();
          const alertName = r.metric?.alertname || 'PrometheusAlert';
          const id = `prom-${alertName.toLowerCase()}-${cleanIp}`;

          const lowerName = alertName.toLowerCase();
          let type = 'prometheus';
          if (lowerName.includes('cpu')) type = 'cpu';
          else if (lowerName.includes('mem')) type = 'memory';
          else if (lowerName.includes('latency') || lowerName.includes('ping')) type = 'latency';
          else if (lowerName.includes('poe') || lowerName.includes('power')) type = 'poe';
          else if (lowerName.includes('temp') || lowerName.includes('fan') || lowerName.includes('psu')) type = 'hardware';
          else if (lowerName.includes('interface') || lowerName.includes('link')) type = 'interface';

          const existing = activeAlertsMap.get(id);
          const startsAt = existing ? existing.startsAt : Date.now();

          newAlertsMap.set(id, normalizeAlert({
            id,
            type,
            severity: r.metric?.severity || 'warning',
            deviceIp: cleanIp,
            deviceName: devNameMap[cleanIp] || cleanIp,
            title: alertName,
            message: r.metric?.description || r.metric?.summary || 'Metric threshold exceeded in Prometheus',
            startsAt,
            status: 'firing',
            acknowledged: acknowledgedAlertIds.has(id),
          }));
        });
      }

      // 2. Map ICMP Probe Results & Latency (blackbox)
      const icmpStatus = {};
      const icmpLatencyMs = {};
      if (probeRes.status === 'fulfilled' && probeRes.value?.status === 'success' && Array.isArray(probeRes.value?.data?.result)) {
        probeRes.value.data.result.forEach(r => {
          const inst = (r.metric?.instance || r.metric?.target || '').replace(/:\d+$/, '').trim();
          const isSuccess = r.value && r.value[1] === '1';
          const job = r.metric?.job || '';
          const module = r.metric?.module || '';
          if (job.startsWith('blackbox') || module === 'icmp') {
            if (inst) icmpStatus[inst] = (icmpStatus[inst] === true) || isSuccess;
          }
        });
      }

      if (latencyRes.status === 'fulfilled' && latencyRes.value?.status === 'success' && Array.isArray(latencyRes.value?.data?.result)) {
        latencyRes.value.data.result.forEach(r => {
          const inst = (r.metric?.instance || r.metric?.target || '').replace(/:\d+$/, '').trim();
          const sec = r.value ? parseFloat(r.value[1]) : NaN;
          const job = r.metric?.job || '';
          const module = r.metric?.module || '';
          if ((job.startsWith('blackbox') || module === 'icmp') && inst && !isNaN(sec) && sec > 0) {
            icmpLatencyMs[inst] = sec * 1000;
          }
        });
      }

      // 2.5 Active Double-Check & Fallback ICMP Probe for any device NOT confirmed alive (false or undefined)
      // Eliminates False Offline alerts when Blackbox Exporter drops a single ICMP packet during a 30s-60s scrape window
      const enabledDevices = Array.isArray(db.devices)
        ? db.devices.filter(d => d && d.ip && !db.deletedIps?.includes(d.ip.trim()) && d.enabled !== false && d.disabled !== true && d.status !== 'disabled')
        : [];

      const unconfirmedPingDevices = enabledDevices.filter(d => icmpStatus[d.ip.trim()] !== true);
      if (unconfirmedPingDevices.length > 0) {
        const PING_CONCURRENCY = 8;
        for (let i = 0; i < unconfirmedPingDevices.length; i += PING_CONCURRENCY) {
          const batch = unconfirmedPingDevices.slice(i, i + PING_CONCURRENCY);
          await Promise.all(batch.map(async (d) => {
            const ip = d.ip.trim();
            try {
              // Probe with up to 2 attempts to prevent single-packet CoPP / ARP loss false negatives
              let pRes = await ping.promise.probe(ip, { timeout: 2 });
              if (!pRes || pRes.alive !== true) {
                pRes = await ping.promise.probe(ip, { timeout: 2 });
              }
              const alive = Boolean(pRes && pRes.alive === true);
              icmpStatus[ip] = alive;
              if (alive && pRes.time !== undefined && pRes.time !== 'unknown') {
                const rtt = parseFloat(pRes.time);
                if (!isNaN(rtt) && rtt >= 0) icmpLatencyMs[ip] = rtt;
              }
            } catch {
              icmpStatus[ip] = false;
            }
          }));
        }
      }

      // 3. Evaluate Offline & High Latency States for every active device
      const offlineDelayMs = Math.max(0, Number(alertRules.offlineTimeout ?? 0)) * 1000;
      const offlineSeverity = alertRules.offlineSeverity === 'warning' ? 'warning' : 'critical';
      for (const d of enabledDevices) {
        const ip = d.ip.trim();
        const isAlive = icmpStatus[ip];

        if (isAlive === false) {
          if (alertRules.offlineEnabled !== false) {
            const id = `offline-${ip}`;
            const existing = activeAlertsMap.get(id);
            const nowMs = Date.now();
            if (!offlinePendingMap.has(ip)) {
              offlinePendingMap.set(ip, existing ? existing.startsAt : nowMs);
            }
            const firstOfflineAt = offlinePendingMap.get(ip);
            // Fire immediately if already active, if offlineTimeout is 0, or once grace period has elapsed
            if (existing || offlineDelayMs === 0 || (nowMs - firstOfflineAt) >= offlineDelayMs) {
              const startsAt = existing ? existing.startsAt : firstOfflineAt;
              newAlertsMap.set(id, normalizeAlert({
                id,
                type: 'offline',
                severity: offlineSeverity,
                deviceIp: ip,
                deviceName: d.name || ip,
                title: 'Device Offline',
                message: `The device is not responding to ICMP ping requests (Ping failed).`,
                startsAt,
                status: 'firing',
                acknowledged: acknowledgedAlertIds.has(id),
              }));
            }
          }
        } else {
          // Device is alive: clear offline pending tracker
          offlinePendingMap.delete(ip);

          // Check High Latency threshold for online devices
          const latMs = icmpLatencyMs[ip];
          const latThreshold = Number(alertRules.latencyThreshold) || 150;
          const latCritThreshold = Math.max(latThreshold, Number(alertRules.latencyCriticalThreshold) || Math.max(latThreshold * 2, 300));
          if (alertRules.latencyEnabled !== false && latMs !== undefined && !isNaN(latMs) && latMs > latThreshold) {
            const id = `latency-${ip}`;
            const existing = activeAlertsMap.get(id);
            const startsAt = existing ? existing.startsAt : Date.now();
            const isCrit = latMs >= latCritThreshold;
            newAlertsMap.set(id, normalizeAlert({
              id,
              type: 'latency',
              severity: isCrit ? 'critical' : 'warning',
              deviceIp: ip,
              deviceName: d.name || ip,
              title: 'High Network Latency',
              message: `ICMP response time reached ${Math.round(latMs)} ms (${isCrit ? `Critical ≥ ${latCritThreshold}` : `Warning > ${latThreshold}`} ms)`,
              startsAt,
              status: 'firing',
              acknowledged: acknowledgedAlertIds.has(id),
            }));
          }
        }
      }

      // 4. Evaluate Hardware & PoE Telemetry Thresholds from Backend SNMP Poller
      for (const d of enabledDevices) {
        const ip = d.ip.trim();
        if (icmpStatus[ip] === false) continue; // Skip telemetry alerts if device is offline

        const perf = devicePerfCache[ip];
        if (!perf) continue;

        // 4.1 CPU threshold
        const cpuWarn = Number(alertRules.cpuThreshold) || 80;
        const cpuCrit = Math.max(cpuWarn, Number(alertRules.cpuCriticalThreshold) || 90);
        if (alertRules.cpuEnabled !== false && perf.cpu != null && perf.cpu > cpuWarn) {
          const id = `cpu-${ip}`;
          const existing = activeAlertsMap.get(id);
          const startsAt = existing ? existing.startsAt : Date.now();
          const isCrit = perf.cpu >= cpuCrit;
          newAlertsMap.set(id, normalizeAlert({
            id,
            type: 'cpu',
            severity: isCrit ? 'critical' : 'warning',
            deviceIp: ip,
            deviceName: d.name || ip,
            title: 'High CPU Utilization',
            message: `CPU usage reached ${perf.cpu.toFixed(1)}% (${isCrit ? `Critical ≥ ${cpuCrit}%` : `Warning > ${cpuWarn}%`})`,
            startsAt,
            status: 'firing',
            acknowledged: acknowledgedAlertIds.has(id),
          }));
        }

        // 4.2 Memory threshold
        const memWarn = Number(alertRules.memoryThreshold) || 85;
        const memCrit = Math.max(memWarn, Number(alertRules.memoryCriticalThreshold) || 95);
        if (alertRules.memoryEnabled !== false && perf.memory != null && perf.memory > memWarn) {
          const id = `mem-${ip}`;
          const existing = activeAlertsMap.get(id);
          const startsAt = existing ? existing.startsAt : Date.now();
          const isCrit = perf.memory >= memCrit;
          newAlertsMap.set(id, normalizeAlert({
            id,
            type: 'memory',
            severity: isCrit ? 'critical' : 'warning',
            deviceIp: ip,
            deviceName: d.name || ip,
            title: 'High Memory Usage',
            message: `Memory usage reached ${perf.memory.toFixed(1)}% (${isCrit ? `Critical ≥ ${memCrit}%` : `Warning > ${memWarn}%`})`,
            startsAt,
            status: 'firing',
            acknowledged: acknowledgedAlertIds.has(id),
          }));
        }

        // 4.3 PoE Power Utilization (Allocated Power % & Actual Consumption %)
        if (alertRules.poeEnabled !== false && perf.poe && perf.poe.budgetWatts > 0) {
          const poeThreshold = Number(alertRules.poeThreshold) || 80;
          const poeCritThreshold = Math.max(poeThreshold, Number(alertRules.poeCriticalThreshold) || 90);
          const poeMode = alertRules.poeEvalMode || 'both';
          const allocPct = perf.poe.allocatedPercent ?? Math.round(((perf.poe.allocatedWatts ?? 0) / perf.poe.budgetWatts) * 100);
          const actualPct = perf.poe.actualPercent ?? perf.poe.percent ?? Math.round(((perf.poe.actualWatts ?? perf.poe.usedWatts ?? 0) / perf.poe.budgetWatts) * 100);

          let evaluatedPoePct = Math.max(allocPct || 0, actualPct || 0);
          if (poeMode === 'allocated') evaluatedPoePct = allocPct || 0;
          else if (poeMode === 'actual') evaluatedPoePct = actualPct || 0;

          if (evaluatedPoePct >= poeThreshold) {
            const id = `poe-${ip}`;
            const existing = activeAlertsMap.get(id);
            const startsAt = existing ? existing.startsAt : Date.now();
            const isCrit = evaluatedPoePct >= poeCritThreshold;
            newAlertsMap.set(id, normalizeAlert({
              id,
              type: 'poe',
              severity: isCrit ? 'critical' : 'warning',
              deviceIp: ip,
              deviceName: d.name || ip,
              title: 'High PoE Power Utilization',
              message: `PoE Allocated: ${perf.poe.allocatedWatts ?? 0} W (${allocPct}%) · Actual: ${perf.poe.actualWatts ?? perf.poe.usedWatts ?? 0} W (${actualPct}%) / Budget: ${perf.poe.budgetWatts} W (${isCrit ? `Critical ≥ ${poeCritThreshold}%` : `Warning ≥ ${poeThreshold}%`})`,
              startsAt,
              status: 'firing',
              acknowledged: acknowledgedAlertIds.has(id),
            }));
          }
        }

        // 4.4 Chassis Temperature (°C)
        if (alertRules.tempEnabled !== false && perf.temp != null && !isNaN(perf.temp)) {
          const tempThreshold = Number(alertRules.tempThreshold) || 65;
          const tempCritThreshold = Math.max(tempThreshold, Number(alertRules.tempCriticalThreshold) || (tempThreshold + 10));
          if (perf.temp >= tempThreshold) {
            const id = `temp-${ip}`;
            const existing = activeAlertsMap.get(id);
            const startsAt = existing ? existing.startsAt : Date.now();
            const isCrit = perf.temp >= tempCritThreshold;
            newAlertsMap.set(id, normalizeAlert({
              id,
              type: 'hardware',
              severity: isCrit ? 'critical' : 'warning',
              deviceIp: ip,
              deviceName: d.name || ip,
              title: 'High Device Temperature',
              message: `Chassis temperature reached ${perf.temp}°C (${isCrit ? `Critical ≥ ${tempCritThreshold}°C` : `Warning ≥ ${tempThreshold}°C`})`,
              startsAt,
              status: 'firing',
              acknowledged: acknowledgedAlertIds.has(id),
            }));
          }
        }

        // 4.5 Hardware PSU & Cooling Fan Status
        if (alertRules.hardwareEnabled !== false) {
          if (alertRules.psuEnabled !== false && perf.psu && (perf.psu.status === 'critical' || perf.psu.status === 'warning')) {
            const id = `psu-${ip}`;
            const existing = activeAlertsMap.get(id);
            const startsAt = existing ? existing.startsAt : Date.now();
            newAlertsMap.set(id, normalizeAlert({
              id,
              type: 'hardware',
              severity: perf.psu.status === 'critical' ? 'critical' : 'warning',
              deviceIp: ip,
              deviceName: d.name || ip,
              title: 'Power Supply (PSU) Anomaly',
              message: `Power Supply status reported as: ${perf.psu.label || perf.psu.status}`,
              startsAt,
              status: 'firing',
              acknowledged: acknowledgedAlertIds.has(id),
            }));
          }

          if (alertRules.fanEnabled !== false && perf.fans && (perf.fans.status === 'critical' || perf.fans.status === 'warning')) {
            const id = `fan-${ip}`;
            const existing = activeAlertsMap.get(id);
            const startsAt = existing ? existing.startsAt : Date.now();
            newAlertsMap.set(id, normalizeAlert({
              id,
              type: 'hardware',
              severity: perf.fans.status === 'critical' ? 'critical' : 'warning',
              deviceIp: ip,
              deviceName: d.name || ip,
              title: 'Cooling Fan Anomaly',
              message: `Cooling Fan status reported as: ${perf.fans.label || perf.fans.status}`,
              startsAt,
              status: 'firing',
              acknowledged: acknowledgedAlertIds.has(id),
            }));
          }
        }

        // 4.6 Recent Device Reboot Detection
        const rebootWindowMins = Math.max(1, Number(alertRules.rebootWindowMinutes) || 10);
        const isRebootWithinWindow = (perf.uptime != null && perf.uptime > 0 && perf.uptime < rebootWindowMins * 6000) || (rebootWindowMins === 10 && perf.rebootRecent === true);
        if (alertRules.rebootEnabled !== false && isRebootWithinWindow) {
          const id = `reboot-${ip}`;
          const existing = activeAlertsMap.get(id);
          const startsAt = existing ? existing.startsAt : Date.now();
          newAlertsMap.set(id, normalizeAlert({
            id,
            type: 'reboot',
            severity: alertRules.rebootSeverity === 'critical' ? 'critical' : 'warning',
            deviceIp: ip,
            deviceName: d.name || ip,
            title: 'Device Reboot Detected',
            message: `Device recently rebooted (System Uptime < ${rebootWindowMins} minutes).`,
            startsAt,
            status: 'firing',
            acknowledged: acknowledgedAlertIds.has(id),
          }));
        }
      }

      // 5. Detect Resolved Alerts (Transition: Firing -> Resolved)
      let historyChanged = false;
      const now = Date.now();
      for (const [id, oldAlert] of activeAlertsMap.entries()) {
        if (!newAlertsMap.has(id)) {
          const resolvedEntry = {
            ...oldAlert,
            status: 'resolved',
            endsAt: now,
            endTime: now,
            resolvedAt: now,
            startTime: oldAlert.startsAt,
            durationSeconds: Math.max(1, Math.round((now - oldAlert.startsAt) / 1000))
          };
          backendAlertHistory.push(resolvedEntry);
          historyChanged = true;

          if (acknowledgedAlertIds.has(id)) {
            acknowledgedAlertIds.delete(id);
            saveAcknowledgedAlerts();
          }

          if (notifiedAlertIds.has(id)) {
            notifiedAlertIds.delete(id);
          }

          console.log(`[AlertEngine] Alert resolved: ${id} (${oldAlert.title} on ${oldAlert.deviceIp})`);
        }
      }

      if (historyChanged) {
        saveAlertHistory();
      }

      // 6. Update activeAlertsMap & Broadcast to SSE
      activeAlertsMap = newAlertsMap;
      latestIcmpStatus = icmpStatus;
      broadcastActiveAlerts();
    } catch (e) {
      console.warn('[AlertEngine] Poller error:', e.message);
    } finally {
      isPollingAlerts = false;
    }
}

// =============================================================================
// REAL SNMP PERFORMANCE & HARDWARE HEALTH COLLECTOR (CPU, Mem, Temp, PSU, Fan, PoE)
// =============================================================================
let devicePerfCache = {}; // { [ip]: { ip, cpu, memory, uptime, serial, temp, psu, fans, poe, rebootRecent, health, lastUpdated } }
let devicePerfHistory = {}; // { [ip]: [ { t: timestamp, cpu: number|null, mem: number|null }, ... ] }

function loadPerfHistory() {
  try {
    if (fs.existsSync(PERF_HISTORY_FILE)) {
      const raw = fs.readFileSync(PERF_HISTORY_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        devicePerfHistory = parsed;
        console.log(`[Server] Loaded performance history for ${Object.keys(devicePerfHistory).length} devices.`);
      }
    }
  } catch (err) {
    console.warn('[Server] Could not load perf_history.json:', err.message);
  }
}

function savePerfHistory() {
  try {
    const tmp = `${PERF_HISTORY_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(devicePerfHistory), 'utf8');
    fs.renameSync(tmp, PERF_HISTORY_FILE);
  } catch (err) {
    console.warn('[Server] Could not save perf_history.json:', err.message);
  }
}

function purgeDeletedDeviceTelemetry(ips = []) {
  if (!Array.isArray(ips) || ips.length === 0) return;
  let dirty = false;
  ips.forEach((rawIp) => {
    const ip = String(rawIp || '').trim();
    if (!ip) return;
    if (Object.prototype.hasOwnProperty.call(devicePerfCache, ip)) {
      delete devicePerfCache[ip];
    }
    if (Object.prototype.hasOwnProperty.call(devicePerfHistory, ip)) {
      delete devicePerfHistory[ip];
      dirty = true;
    }
  });
  if (dirty) {
    savePerfHistory();
  }
}

/**
 * Synthesizes Prometheus Range Query format from NetMonitor's real SNMP telemetry history.
 * Used when Prometheus TSDB has 0 series for CPU/Memory (e.g. due to if_mib or Catalyst SMB switches).
 * Filters strictly to active devices so deleted devices never linger in Analytics (BUG-011).
 */
function synthesizePerfHistorySeries(isCpu, startSec, endSec) {
  const startMs = startSec * 1000;
  const endMs = endSec * 1000;
  const result = [];
  const db = readDb();
  const activeIpSet = new Set(getActiveDevices(db).map(d => String(d.ip || '').trim()).filter(Boolean));

  for (const [ip, points] of Object.entries(devicePerfHistory)) {
    if (!activeIpSet.has(ip)) continue;
    if (!Array.isArray(points) || points.length === 0) continue;

    let inWindow = points.filter(p => p && p.t >= startMs && p.t <= endMs);
    if (inWindow.length === 0 && points.length > 0) {
      inWindow = points.slice(-Math.min(points.length, 120));
    }
    if (inWindow.length === 0) continue;

    const values = [];
    inWindow.forEach(p => {
      const val = isCpu ? p.cpu : p.mem;
      if (val !== null && val !== undefined && !isNaN(val)) {
        const sec = Math.floor(p.t / 1000);
        values.push([sec, String(val)]);
      }
    });

    if (values.length > 0) {
      result.push({
        metric: { instance: ip, job: 'snmp' },
        values
      });
    }
  }

  return result;
}

loadPerfHistory();
const savePerfInterval = setInterval(savePerfHistory, 60000); // Auto-save memory history every 1 minute
if (savePerfInterval.unref) savePerfInterval.unref();

process.on('SIGINT', () => {
  savePerfHistory();
  process.exit(0);
});
process.on('SIGTERM', () => {
  savePerfHistory();
  process.exit(0);
});

process.on('unhandledRejection', (reason, promise) => {
  console.warn('[Server] Handled unhandledRejection:', reason ? (reason.message || reason) : 'Unknown reason');
});

process.on('uncaughtException', (err) => {
  console.error('[Server] Handled uncaughtException:', err.message);
});

function queryDevicePerformance(ip, community) {
  return new Promise((resolve) => {
    let session;
    try {
      session = snmp.createSession(ip, community, {
        timeout: 1500,
        retries: 1,
        version: snmp.Version2c
      });
      session.on('error', () => {});
    } catch {
      return resolve(null);
    }

    const scalarOids = [
      '1.3.6.1.2.1.1.3.0', // sysUpTime
      '1.3.6.1.2.1.1.1.0', // sysDescr
      '1.3.6.1.4.1.9.2.1.57.0', // cisco avgBusy5
      '1.3.6.1.4.1.9.6.1.101.1.8.0', // cisco smb cpu 5min
      '1.3.6.1.4.1.9.6.1.101.1.7.0', // cisco smb cpu 1min
      '1.3.6.1.4.1.11.2.14.11.5.1.9.6.1.0', // hpSwitchCpuStat
      '1.3.6.1.4.1.6574.1.1.0', // synoCPU
      '1.3.6.1.4.1.6574.1.3.0', // synoMemory
      '1.3.6.1.4.1.1991.1.1.2.1.53.0', // ruckus snAgGblDynMemUtil (%)
      '1.3.6.1.4.1.1991.1.1.2.1.52.0', // ruckus snAgGblCpuUtil1MinAvg (%)
      '1.3.6.1.4.1.1991.1.1.2.1.51.0', // ruckus snAgGblCpuUtil5SecAvg (%)
      '1.3.6.1.4.1.1991.1.1.2.1.35.0', // ruckus snAgGblCpuUtilData (%)
      '1.3.6.1.4.1.1991.1.1.1.1.2.0',  // ruckus snChasSerNum
      '1.3.6.1.4.1.1991.1.1.1.1.18.0', // ruckus snChasActualTemperature (0.5°C units)
      '1.3.6.1.4.1.1991.1.1.2.14.4.1.0', // ruckus snAgentPoeGblPowerCapacityTotal (mW)
      '1.3.6.1.4.1.1991.1.1.2.14.4.2.0', // ruckus snAgentPoeGblPowerCapacityFree (mW)
    ];

    const tableRoots = [
      '1.3.6.1.2.1.47.1.1.1.1.11',     // entPhysicalSerialNum
      '1.3.6.1.4.1.9.9.109.1.1.1.1.5', // cpmCPUTotal5minRev
      '1.3.6.1.4.1.9.9.48.1.1.1.5',    // ciscoMemoryPoolUsed
      '1.3.6.1.4.1.9.9.48.1.1.1.6',    // ciscoMemoryPoolFree
      '1.3.6.1.4.1.11.2.14.11.5.1.1.2.1.1.1.5', // hpSwitchMemoryTotal
      '1.3.6.1.4.1.11.2.14.11.5.1.1.2.1.1.1.7', // hpSwitchMemoryAllocated
      '1.3.6.1.2.1.25.3.3.1.2',       // hrProcessorLoad
      '1.3.6.1.4.1.9.9.13.1.3.1.3',    // ciscoEnvMonTemperatureValue
      '1.3.6.1.4.1.9.9.91.1.1.1.1.4',  // entSensorValue
      '1.3.6.1.4.1.9.6.1.101.53.15.1.10', // ciscoSmbTemperature (Catalyst 1200/1300/CBS)
      '1.3.6.1.4.1.9.9.13.1.5.1.3',    // ciscoEnvMonSupplyState
      '1.3.6.1.4.1.9.9.13.1.4.1.3',    // ciscoEnvMonFanState
      '1.3.6.1.4.1.1991.1.1.2.11.1.1.4', // ruckus snAgentCpuUtilValue (%)
      '1.3.6.1.4.1.1991.1.1.2.11.1.1.6', // ruckus snAgentCpuUtil100thPercent (0.01%)
      '1.3.6.1.4.1.1991.1.1.2.13.1.1.4', // ruckus snAgentTempValue (0.5°C units)
      '1.3.6.1.4.1.1991.1.1.1.2.1.1.3',  // ruckus snChasPwrSupplyOperStatus (2=normal, 3=failure)
      '1.3.6.1.4.1.1991.1.1.1.3.1.1.3',  // ruckus snChasFanOperStatus (2=normal, 3=failure)
      '1.3.6.1.2.1.105.1.3.1.1.2',     // pethMainPsePower (Total Nominal PoE Budget W)
      '1.3.6.1.2.1.105.1.3.1.1.4',     // pethMainPseConsumptionPower (Measured Main PSE Consumption W)
      '1.3.6.1.4.1.9.9.402.1.3.1.4',   // cpeExtMainPseUsedPower (Cisco Total Allocated PoE in mW)
      '1.3.6.1.4.1.9.6.1.101.108.1.3.1.3', // rlPethPseMainPowerConsumed (Cisco SMB/C1200/C1300)
      '1.3.6.1.4.1.9.6.1.101.108.1.3.1.4', // rlPethPseMainPowerAllocated (Cisco SMB/C1200/C1300)
    ];

    session.get(scalarOids, (err1, vbs1) => {
      session.getNext(tableRoots, async (err2, vbs2) => {
        const map = {};
        if (!err1 && vbs1) {
          vbs1.forEach(vb => {
            if (!snmp.isVarbindError(vb)) map[vb.oid] = vb.value.toString();
          });
        }
        if (!err2 && vbs2) {
          vbs2.forEach(vb => {
            if (!snmp.isVarbindError(vb)) map[vb.oid] = vb.value.toString();
          });
        }

        // 1. Uptime & Reboot Detection
        let uptime = null;
        let rebootRecent = false;
        if (map['1.3.6.1.2.1.1.3.0']) {
          uptime = parseInt(map['1.3.6.1.2.1.1.3.0'], 10);
          if (!isNaN(uptime) && uptime > 0 && uptime < 60000) { // < 10 mins (600s = 60,000 centiseconds)
            rebootRecent = true;
          }
        }

        // 2. Serial Number
        let serial = null;
        for (const k in map) {
          if (k.startsWith('1.3.6.1.2.1.47.1.1.1.1.11.')) {
            const s = (map[k] || '').trim();
            if (s && s.length >= 4 && !s.includes('\0')) {
              serial = s;
              break;
            }
          }
        }
        // 2.1 Ruckus ICX Chassis Serial Number fallback
        if (!serial && map['1.3.6.1.4.1.1991.1.1.1.1.2.0']) {
          const s = (map['1.3.6.1.4.1.1991.1.1.1.1.2.0'] || '').trim();
          if (s && s.length >= 4 && !s.includes('\0')) serial = s;
        }

        // 3. CPU (%)
        let cpu = null;
        // 3.1 Cisco Catalyst IOS / IOS-XE
        for (const k in map) {
          if (k.startsWith('1.3.6.1.4.1.9.9.109.1.1.1.1.5.')) {
            cpu = parseFloat(map[k]);
            break;
          }
        }
        // 3.2 Cisco SMB (Catalyst 1200 / 1300)
        if (cpu === null && map['1.3.6.1.4.1.9.6.1.101.1.8.0']) {
          cpu = parseFloat(map['1.3.6.1.4.1.9.6.1.101.1.8.0']);
        }
        if (cpu === null && map['1.3.6.1.4.1.9.6.1.101.1.7.0']) {
          cpu = parseFloat(map['1.3.6.1.4.1.9.6.1.101.1.7.0']);
        }
        // 3.3 Cisco legacy avgBusy5
        if (cpu === null && map['1.3.6.1.4.1.9.2.1.57.0']) {
          cpu = parseFloat(map['1.3.6.1.4.1.9.2.1.57.0']);
        }
        // 3.4 HP / Aruba 2530
        if (cpu === null && map['1.3.6.1.4.1.11.2.14.11.5.1.9.6.1.0']) {
          cpu = parseFloat(map['1.3.6.1.4.1.11.2.14.11.5.1.9.6.1.0']);
        }
        // 3.5 Synology CPU
        if (cpu === null && map['1.3.6.1.4.1.6574.1.1.0']) {
          cpu = parseFloat(map['1.3.6.1.4.1.6574.1.1.0']);
        }
        // 3.6 Ruckus ICX / Brocade FastIron CPU (1-min avg -> 5-sec avg -> legacy -> table)
        if (cpu === null && map['1.3.6.1.4.1.1991.1.1.2.1.52.0'] !== undefined) {
          const v = parseFloat(map['1.3.6.1.4.1.1991.1.1.2.1.52.0']);
          if (!isNaN(v) && v >= 0 && v <= 100) cpu = v;
        }
        if (cpu === null && map['1.3.6.1.4.1.1991.1.1.2.1.51.0'] !== undefined) {
          const v = parseFloat(map['1.3.6.1.4.1.1991.1.1.2.1.51.0']);
          if (!isNaN(v) && v >= 0 && v <= 100) cpu = v;
        }
        if (cpu === null && map['1.3.6.1.4.1.1991.1.1.2.1.35.0'] !== undefined) {
          const v = parseFloat(map['1.3.6.1.4.1.1991.1.1.2.1.35.0']);
          if (!isNaN(v) && v >= 0 && v <= 100) cpu = v;
        }
        if (cpu === null) {
          for (const k in map) {
            if (k.startsWith('1.3.6.1.4.1.1991.1.1.2.11.1.1.4.')) {
              const v = parseFloat(map[k]);
              if (!isNaN(v) && v >= 0 && v <= 100) { cpu = v; break; }
            }
          }
        }
        if (cpu === null) {
          for (const k in map) {
            if (k.startsWith('1.3.6.1.4.1.1991.1.1.2.11.1.1.6.')) {
              const v = parseFloat(map[k]);
              if (!isNaN(v) && v >= 0 && v <= 10000) { cpu = Math.round((v / 100) * 10) / 10; break; }
            }
          }
        }
        // 3.7 Host Resources
        if (cpu === null) {
          for (const k in map) {
            if (k.startsWith('1.3.6.1.2.1.25.3.3.1.2.')) {
              cpu = parseFloat(map[k]);
              break;
            }
          }
        }

        // 4. Memory (%)
        let memory = null;
        // 4.1 Cisco Memory Pool
        let ciscoUsed = null, ciscoFree = null;
        for (const k in map) {
          if (k.startsWith('1.3.6.1.4.1.9.9.48.1.1.1.5.')) ciscoUsed = parseFloat(map[k]);
          if (k.startsWith('1.3.6.1.4.1.9.9.48.1.1.1.6.')) ciscoFree = parseFloat(map[k]);
        }
        if (ciscoUsed !== null && ciscoFree !== null && (ciscoUsed + ciscoFree) > 0) {
          memory = (ciscoUsed / (ciscoUsed + ciscoFree)) * 100;
        }

        // 4.2 HP / Aruba Memory
        let hpTotal = null, hpAlloc = null;
        for (const k in map) {
          if (k.startsWith('1.3.6.1.4.1.11.2.14.11.5.1.1.2.1.1.1.5.')) hpTotal = parseFloat(map[k]);
          if (k.startsWith('1.3.6.1.4.1.11.2.14.11.5.1.1.2.1.1.1.7.')) hpAlloc = parseFloat(map[k]);
        }
        if (hpTotal !== null && hpAlloc !== null && hpTotal > 0) {
          memory = (hpAlloc / hpTotal) * 100;
        }

        // 4.3 Synology Memory
        if (memory === null && map['1.3.6.1.4.1.6574.1.3.0']) {
          memory = parseFloat(map['1.3.6.1.4.1.6574.1.3.0']);
        }

        // 4.4 Ruckus ICX Memory (%)
        if (memory === null && map['1.3.6.1.4.1.1991.1.1.2.1.53.0']) {
          const rkMem = parseFloat(map['1.3.6.1.4.1.1991.1.1.2.1.53.0']);
          if (!isNaN(rkMem) && rkMem >= 0 && rkMem <= 100) {
            memory = rkMem;
          }
        }

        // 5. Environmental: Temperature (°C)
        let temp = null;
        for (const k in map) {
          if (
            k.startsWith('1.3.6.1.4.1.9.9.13.1.3.1.3.') ||
            k.startsWith('1.3.6.1.4.1.9.9.91.1.1.1.1.4.') ||
            k.startsWith('1.3.6.1.4.1.9.6.1.101.53.15.1.10.')
          ) {
            const val = parseFloat(map[k]);
            if (!isNaN(val) && val >= 10 && val <= 120) {
              if (temp === null || val > temp) temp = val;
            }
          }
          // Ruckus ICX Temperature (reported in 0.5°C units -> divide by 2)
          if (
            k === '1.3.6.1.4.1.1991.1.1.1.1.18.0' ||
            k.startsWith('1.3.6.1.4.1.1991.1.1.2.13.1.1.4.')
          ) {
            const rawHalfC = parseFloat(map[k]);
            if (!isNaN(rawHalfC) && rawHalfC > 0) {
              const celsius = Math.round((rawHalfC / 2) * 10) / 10;
              if (celsius >= 10 && celsius <= 120) {
                if (temp === null || celsius > temp) temp = celsius;
              }
            }
          }
        }

        // 6. Environmental: Power Supply (PSU)
        let psuStatus = 'normal';
        let psuLabel = 'Normal';
        const psuStates = [];
        for (const k in map) {
          if (k.startsWith('1.3.6.1.4.1.9.9.13.1.5.1.3.')) {
            psuStates.push({ vendor: 'cisco', state: parseInt(map[k], 10) });
          } else if (k.startsWith('1.3.6.1.4.1.1991.1.1.1.2.1.1.3.')) {
            // Ruckus snChasPwrSupplyOperStatus: 1=other, 2=normal, 3=failure
            psuStates.push({ vendor: 'ruckus', state: parseInt(map[k], 10) });
          }
        }
        if (psuStates.length > 0) {
          const hasFault = psuStates.some(s => (s.vendor === 'ruckus' ? s.state === 3 : (s.state === 3 || s.state === 4)));
          const hasWarning = psuStates.some(s => (s.vendor === 'cisco' && s.state === 2));
          if (hasFault) {
            psuStatus = 'critical';
            psuLabel = 'PSU Fault';
          } else if (hasWarning) {
            psuStatus = 'warning';
            psuLabel = 'PSU Warning';
          } else if (psuStates.length >= 2) {
            psuStatus = 'normal';
            psuLabel = 'Dual PSU: OK';
          } else {
            psuStatus = 'normal';
            psuLabel = 'Single PSU: OK';
          }
        }

        // 7. Environmental: Cooling Fan
        let fanStatus = 'normal';
        let fanLabel = 'Normal';
        const fanStates = [];
        for (const k in map) {
          if (k.startsWith('1.3.6.1.4.1.9.9.13.1.4.1.3.')) {
            fanStates.push({ vendor: 'cisco', state: parseInt(map[k], 10) });
          } else if (k.startsWith('1.3.6.1.4.1.1991.1.1.1.3.1.1.3.')) {
            // Ruckus snChasFanOperStatus: 1=other, 2=normal, 3=failure
            fanStates.push({ vendor: 'ruckus', state: parseInt(map[k], 10) });
          }
        }
        if (fanStates.length > 0) {
          const hasFault = fanStates.some(s => (s.vendor === 'ruckus' ? s.state === 3 : (s.state === 3 || s.state === 4)));
          const hasWarning = fanStates.some(s => (s.vendor === 'cisco' && s.state === 2));
          if (hasFault) {
            fanStatus = 'critical';
            fanLabel = 'Fan Failure';
          } else if (hasWarning) {
            fanStatus = 'warning';
            fanLabel = 'Fan Warning';
          } else {
            fanStatus = 'normal';
            fanLabel = 'All Fans OK';
          }
        }

        // 8. PoE Power Utilization: PoE Allocated Power & PoE Actual Consumption (Watts)
        let poe = null;
        let poeBudget = null, poeConsumed = null, cpeMainUsed = null, smbMainConsumed = null, smbMainAllocated = null;
        let ruckusPoeTotalMw = null, ruckusPoeFreeMw = null;
        for (const k in map) {
          if (k.startsWith('1.3.6.1.2.1.105.1.3.1.1.2.')) poeBudget = parseFloat(map[k]);
          if (k.startsWith('1.3.6.1.2.1.105.1.3.1.1.4.')) poeConsumed = parseFloat(map[k]);
          if (k.startsWith('1.3.6.1.4.1.9.9.402.1.3.1.4.')) cpeMainUsed = parseFloat(map[k]);
          if (k.startsWith('1.3.6.1.4.1.9.6.1.101.108.1.3.1.3.')) smbMainConsumed = parseFloat(map[k]);
          if (k.startsWith('1.3.6.1.4.1.9.6.1.101.108.1.3.1.4.')) smbMainAllocated = parseFloat(map[k]);
          if (k === '1.3.6.1.4.1.1991.1.1.2.14.4.1.0') ruckusPoeTotalMw = parseFloat(map[k]);
          if (k === '1.3.6.1.4.1.1991.1.1.2.14.4.2.0') ruckusPoeFreeMw = parseFloat(map[k]);
        }

        // Ruckus ICX Global PoE Budget fallback (mW -> W) when standard pethMainPsePower is unavailable
        if ((poeBudget === null || isNaN(poeBudget) || poeBudget <= 0) && ruckusPoeTotalMw !== null && !isNaN(ruckusPoeTotalMw) && ruckusPoeTotalMw > 0) {
          poeBudget = Math.round((ruckusPoeTotalMw / 1000) * 10) / 10;
          if ((poeConsumed === null || isNaN(poeConsumed)) && ruckusPoeFreeMw !== null && !isNaN(ruckusPoeFreeMw) && ruckusPoeFreeMw >= 0) {
            poeConsumed = Math.max(0, Math.round(((ruckusPoeTotalMw - ruckusPoeFreeMw) / 1000) * 10) / 10);
          }
        }

        if (poeBudget !== null && !isNaN(poeBudget) && poeBudget > 0) {
          let allocatedWatts = null;
          let actualWatts = poeConsumed !== null && !isNaN(poeConsumed) ? poeConsumed : 0;
          let portActualWatts = null;
          let activePorts = 0;

          try {
            // Query per-port PoE tables concurrently (900ms cap) to distinguish Allocated Power vs Actual Consumption
            const [
              detectVbs,
              classVbs,
              ciscoAllocVbs,
              ciscoActualVbs,
              smbActualVbs,
              smbAllocVbs,
              ruckusActualVbs
            ] = await Promise.all([
              snmpSubtree(session, '1.3.6.1.2.1.105.1.1.1.6', 900),          // pethPsePortDetectionStatus (3 = deliveringPower)
              snmpSubtree(session, '1.3.6.1.2.1.105.1.1.1.10', 900),         // pethPsePortPowerClassifications (1..5)
              snmpSubtree(session, '1.3.6.1.4.1.9.9.402.1.2.1.8', 900),      // cpeExtPsePortPwrAllocated (mW)
              snmpSubtree(session, '1.3.6.1.4.1.9.9.402.1.2.1.9', 900),      // cpeExtPsePortPwrConsumption (mW)
              snmpSubtree(session, '1.3.6.1.4.1.9.6.1.101.108.1.1.1.4', 900), // rlPethPsePortOutputPower (mW)
              snmpSubtree(session, '1.3.6.1.4.1.9.6.1.101.108.1.1.1.12', 900), // rlPethPsePortMaxPowerAllocAllowed (mW)
              snmpSubtree(session, '1.3.6.1.4.1.1991.1.1.2.14.2.2.1.5', 900)  // ruckus snAgentPoePortConsumed (mW)
            ]);

            const deliveringIndices = new Set();
            detectVbs.forEach(vb => {
              const status = parseInt(vb.value.toString(), 10);
              if (status === 3) {
                const idx = vb.oid.replace('1.3.6.1.2.1.105.1.1.1.6.', '');
                deliveringIndices.add(idx);
              }
            });
            activePorts = deliveringIndices.size;

            // 8.1 Per-port Actual Consumption (mW -> W)
            if (ciscoActualVbs.length > 0) {
              let sumMw = 0;
              ciscoActualVbs.forEach(vb => {
                const v = parseFloat(vb.value.toString());
                if (!isNaN(v) && v > 0) sumMw += v;
              });
              if (sumMw > 0) portActualWatts = Math.round((sumMw / 1000) * 10) / 10;
            } else if (smbActualVbs.length > 0) {
              let sumMw = 0;
              smbActualVbs.forEach(vb => {
                const v = parseFloat(vb.value.toString());
                if (!isNaN(v) && v > 0) sumMw += v;
              });
              if (sumMw > 0) portActualWatts = Math.round((sumMw / 1000) * 10) / 10;
            } else if (ruckusActualVbs.length > 0) {
              let sumMw = 0;
              let rkActive = 0;
              ruckusActualVbs.forEach(vb => {
                const v = parseFloat(vb.value.toString());
                if (!isNaN(v) && v > 0) {
                  sumMw += v;
                  rkActive += 1;
                }
              });
              if (sumMw > 0) portActualWatts = Math.round((sumMw / 1000) * 10) / 10;
              if (activePorts === 0 && rkActive > 0) activePorts = rkActive;
            }

            // 8.2 Allocated Power from Cisco / SMB / IEEE 802.3 Port Classifications
            if (ciscoAllocVbs.length > 0) {
              let sumAllocMw = 0;
              ciscoAllocVbs.forEach(vb => {
                const v = parseFloat(vb.value.toString());
                if (!isNaN(v) && v > 0) sumAllocMw += v;
              });
              if (sumAllocMw > 0) allocatedWatts = Math.round((sumAllocMw / 1000) * 10) / 10;
            }
            if (allocatedWatts === null && cpeMainUsed !== null && !isNaN(cpeMainUsed) && cpeMainUsed > 0) {
              allocatedWatts = cpeMainUsed > poeBudget * 2 ? Math.round((cpeMainUsed / 1000) * 10) / 10 : cpeMainUsed;
            }
            if (allocatedWatts === null && smbAllocVbs.length > 0 && deliveringIndices.size > 0) {
              let sumAllocMw = 0;
              smbAllocVbs.forEach(vb => {
                const idx = vb.oid.replace('1.3.6.1.4.1.9.6.1.101.108.1.1.1.12.', '');
                if (deliveringIndices.has(idx)) {
                  const v = parseFloat(vb.value.toString());
                  if (!isNaN(v) && v > 0) sumAllocMw += v;
                }
              });
              if (sumAllocMw > 0) allocatedWatts = Math.round((sumAllocMw / 1000) * 10) / 10;
            }
            if (allocatedWatts === null && smbMainAllocated !== null && !isNaN(smbMainAllocated) && smbMainAllocated > 0) {
              allocatedWatts = smbMainAllocated > poeBudget * 2 ? Math.round((smbMainAllocated / 1000) * 10) / 10 : smbMainAllocated;
            }
            if (allocatedWatts === null && classVbs.length > 0 && deliveringIndices.size > 0) {
              // IEEE 802.3af/at class power allocation table:
              // 1=Class0(15.4W), 2=Class1(4.0W), 3=Class2(7.0W), 4=Class3(15.4W), 5=Class4(30.0W)
              const classWattsMap = { 1: 15.4, 2: 4.0, 3: 7.0, 4: 15.4, 5: 30.0 };
              let sumClassWatts = 0;
              classVbs.forEach(vb => {
                const idx = vb.oid.replace('1.3.6.1.2.1.105.1.1.1.10.', '');
                if (deliveringIndices.has(idx)) {
                  const cls = parseInt(vb.value.toString(), 10);
                  sumClassWatts += classWattsMap[cls] || 15.4;
                }
              });
              if (sumClassWatts > 0) allocatedWatts = Math.round(sumClassWatts * 10) / 10;
            }

            // 8.3 Resolve Actual Consumption:
            // Prefer pethMainPseConsumptionPower (1.3.6.1.2.1.105.1.3.1.1.4) when it reports real consumption
            // (i.e. > 0 and distinct from allocatedWatts); otherwise use per-port actual sensors (portActualWatts / smbMainConsumed)
            if (
              (actualWatts <= 0 || (allocatedWatts !== null && Math.abs(actualWatts - allocatedWatts) < 1)) &&
              portActualWatts !== null &&
              portActualWatts > 0
            ) {
              actualWatts = portActualWatts;
            } else if (actualWatts <= 0 && smbMainConsumed !== null && !isNaN(smbMainConsumed) && smbMainConsumed > 0) {
              actualWatts = smbMainConsumed > poeBudget * 2 ? Math.round((smbMainConsumed / 1000) * 10) / 10 : smbMainConsumed;
            }
          } catch {}

          if (allocatedWatts === null) {
            if (poeConsumed !== null && !isNaN(poeConsumed) && poeConsumed > actualWatts) {
              allocatedWatts = poeConsumed;
            } else {
              allocatedWatts = actualWatts;
            }
          }

          poe = {
            budgetWatts: poeBudget,
            allocatedWatts,
            actualWatts,
            portActualWatts: portActualWatts ?? actualWatts,
            usedWatts: actualWatts,
            allocatedPercent: Math.min(100, Math.round((allocatedWatts / poeBudget) * 100)),
            actualPercent: Math.min(100, Math.round((actualWatts / poeBudget) * 100)),
            percent: Math.min(100, Math.round((actualWatts / poeBudget) * 100)),
            activePorts
          };
        }

        try { session.close(); } catch {}

        // 9. Overall Health Assessment
        let health = 'normal';
        if ((temp !== null && temp > 70) || psuStatus === 'critical' || fanStatus === 'critical') {
          health = 'critical';
        } else if (
          (cpu !== null && cpu > 75) ||
          (memory !== null && memory > 80) ||
          (temp !== null && temp > 60) ||
          rebootRecent ||
          psuStatus === 'warning' ||
          fanStatus === 'warning'
        ) {
          health = 'warning';
        }

        resolve({
          ip,
          cpu: cpu !== null && !isNaN(cpu) ? Math.min(Math.max(cpu, 0), 100) : null,
          memory: memory !== null && !isNaN(memory) ? Math.min(Math.max(memory, 0), 100) : null,
          uptime: uptime !== null && !isNaN(uptime) ? uptime : null,
          serial,
          temp,
          psu: { status: psuStatus, label: psuLabel },
          fans: { status: fanStatus, label: fanLabel },
          poe,
          rebootRecent,
          health,
          lastUpdated: Date.now()
        });
      });
    });
  });
}

let isPerfPolling = false;

async function pollPerf() {
  if (isPerfPolling) return;
  isPerfPolling = true;

  try {
    const db = readDb();
    const defaultCommunity = db.settings?.defaultCommunity || 'public';
    const devices = (db.devices || []).filter(d => !db.deletedIps?.includes(d.ip));

    const now = Date.now();

    // Separate online devices from offline devices
    // User requirement: Strictly rely on ping! Only query devices that are alive via ICMP.
    const onlineDevices = [];
    for (const d of devices) {
      const isAlive = latestIcmpStatus[d.ip];
      if (isAlive === false) {
        devicePerfCache[d.ip] = {
          ip: d.ip,
          cpu: 0,
          memory: 0,
          uptime: null,
          serial: null,
          temp: null,
          psu: { status: 'offline', label: 'Offline' },
          fans: { status: 'offline', label: 'Offline' },
          poe: null,
          rebootRecent: false,
          health: 'offline',
          lastUpdated: now
        };

        if (!devicePerfHistory[d.ip]) devicePerfHistory[d.ip] = [];
        devicePerfHistory[d.ip].push({ t: now, cpu: 0, mem: 0 });
        if (devicePerfHistory[d.ip].length > 20160) devicePerfHistory[d.ip].shift(); // Retain up to 7 days (20160 x 30s samples)
      } else {
        onlineDevices.push(d);
      }
    }

    // Query online devices in concurrency-limited batches (Section 24)
    const snmpConcurrency = parseInt(process.env.SNMP_CONCURRENCY_LIMIT, 10) || 5;
    const results = [];
    for (let i = 0; i < onlineDevices.length; i += snmpConcurrency) {
      const chunk = onlineDevices.slice(i, i + snmpConcurrency);
      const chunkResults = await Promise.allSettled(
        chunk.map(d => queryDevicePerformance(d.ip, d.community || defaultCommunity))
      );
      results.push(...chunkResults);
    }

    results.forEach((r, idx) => {
      if (r.status === 'fulfilled' && r.value) {
        const devIp = onlineDevices[idx].ip;
        devicePerfCache[devIp] = r.value;

        const memVal = r.value.memory !== null && !isNaN(r.value.memory) ? Math.round(r.value.memory * 10) / 10 : null;
        const cpuVal = r.value.cpu !== null && !isNaN(r.value.cpu) ? Math.round(r.value.cpu * 10) / 10 : null;

        if (!devicePerfHistory[devIp]) {
          devicePerfHistory[devIp] = [];
        }

        // If history is newly initialized, seed baseline samples for smooth initial chart rendering
        if (devicePerfHistory[devIp].length === 0 && (memVal !== null || cpuVal !== null)) {
          for (let i = 5; i >= 1; i--) {
            devicePerfHistory[devIp].push({
              t: now - (i * 30000),
              cpu: cpuVal,
              mem: memVal
            });
          }
        }

        devicePerfHistory[devIp].push({
          t: now,
          cpu: cpuVal,
          mem: memVal
        });

        if (devicePerfHistory[devIp].length > 20160) { // Retain up to 7 days (20160 x 30s samples)
          devicePerfHistory[devIp].shift();
        }
      }
    });

    // Persist to disk immediately so historical data is never lost across restarts
    savePerfHistory();
  } catch (e) {
    console.warn('[Server] Perf poller error:', e.message);
  } finally {
    isPerfPolling = false;
  }
}

// =============================================================================
// PROMETHEUS TARGET GENERATION ENGINE (Single Source of Truth)
// =============================================================================

function resolveTargetPaths() {
  const customBase = process.env.PROMETHEUS_TARGETS_DIR;
  let baseDir = customBase || '/etc/prometheus/targets';

  // Fallback for dev environments (e.g. Windows) where /etc/prometheus is unavailable
  if (!customBase && process.platform === 'win32' && !fs.existsSync('/etc/prometheus')) {
    baseDir = path.resolve(DATA_DIR, 'targets');
  }

  return {
    baseDir,
    blackboxDir: path.join(baseDir, 'blackbox'),
    blackboxFile: path.join(baseDir, 'blackbox', 'netmonitor.yml'),
    snmpDir: path.join(baseDir, 'snmp'),
    snmpFile: path.join(baseDir, 'snmp', 'netmonitor.yml'),
    legacyTargetDirs: ['/etc/prometheus/target', '/etc/prometheus/targets'],
  };
}

function canWriteTargetDirectory(targetDir = null) {
  const dir = targetDir || resolveTargetPaths().baseDir;
  try {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const testFile = path.join(dir, `.write_test_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
    fs.writeFileSync(testFile, 'test', 'utf8');
    fs.unlinkSync(testFile);
    return { writable: true, path: dir };
  } catch (err) {
    return { writable: false, path: dir, error: err.message };
  }
}

function getActiveDevices(db) {
  const deletedSet = new Set((db.deletedIps || []).map(ip => String(ip).trim()));
  return (db.devices || []).filter(d => {
    if (!d || !d.ip || typeof d.ip !== 'string') return false;
    const ip = d.ip.trim();
    if (!ip) return false;
    if (deletedSet.has(ip)) return false;
    if (d.enabled === false || d.disabled === true || d.status === 'disabled') return false;
    return true;
  });
}

function generateTargetsYaml(activeDevices, defaultSettings = {}, sites = []) {
  // Requirement 8: If no devices exist, return valid empty list []
  if (!activeDevices || activeDevices.length === 0) {
    const emptyYaml = "# Auto-generated by NetMonitor Backend Server (empty target list)\n[]\n";
    return {
      blackboxYaml: emptyYaml,
      snmpYaml: emptyYaml,
      targetCount: 0,
    };
  }

  const siteMap = new Map();
  if (Array.isArray(sites)) {
    sites.forEach(s => {
      if (s && s.id) siteMap.set(String(s.id), s);
    });
  }

  // Helper to sanitize YAML single-quoted scalar values against newline/control-char injection (BUG-007)
  const sanitizeYamlScalar = (val) =>
    String(val ?? '')
      .replace(/[\r\n\t\x00-\x1f\x7f]/g, ' ')
      .replace(/['"\\]/g, '')
      .replace(/\s+/g, ' ')
      .trim();

  // 1. Blackbox ICMP YAML (Requirement 6: only targets for ICMP)
  let blackboxYaml = `# Auto-generated by NetMonitor Backend Server\n# Job: blackbox-icmp\n- targets:\n`;
  activeDevices.forEach(d => {
    const safeIp = sanitizeYamlScalar(d.ip);
    if (safeIp) blackboxYaml += `    - '${safeIp}'\n`;
  });
  blackboxYaml += `  labels:\n    job: 'blackbox-icmp'\n    module: 'icmp'\n`;

  // 2. SNMP YAML (Single generic job, module & auth labels)
  let snmpYaml = `# Auto-generated by NetMonitor Backend Server\n# Job: snmp\n`;
  const defaultMod = defaultSettings.defaultModule || 'if_mib';
  const defaultComm = (defaultSettings.defaultCommunity || 'public').trim();

  activeDevices.forEach(d => {
    const ip = sanitizeYamlScalar(d.ip);
    // Use central SNMP mapping engine (eliminates phantom modules & maps community to auth profiles)
    const resolvedMod = resolveDeviceModule(d, defaultMod);
    const SUPPORTED_SNMP_MODULES = [
      'if_mib',
      'cisco_switch',
      'cisco_sb',
      'aruba_switch',
      'huawei_switch',
      'mikrotik_router',
      'host_resources',
      'synology',
      'apcups'
    ];
    const mod = sanitizeYamlScalar(SUPPORTED_SNMP_MODULES.includes(resolvedMod) ? resolvedMod : 'if_mib');
    const comm = (d.community && d.community !== '***' ? d.community : defaultComm).trim();
    const auth = sanitizeYamlScalar(resolveAuthProfile(comm));
    const safeName = sanitizeYamlScalar(d.name || ip);
    const safeType = sanitizeYamlScalar(d.type || 'switch');
    const safeVendor = sanitizeYamlScalar(d.vendor || '');
    const safeLocation = sanitizeYamlScalar(d.location || '');
    const matchedSite = d.siteId ? siteMap.get(String(d.siteId)) : null;
    const safeSiteId = matchedSite ? sanitizeYamlScalar(matchedSite.id) : '';
    const safeSiteName = matchedSite ? sanitizeYamlScalar(matchedSite.code || matchedSite.name || '') : '';

    snmpYaml += `- targets:\n    - '${ip}'\n`;
    snmpYaml += `  labels:\n`;
    snmpYaml += `    job: 'snmp'\n`;
    snmpYaml += `    target: '${ip}'\n`;
    snmpYaml += `    module: '${mod}'\n`;
    snmpYaml += `    auth: '${auth}'\n`;
    if (safeName) snmpYaml += `    name: '${safeName}'\n`;
    if (safeType) snmpYaml += `    type: '${safeType}'\n`;
    if (safeVendor) snmpYaml += `    vendor: '${safeVendor}'\n`;
    if (safeLocation) snmpYaml += `    location: '${safeLocation}'\n`;
    if (safeSiteId) snmpYaml += `    site_id: '${safeSiteId}'\n`;
    if (safeSiteName) snmpYaml += `    site: '${safeSiteName}'\n`;
    snmpYaml += `\n`;
  });

  return {
    blackboxYaml,
    snmpYaml,
    targetCount: activeDevices.length,
  };
}

function syncSnmpAuthProfiles(activeDevices = [], defaultSettings = {}) {
  const snmpYmlCandidates = [
    process.env.SNMP_EXPORTER_CONFIG_PATH,
    '/etc/prometheus/snmp.yml',
    '/etc/snmp_exporter/snmp.yml',
    '/etc/prometheus/snmp_exporter.yml'
  ].filter(Boolean);
  const existingPaths = snmpYmlCandidates.filter(p => fs.existsSync(p));
  if (existingPaths.length === 0) {
    if (fs.existsSync('/etc/prometheus')) {
      existingPaths.push('/etc/prometheus/snmp.yml');
    } else {
      return;
    }
  }

  // Collect all unique communities dynamically from env, default settings, and devices
  const communities = new Set();
  communities.add('public');
  const envComm = (process.env.DEFAULT_SNMP_COMMUNITY || '').trim();
  if (envComm && envComm !== '***') communities.add(envComm);
  const defComm = (defaultSettings.defaultCommunity || '').trim();
  if (defComm && defComm !== '***') communities.add(defComm);
  (activeDevices || []).forEach(d => {
    const c = (d.community || '').trim();
    if (c && c !== '***') communities.add(c);
  });

  let anyModified = false;

  for (const snmpYmlPath of existingPaths) {
    try {
      let content = fs.existsSync(snmpYmlPath) ? fs.readFileSync(snmpYmlPath, 'utf8') : 'auths:\n';
      let modified = false;

      // 1. Ensure auths block exists
      if (!content.includes('auths:')) {
        content = 'auths:\n' + content;
        modified = true;
      }
      if (!content.includes('public_v2:')) {
        content = content.replace(/auths:\r?\n/, match => `${match}  public_v2:\n    community: public\n    version: 2\n`);
        modified = true;
      }
      if (!content.includes('public_v1:')) {
        content = content.replace(/auths:\r?\n/, match => `${match}  public_v1:\n    community: public\n    version: 1\n`);
        modified = true;
      }

      // 2. Ensure each community has an auth profile (both auth_<name>_v2 and <name>_v2)
      for (const comm of communities) {
        const safe = comm.replace(/[^a-zA-Z0-9_-]/g, '_');
        const quotedComm = `'${comm.replace(/'/g, "''")}'`;
        const profiles = [`${safe}_v2`, `auth_${safe}_v2`];
        for (const profileName of profiles) {
          if (!content.includes(`${profileName}:`)) {
            const authSnippet = `  ${profileName}:\n    community: ${quotedComm}\n    version: 2\n`;
            content = content.replace(/auths:\r?\n/, match => `${match}${authSnippet}`);
            modified = true;
            console.log(`[Prometheus] Added SNMP auth profile '${profileName}' to ${snmpYmlPath}`);
          }
        }
      }

      // 3. Ensure optimized modules (cisco_switch, aruba_switch) exist
      if (!content.includes('cisco_switch:')) {
        const modSourceCandidates = [
          '/tmp/snmp_optimized_modules.yml',
          path.resolve(__dirname, '../config/snmp_exporter/snmp_optimized_modules.yml'),
          path.resolve(__dirname, '../config/snmp_optimized_modules.yml'),
        ];
        const foundSource = modSourceCandidates.find(p => fs.existsSync(p));
        if (foundSource) {
          const modContent = fs.readFileSync(foundSource, 'utf8');
          const lines = modContent.split('\n');
          const modOnlyLines = lines.filter(l => !l.startsWith('modules:')).join('\n');
          if (content.includes('modules:')) {
            content = content.trimEnd() + '\n\n' + modOnlyLines;
          } else {
            content = content.trimEnd() + '\n\nmodules:\n' + modOnlyLines;
          }
          modified = true;
          console.log(`[Prometheus] Appended cisco_switch and aruba_switch modules to ${snmpYmlPath}`);
        }
      }

      if (modified) {
        atomicWriteFile(snmpYmlPath, content);
        console.log(`[Prometheus] Successfully updated ${snmpYmlPath} with custom auth profiles`);
        anyModified = true;
      }
    } catch (err) {
      console.warn(`[Prometheus] Failed to update ${snmpYmlPath} auth profiles:`, err.message);
    }
  }

  // Also ensure mirror between /etc/prometheus/snmp.yml and /etc/snmp_exporter/snmp.yml
  try {
    if (fs.existsSync('/etc/prometheus/snmp.yml')) {
      const srcContent = fs.readFileSync('/etc/prometheus/snmp.yml', 'utf8');
      if (!fs.existsSync('/etc/snmp_exporter')) {
        try { fs.mkdirSync('/etc/snmp_exporter', { recursive: true }); } catch {}
      }
      atomicWriteFile('/etc/snmp_exporter/snmp.yml', srcContent);
    }
  } catch {}

  if (anyModified) {
    // Reload snmp_exporter via HTTP, SIGHUP, and service manager
    const snmpExporterUrl = (process.env.SNMP_EXPORTER_URL || 'http://localhost:9116').replace(/\/+$/, '');
    try {
      fetch(`${snmpExporterUrl}/-/reload`, { method: 'POST', signal: AbortSignal.timeout(3000) }).catch(() => {});
    } catch {}
    try {
      const { exec } = require('child_process');
      exec('pkill -HUP -f snmp_exporter 2>/dev/null || true');
      exec('systemctl restart snmp_exporter 2>/dev/null || systemctl restart prometheus-snmp-exporter 2>/dev/null || systemctl restart snmp-exporter 2>/dev/null || true');
    } catch {}
  }
}

function atomicWriteFile(filePath, content) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  }
  try {
    const tempPath = `${filePath}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
    fs.writeFileSync(tempPath, content, 'utf8');
    fs.renameSync(tempPath, filePath);
  } catch {
    // If temp file creation failed (e.g. dir not writable), write directly to file
    fs.writeFileSync(filePath, content, 'utf8');
  }
}

let lastTargetHash = null;
let isSyncingTargets = false;
let queuedSyncReason = null;
let syncDebounceTimer = null;
let pendingSyncReason = null;

async function performSyncTargets(reason = 'unknown') {
  try {
    const db = readDb();
    const activeDevices = getActiveDevices(db);
    syncSnmpAuthProfiles(activeDevices, db.settings || {});
    const { blackboxYaml, snmpYaml, targetCount } = generateTargetsYaml(activeDevices, db.settings || {}, db.sites || []);

    // Compute hash to detect if target contents changed
    const currentHash = crypto.createHash('sha256').update(`${blackboxYaml}###${snmpYaml}`).digest('hex');

    const paths = resolveTargetPaths();

    // Check if on-disk files already match
    let filesMatchDisk = false;
    try {
      if (fs.existsSync(paths.blackboxFile) && fs.existsSync(paths.snmpFile)) {
        const diskBlackbox = fs.readFileSync(paths.blackboxFile, 'utf8');
        const diskSnmp = fs.readFileSync(paths.snmpFile, 'utf8');
        if (diskBlackbox === blackboxYaml && diskSnmp === snmpYaml) {
          filesMatchDisk = true;
        }
      }
    } catch {}

    if (filesMatchDisk && currentHash === lastTargetHash) {
      // Content unchanged, skip writing and reload
      console.log(`[Prometheus] Targets unchanged (hash: ${currentHash.slice(0, 8)}) - skipping reload`);
      return;
    }

    console.log(`[Prometheus] Target changed (reason: ${reason}, active devices: ${targetCount})`);
    console.log(`[Prometheus] Writing config to ${paths.blackboxFile} and ${paths.snmpFile}`);

    // Atomic writes
    atomicWriteFile(paths.blackboxFile, blackboxYaml);
    atomicWriteFile(paths.snmpFile, snmpYaml);

    // Backward compatibility: Also write targets to legacy dirs (e.g. /etc/prometheus/target/)
    paths.legacyTargetDirs.forEach(dir => {
      try {
        if (fs.existsSync(dir)) {
          atomicWriteFile(path.join(dir, 'netmonitor_blackbox.yml'), blackboxYaml);
          atomicWriteFile(path.join(dir, 'netmonitor_snmp.yml'), snmpYaml);
          const oldFile = path.join(dir, 'netmonitor_devices.yml');
          if (fs.existsSync(oldFile)) {
            fs.writeFileSync(oldFile, '# Deprecated: targets moved to netmonitor_blackbox.yml and netmonitor_snmp.yml\n[]\n', 'utf8');
          }
        }
      } catch (err) {
        console.warn('[Prometheus] Legacy target write notice:', err.message);
      }
    });

    lastTargetHash = currentHash;

    // Reload Prometheus (only when target changed)
    const promUrl = (db.settings?.prometheusUrl || 'http://127.0.0.1:9090').replace(/\/+$/, '');
    try {
      const res = await fetch(promUrl + '/-/reload', { method: 'POST', signal: AbortSignal.timeout(5000) });
      if (res.ok) {
        console.log(`[Prometheus] Reload successful (HTTP ${res.status})`);
      } else {
        console.warn(`[Prometheus] Reload failed: HTTP ${res.status} ${res.statusText}`);
      }
    } catch (reloadErr) {
      console.warn(`[Prometheus] Reload failed: ${reloadErr.message}`);
    }
  } catch (err) {
    // If config generation or write failed: do NOT reload Prometheus
    console.error('[Prometheus] Target generation/write failed - skipping reload:', err.message);
  }
}

/**
 * Concurrency-safe Module-level function to synchronize Prometheus targets.
 */
async function syncPrometheusTargets(options = {}) {
  const reason = options.reason || 'manual';

  if (isSyncingTargets) {
    queuedSyncReason = reason;
    console.log(`[Prometheus] Sync already in progress, queued next sync (reason: ${reason})`);
    return;
  }

  isSyncingTargets = true;
  try {
    let currentReason = reason;
    do {
      queuedSyncReason = null;
      await performSyncTargets(currentReason);
      if (queuedSyncReason) {
        currentReason = queuedSyncReason;
      }
    } while (queuedSyncReason);
  } catch (err) {
    console.error('[Prometheus] Target sync error:', err.message);
  } finally {
    isSyncingTargets = false;
  }
}

/**
 * Debounced trigger for Prometheus target synchronization.
 * Coalesces rapid sequential CRUD operations (e.g. within 1.5s) into a single generation & reload.
 */
function schedulePrometheusSync(reason = 'device_update', delayMs = 1500) {
  pendingSyncReason = reason;
  if (syncDebounceTimer) {
    clearTimeout(syncDebounceTimer);
  }
  syncDebounceTimer = setTimeout(() => {
    syncDebounceTimer = null;
    const currentReason = pendingSyncReason || reason;
    pendingSyncReason = null;
    syncPrometheusTargets({ reason: currentReason });
  }, delayMs);
}

// =============================================================================
// DIRECT SNMP NEIGHBOR DISCOVERY ENGINE (LLDP & CDP CRAWLER)
// =============================================================================

function snmpSubtree(session, rootOid, timeoutMs = 2500) {
  return new Promise((resolve) => {
    const list = [];
    let isDone = false;
    const timer = setTimeout(() => {
      if (!isDone) {
        isDone = true;
        resolve(list);
      }
    }, timeoutMs);

    try {
      session.subtree(rootOid, 20, (vbs) => {
        if (isDone) return;
        if (Array.isArray(vbs)) {
          for (const vb of vbs) {
            if (!snmp.isVarbindError(vb)) list.push(vb);
          }
        }
      }, (err) => {
        if (!isDone) {
          isDone = true;
          clearTimeout(timer);
          resolve(list);
        }
      });
    } catch {
      if (!isDone) {
        isDone = true;
        clearTimeout(timer);
        resolve(list);
      }
    }
  });
}

function snmpGet(session, oids, timeoutMs = 2000) {
  return new Promise((resolve) => {
    let isDone = false;
    const timer = setTimeout(() => {
      if (!isDone) {
        isDone = true;
        resolve({});
      }
    }, timeoutMs);

    try {
      session.get(oids, (err, vbs) => {
        if (isDone) return;
        isDone = true;
        clearTimeout(timer);
        if (err || !vbs) return resolve({});
        const map = {};
        vbs.forEach(vb => {
          if (!snmp.isVarbindError(vb)) map[vb.oid] = vb.value.toString();
        });
        resolve(map);
      });
    } catch {
      if (!isDone) {
        isDone = true;
        clearTimeout(timer);
        resolve({});
      }
    }
  });
}

async function crawlSwitchNeighbors(ip, community = 'public') {
  return new Promise(async (resolve) => {
    let session = null;
    let isFinished = false;

    // Hard per-device timeout (3500ms max) to prevent hanging
    const hardTimer = setTimeout(() => {
      if (!isFinished) {
        isFinished = true;
        try { if (session) session.close(); } catch {}
        resolve({ ip, sysName: '', ifNames: {}, neighbors: [] });
      }
    }, 3500);

    const finish = (result) => {
      if (!isFinished) {
        isFinished = true;
        clearTimeout(hardTimer);
        try { if (session) session.close(); } catch {}
        resolve(result);
      }
    };

    try {
      session = snmp.createSession(ip, community, {
        timeout: 1000,
        retries: 1,
        version: snmp.Version2c,
      });

      // Trap unhandled error events on session socket to prevent process crashes
      session.on('error', () => {});
    } catch {
      return finish({ ip, sysName: '', ifNames: {}, neighbors: [] });
    }

    try {
      const neighbors = [];
      const ifNames = {};

      // 1. Get sysName
      const scalarMap = await snmpGet(session, ['1.3.6.1.2.1.1.5.0'], 1500);
      const sysName = scalarMap['1.3.6.1.2.1.1.5.0'] || '';

      // 2. Subtree walk ifName (1.3.6.1.2.1.31.1.1.1.1)
      const ifVbs = await snmpSubtree(session, '1.3.6.1.2.1.31.1.1.1.1', 2000);
      ifVbs.forEach(vb => {
        const idx = vb.oid.replace('1.3.6.1.2.1.31.1.1.1.1.', '');
        ifNames[idx] = vb.value.toString();
      });

      // Fallback to ifDescr (1.3.6.1.2.1.2.2.1.2) if ifName yielded nothing
      if (Object.keys(ifNames).length === 0) {
        const descVbs = await snmpSubtree(session, '1.3.6.1.2.1.2.2.1.2', 2000);
        descVbs.forEach(vb => {
          const idx = vb.oid.replace('1.3.6.1.2.1.2.2.1.2.', '');
          ifNames[idx] = vb.value.toString();
        });
      }

      // 3. Subtree walk LLDP remote system names (1.0.8802.1.1.2.1.4.1.1.9)
      const lldpNameVbs = await snmpSubtree(session, '1.0.8802.1.1.2.1.4.1.1.9', 2000);
      const lldpPortVbs = await snmpSubtree(session, '1.0.8802.1.1.2.1.4.1.1.7', 2000);
      const lldpDescVbs = await snmpSubtree(session, '1.0.8802.1.1.2.1.4.1.1.8', 2000);

      const lldpPorts = {};
      lldpPortVbs.forEach(vb => {
        const sub = vb.oid.replace('1.0.8802.1.1.2.1.4.1.1.7.', '');
        lldpPorts[sub] = vb.value ? vb.value.toString().trim() : '';
      });
      lldpDescVbs.forEach(vb => {
        const sub = vb.oid.replace('1.0.8802.1.1.2.1.4.1.1.8.', '');
        if (!lldpPorts[sub]) {
          lldpPorts[sub] = vb.value ? vb.value.toString().trim() : '';
        }
      });

      lldpNameVbs.forEach(vb => {
        const sub = vb.oid.replace('1.0.8802.1.1.2.1.4.1.1.9.', '');
        const parts = sub.split('.');
        const localPortNum = parts.length >= 2 ? parts[parts.length - 2] : parts[0];
        const remName = vb.value ? vb.value.toString().trim() : '';
        const remotePort = lldpPorts[sub] || '';
        if (remName) {
          neighbors.push({
            protocol: 'LLDP',
            localPort: ifNames[localPortNum] || `Port ${localPortNum}`,
            remotePort,
            remName,
          });
        }
      });

      // 4. Subtree walk CDP remote device IDs (1.3.6.1.4.1.9.9.23.1.2.1.1.6)
      const cdpDevVbs = await snmpSubtree(session, '1.3.6.1.4.1.9.9.23.1.2.1.1.6', 2000);
      const cdpPortVbs = await snmpSubtree(session, '1.3.6.1.4.1.9.9.23.1.2.1.1.7', 2000);
      const cdpAddrVbs = await snmpSubtree(session, '1.3.6.1.4.1.9.9.23.1.2.1.1.4', 2000);

      const cdpPorts = {};
      const cdpAddrs = {};

      cdpPortVbs.forEach(vb => {
        const sub = vb.oid.replace('1.3.6.1.4.1.9.9.23.1.2.1.1.7.', '');
        cdpPorts[sub] = vb.value ? vb.value.toString().trim() : '';
      });

      cdpAddrVbs.forEach(vb => {
        const sub = vb.oid.replace('1.3.6.1.4.1.9.9.23.1.2.1.1.4.', '');
        if (Buffer.isBuffer(vb.value) && vb.value.length === 4) {
          cdpAddrs[sub] = `${vb.value[0]}.${vb.value[1]}.${vb.value[2]}.${vb.value[3]}`;
        } else if (typeof vb.value === 'string' && /^\d+\.\d+\.\d+\.\d+$/.test(vb.value)) {
          cdpAddrs[sub] = vb.value.trim();
        }
      });

      cdpDevVbs.forEach(vb => {
        const sub = vb.oid.replace('1.3.6.1.4.1.9.9.23.1.2.1.1.6.', '');
        const parts = sub.split('.');
        const ifIdx = parts.length >= 2 ? parts[parts.length - 2] : parts[0];
        const remName = vb.value ? vb.value.toString().trim() : '';
        const remotePort = cdpPorts[sub] || '';
        const remIp = cdpAddrs[sub] || '';
        if (remName) {
          neighbors.push({
            protocol: 'CDP',
            localPort: ifNames[ifIdx] || `Port ${ifIdx}`,
            remotePort,
            remName,
            remIp,
          });
        }
      });

      finish({ ip, sysName, ifNames, neighbors });
    } catch {
      finish({ ip, sysName: '', ifNames: {}, neighbors: [] });
    }
  });
}

async function crawlTopologyLinks(devices = [], defaultCommunity = 'public', options = {}) {
  const startedAt = Date.now();
  const concurrency = Math.max(1, options.concurrency || parseInt(process.env.TOPOLOGY_DISCOVERY_CONCURRENCY, 10) || 5);

  if (!Array.isArray(devices) || devices.length === 0) {
    const emptyResult = [];
    emptyResult.edges = [];
    emptyResult.summary = { total: 0, success: 0, failed: 0 };
    emptyResult.errors = [];
    emptyResult.durationMs = 0;
    return emptyResult;
  }

  // Filter out pure host/computer/server/printer devices to prioritize network switches/routers
  const targetDevices = devices.filter(d => {
    const t = (d.type || '').toLowerCase();
    return !['server', 'computer', 'host', 'printer'].includes(t);
  });
  const devicesToCrawl = targetDevices.length > 0 ? targetDevices : devices;

  console.log(`[Topology] Discovery started (Devices: ${devicesToCrawl.length}, Concurrency: ${concurrency})`);

  const deviceResults = [];
  const errors = [];
  let successCount = 0;
  let failedCount = 0;

  for (let i = 0; i < devicesToCrawl.length; i += concurrency) {
    const chunk = devicesToCrawl.slice(i, i + concurrency);
    chunk.forEach(d => console.log(`[Topology] Device ${d.ip} started`));

    const chunkPromises = chunk.map(d => {
      const comm = d.community && d.community !== '***' ? d.community : defaultCommunity;
      return crawlSwitchNeighbors(d.ip, comm);
    });

    const settled = await Promise.allSettled(chunkPromises);
    settled.forEach((s, idx) => {
      const devIp = chunk[idx]?.ip;
      if (s.status === 'fulfilled' && s.value) {
        deviceResults.push(s.value);
        if (s.value.neighbors && s.value.neighbors.length > 0) {
          successCount++;
          console.log(`[Topology] Device ${devIp} completed (neighbors: ${s.value.neighbors.length})`);
        } else if (s.value.sysName) {
          successCount++;
          console.log(`[Topology] Device ${devIp} completed`);
        } else {
          failedCount++;
          errors.push({ ip: devIp, error: s.value.error || 'SNMP timeout or unreachable' });
          console.log(`[Topology] Device ${devIp} timeout`);
        }
      } else {
        failedCount++;
        const errMsg = s.reason ? (s.reason.message || String(s.reason)) : 'Promise rejected';
        errors.push({ ip: devIp, error: errMsg });
        console.log(`[Topology] Device ${devIp} timeout`);
      }
    });
  }

  const rawEdges = [];

  function findTargetSwitch(remName, remIp, sourceIp) {
    if (!remName && !remIp) return null;

    if (remIp) {
      const byIp = devices.find(d => d.ip !== sourceIp && d.ip === remIp);
      if (byIp) return byIp;
    }

    const sLow = (remName || '').toLowerCase();
    const sHost = sLow.split('.')[0].replace(/\(.*?\)/g, '').trim();
    const sNorm = sLow.replace(/[-_\s]/g, '');
    const sHostNorm = sHost.replace(/[-_\s]/g, '');

    for (const d of devices) {
      if (d.ip === sourceIp) continue;
      const dIp = (d.ip || '').trim();
      const dName = (d.name || '').toLowerCase();
      const dHost = dName.split('.')[0].replace(/\(.*?\)/g, '').trim();
      const dNorm = dName.replace(/[-_\s]/g, '');
      const dHostNorm = dHost.replace(/[-_\s]/g, '');

      if (dIp === remName ||
          dNorm === sNorm ||
          dHost === sHost ||
          dHostNorm === sHostNorm ||
          (dHostNorm.length >= 3 && sHostNorm.length >= 3 && (sHostNorm.includes(dHostNorm) || dHostNorm.includes(sHostNorm)))) {
        return d;
      }
    }

    for (const res of deviceResults) {
      if (res.ip === sourceIp || !res.sysName) continue;
      const sysLow = res.sysName.toLowerCase();
      const sysHost = sysLow.split('.')[0].replace(/\(.*?\)/g, '').trim();
      const sysHostNorm = sysHost.replace(/[-_\s]/g, '');

      if (sysHost === sHost || sysHostNorm === sHostNorm || (sysHostNorm.length >= 3 && sHostNorm.length >= 3 && (sHostNorm.includes(sysHostNorm) || sysHostNorm.includes(sHostNorm)))) {
        const d = devices.find(x => x.ip === res.ip);
        if (d) return d;
      }
    }

    return null;
  }

  deviceResults.forEach(({ ip, neighbors }) => {
    (neighbors || []).forEach(nbr => {
      const targetDev = findTargetSwitch(nbr.remName, nbr.remIp, ip);
      if (targetDev && targetDev.ip !== ip) {
        rawEdges.push({
          source: ip,
          target: targetDev.ip,
          srcPort: nbr.localPort || '',
          dstPort: nbr.remotePort || '',
          protocol: nbr.protocol || 'LLDP',
          type: 'Discovered',
          confidence: 100,
          isUp: true,
        });
      }
    });
  });

  const edgeMap = new Map();
  rawEdges.forEach(edge => {
    const pair = [edge.source, edge.target].sort();
    const key = `${pair[0]}<===>${pair[1]}`;

    if (edgeMap.has(key)) {
      const existing = edgeMap.get(key);
      if (!existing.protocols) existing.protocols = [existing.protocol];
      if (!existing.protocols.includes(edge.protocol)) {
        existing.protocols.push(edge.protocol);
        existing.protocol = existing.protocols.sort().join('+');
      }
      if (!existing.dstPort && edge.srcPort && edge.source === existing.target) {
        existing.dstPort = edge.srcPort;
      }
      if (!existing.srcPort && edge.dstPort && edge.source === existing.source) {
        existing.srcPort = edge.dstPort;
      }
    } else {
      edgeMap.set(key, {
        id: key,
        source: edge.source,
        target: edge.target,
        srcPort: edge.srcPort,
        dstPort: edge.dstPort,
        protocol: edge.protocol,
        protocols: [edge.protocol],
        type: 'Discovered',
        confidence: 100,
        isUp: true,
        discoveryMethod: `${edge.protocol} Neighbor Discovery`,
      });
    }
  });

  const edges = Array.from(edgeMap.values());
  const durationMs = Date.now() - startedAt;

  console.log(`[Topology] Discovery completed (Success: ${successCount}, Failed: ${failedCount}, Links: ${edges.length})`);

  edges.edges = edges;
  edges.summary = { total: devicesToCrawl.length, success: successCount, failed: failedCount };
  edges.errors = errors;
  edges.durationMs = durationMs;

  return edges;
}

const server = http.createServer(async (req, res) => {
  // Handle CORS Preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With',
      'Access-Control-Max-Age': '86400',
    });
    return res.end();
  }

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  
  const pathname = url.pathname.replace(/\/+$/, '') || '/';

  // 0. Setup Wizard Endpoints (Accessible before auth for initial onboarding)
  if (pathname === '/api/setup/status' && req.method === 'GET') {
    const db = readDb();
    const isConfigured = Boolean(db.settings && db.settings.isConfigured === true);
    return sendJson(res, 200, {
      success: true,
      isConfigured,
      settings: {
        orgName: db.settings?.orgName || 'Enterprise Network Monitoring Platform',
        prometheusUrl: db.settings?.prometheusUrl || 'http://localhost:9090',
        grafanaUrl: db.settings?.grafanaUrl || 'http://localhost:3000',
        defaultCommunity: isConfigured ? '***' : (db.settings?.defaultCommunity || 'public'),
        hasDefaultCommunity: Boolean(db.settings?.defaultCommunity),
        defaultDiscoveryCidr: db.settings?.defaultDiscoveryCidr || '192.168.1.0/24',
        emergencyUsername: db.settings?.emergencyUsername || 'emergency',
        hasEmergencyAuth: Boolean(db.settings?.emergencyPasswordHash || db.settings?.emergencyPassword),
      }
    });
  }

  if (pathname === '/api/setup/complete' && req.method === 'POST') {
    try {
      const db = readDb();
      const isAlreadyConfigured = Boolean(db.settings && db.settings.isConfigured === true);
      const session = getSession(req);

      if (isAlreadyConfigured && (!session || session.role !== 'Admin')) {
        return sendJson(res, 403, { success: false, error: 'System is already configured' });
      }

      const body = await parseBody(req);
      const newOrgName = (body.orgName || 'Enterprise Network Monitoring Platform').trim();
      const newPromUrl = (body.prometheusUrl || 'http://localhost:9090').trim().replace(/\/+$/, '');
      const newGrafanaUrl = (body.grafanaUrl || 'http://localhost:3000').trim().replace(/\/+$/, '');
      const newCommunity = (body.defaultCommunity || 'public').trim();
      const newCidr = (body.defaultDiscoveryCidr || '192.168.1.0/24').trim();
      const adminPass = body.adminPassword ? String(body.adminPassword).trim() : '';

      applySettingsUpdate(db, {
        orgName: newOrgName,
        prometheusUrl: newPromUrl,
        grafanaUrl: newGrafanaUrl,
        defaultCommunity: newCommunity,
        defaultDiscoveryCidr: newCidr,
        isConfigured: true,
      });

      if (adminPass && adminPass.length >= 6) {
        const salt = crypto.randomBytes(16).toString('hex');
        db.settings.emergencyPasswordSalt = salt;
        db.settings.emergencyPasswordHash = hashPassword(adminPass, salt);
        delete db.settings.emergencyPassword;
      }
      if (body.adminUsername) {
        db.settings.emergencyUsername = String(body.adminUsername).trim();
      }

      writeDb(db);
      schedulePrometheusSync('setup_complete');
      console.log(`[Server] First-run setup completed for organization '${newOrgName}'`);

      const adminUser = body.adminUsername || 'admin';
      const token = crypto.randomBytes(32).toString('hex');
      sessions.set(token, {
        username: adminUser,
        name: 'Administrator',
        role: 'Admin',
        isEmergency: true,
        expires: Date.now() + SESSION_EXPIRY
      });

      const secureFlag = (req.headers && (req.headers['x-forwarded-proto'] === 'https' || req.socket?.encrypted)) ? '; Secure' : '';
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': `nm_session=${token}; HttpOnly; Path=/; Max-Age=86400; SameSite=Lax${secureFlag}`,
      });
      return res.end(JSON.stringify({
        success: true,
        message: 'Platform initialized successfully',
        user: { username: adminUser, role: 'Admin', name: 'Administrator' },
        settings: sanitizeDbForFrontend(db, 'Admin').settings
      }));
    } catch (err) {
      if (err && err.message === 'Invalid JSON payload') {
        return sendJson(res, 400, { success: false, error: 'Invalid JSON payload' });
      }
      console.error('[Server] Setup complete error:', err);
      return sendJson(res, 500, { success: false, error: err.message });
    }
  }

  // Backend Connection Tester for SetupWizard (BUG-016: avoids direct browser fetch to :9090 CORS errors)
  if (pathname === '/api/setup/test-connection' && req.method === 'POST') {
    const db = readDb();
    const isAlreadyConfigured = Boolean(db.settings && db.settings.isConfigured === true);
    if (isAlreadyConfigured && !requireAdmin(req, res)) return;
    try {
      const body = await parseBody(req);
      const targetType = String(body.type || 'prometheus').toLowerCase();
      const rawUrl = String(body.url || '').trim().replace(/\/+$/, '');
      if (!rawUrl || !/^https?:\/\/.+/i.test(rawUrl)) {
        return sendJson(res, 400, { ok: false, error: 'Valid HTTP/HTTPS URL is required' });
      }
      const probePath = targetType === 'grafana' ? '/api/health' : '/api/v1/query?query=up';
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 4000);
      try {
        const pRes = await fetch(`${rawUrl}${probePath}`, { signal: controller.signal });
        clearTimeout(timeoutId);
        if (pRes.ok) {
          return sendJson(res, 200, {
            ok: true,
            status: pRes.status,
            message: `Connected successfully to ${targetType === 'grafana' ? 'Grafana' : 'Prometheus'} API`
          });
        }
        return sendJson(res, 200, {
          ok: false,
          status: pRes.status,
          message: `${targetType === 'grafana' ? 'Grafana' : 'Prometheus'} responded with HTTP ${pRes.status}`
        });
      } catch (fetchErr) {
        clearTimeout(timeoutId);
        return sendJson(res, 200, {
          ok: false,
          message: `Unable to reach ${targetType === 'grafana' ? 'Grafana' : 'Prometheus'}: ${fetchErr.message}`
        });
      }
    } catch (err) {
      const code = err?.message === 'Invalid JSON payload' ? 400 : 500;
      return sendJson(res, code, { ok: false, error: err.message });
    }
  }

  // Public Auth Server Health Check for LoginPage (BUG-016: real Grafana status instead of hardcoded Online)
  if (pathname === '/api/auth/status' && req.method === 'GET') {
    const db = readDb();
    const settings = db.settings || {};
    const grafanaUrl = (settings.grafanaUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
    let grafanaOnline = false;
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2500);
      const gRes = await fetch(`${grafanaUrl}/api/health`, { signal: controller.signal });
      clearTimeout(timeoutId);
      grafanaOnline = gRes.ok;
    } catch {
      grafanaOnline = false;
    }
    return sendJson(res, 200, {
      ok: true,
      grafana: {
        online: grafanaOnline,
        status: grafanaOnline ? 'Online' : 'Unreachable',
        url: grafanaUrl,
      },
      emergencyAvailable: Boolean(settings.emergencyPasswordHash || process.env.EMERGENCY_PASSWORD),
    });
  }

  // 1. Auth Endpoints
  if (pathname === '/api/auth/login' && req.method === 'POST') {
    const clientIp = getClientIp(req);
    const ipRateCheck = checkLoginRateLimit(clientIp);
    if (!ipRateCheck.allowed) {
      res.writeHead(429, {
        'Content-Type': 'application/json; charset=utf-8',
        'Retry-After': String(ipRateCheck.retryAfter),
      });
      return res.end(JSON.stringify({
        success: false,
        error: `Too many failed login attempts. Please try again after ${ipRateCheck.retryAfter} seconds.`,
        retryAfter: ipRateCheck.retryAfter
      }));
    }

    let body;
    try {
      body = await parseBody(req);
    } catch (err) {
      return sendJson(res, 400, { success: false, error: err.message || 'Invalid JSON payload' });
    }

    const { username, password, isEmergency } = body || {};
    const inputUser = String(username || '').trim();

    if (!inputUser || !password) {
      recordFailedLogin(clientIp, inputUser);
      return sendJson(res, 400, { success: false, error: 'Missing credentials' });
    }

    // Per-username + per-IP rate limit check (BUG-014)
    const userRateCheck = checkLoginRateLimit(clientIp, inputUser);
    if (!userRateCheck.allowed) {
      res.writeHead(429, {
        'Content-Type': 'application/json; charset=utf-8',
        'Retry-After': String(userRateCheck.retryAfter),
      });
      return res.end(JSON.stringify({
        success: false,
        error: `Too many failed login attempts. Please try again after ${userRateCheck.retryAfter} seconds.`,
        retryAfter: userRateCheck.retryAfter
      }));
    }

    try {
      const db = readDb();
      const settings = db.settings || {};
      const lowerUser = inputUser.toLowerCase();
      const secureFlag = (req.headers && (req.headers['x-forwarded-proto'] === 'https' || req.socket?.encrypted)) ? '; Secure' : '';

      // Explicit Emergency Login (via flag or emergency username)
      const isExplicitEmergency = isEmergency === true || lowerUser === 'emergency' || lowerUser === 'localadmin';
      if (isExplicitEmergency) {
        if (verifyEmergencyCredentials(inputUser, password, settings)) {
          recordSuccessfulLogin(clientIp, inputUser);
          const token = crypto.randomBytes(32).toString('hex');
          sessions.set(token, {
            username: inputUser,
            name: 'Emergency Administrator',
            role: 'Admin',
            isEmergency: true,
            expires: Date.now() + SESSION_EXPIRY
          });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Set-Cookie': `nm_session=${token}; HttpOnly; Path=/; Max-Age=86400; SameSite=Lax${secureFlag}`,
          });
          return res.end(JSON.stringify({
            success: true,
            user: { username: inputUser, role: 'Admin', name: 'Emergency Administrator', isEmergency: true },
            message: 'เข้าสู่ระบบฉุกเฉิน (Emergency Break-Glass) สำเร็จ'
          }));
        } else {
          recordFailedLogin(clientIp, inputUser);
          return sendJson(res, 401, {
            success: false,
            error: 'รหัสผ่านเข้าสู่ระบบฉุกเฉิน (Emergency Break-Glass) ไม่ถูกต้อง'
          });
        }
      }

      // Normal Login: Attempt Grafana SSO with a 5-second timeout
      const grafanaUrl = (settings.grafanaUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
      const authHeader = 'Basic ' + Buffer.from(inputUser + ':' + password).toString('base64');
      
      let userRes;
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5000);
        userRes = await fetch(grafanaUrl + '/api/user', {
          headers: { 'Authorization': authHeader },
          signal: controller.signal
        });
        clearTimeout(timeoutId);
      } catch (e) {
        // Grafana unreachable / down / timed out: check if credentials match emergency fallback!
        if (verifyEmergencyCredentials(inputUser, password, settings)) {
          recordSuccessfulLogin(clientIp, inputUser);
          const token = crypto.randomBytes(32).toString('hex');
          sessions.set(token, {
            username: inputUser,
            name: 'Emergency Administrator',
            role: 'Admin',
            isEmergency: true,
            expires: Date.now() + SESSION_EXPIRY
          });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Set-Cookie': `nm_session=${token}; HttpOnly; Path=/; Max-Age=86400; SameSite=Lax${secureFlag}`,
          });
          return res.end(JSON.stringify({
            success: true,
            user: { username: inputUser, role: 'Admin', name: 'Emergency Administrator', isEmergency: true },
            notice: 'Grafana ไม่พร้อมใช้งาน - เข้าสู่ระบบด้วยบัญชีฉุกเฉินอัตโนมัติ'
          }));
        }

        recordFailedLogin(clientIp, inputUser);
        return sendJson(res, 502, {
          success: false,
          error: 'ไม่สามารถเชื่อมต่อกับ Grafana Server ได้ (คุณสามารถคลิก "เข้าสู่ระบบฉุกเฉิน" เพื่อเข้าจัดการระบบได้)',
          canUseEmergency: true
        });
      }

      if (userRes.status === 401 || userRes.status === 403) {
        // If Grafana rejects, also check if credentials match emergency credentials
        if (verifyEmergencyCredentials(inputUser, password, settings)) {
          recordSuccessfulLogin(clientIp, inputUser);
          const token = crypto.randomBytes(32).toString('hex');
          sessions.set(token, {
            username: inputUser,
            name: 'Emergency Administrator',
            role: 'Admin',
            isEmergency: true,
            expires: Date.now() + SESSION_EXPIRY
          });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Set-Cookie': `nm_session=${token}; HttpOnly; Path=/; Max-Age=86400; SameSite=Lax${secureFlag}`,
          });
          return res.end(JSON.stringify({
            success: true,
            user: { username: inputUser, role: 'Admin', name: 'Emergency Administrator', isEmergency: true }
          }));
        }
        recordFailedLogin(clientIp, inputUser);
        return sendJson(res, 401, { success: false, error: 'Invalid credentials' });
      }

      if (!userRes.ok) {
        if (verifyEmergencyCredentials(inputUser, password, settings)) {
          recordSuccessfulLogin(clientIp, inputUser);
          const token = crypto.randomBytes(32).toString('hex');
          sessions.set(token, {
            username: inputUser,
            name: 'Emergency Administrator',
            role: 'Admin',
            isEmergency: true,
            expires: Date.now() + SESSION_EXPIRY
          });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Set-Cookie': `nm_session=${token}; HttpOnly; Path=/; Max-Age=86400; SameSite=Lax${secureFlag}`,
          });
          return res.end(JSON.stringify({
            success: true,
            user: { username: inputUser, role: 'Admin', name: 'Emergency Administrator', isEmergency: true }
          }));
        }
        recordFailedLogin(clientIp, inputUser);
        return sendJson(res, 500, { success: false, error: 'Grafana error' });
      }

      const userData = await userRes.json();
      const isAnon = !userData.login || userData.login.toLowerCase() === 'anonymous';
      if (isAnon) {
        recordFailedLogin(clientIp, inputUser);
        return sendJson(res, 401, { success: false, error: 'Invalid credentials (Anonymous)' });
      }

      let role = userData.isGrafanaAdmin ? 'Admin' : 'Viewer';
      if (!userData.isGrafanaAdmin) {
        try {
          const orgsRes = await fetch(grafanaUrl + '/api/user/orgs', { headers: { 'Authorization': authHeader } });
          if (orgsRes.ok) {
            const orgs = await orgsRes.json();
            const currentOrg = orgs.find(o => o.orgId === userData.orgId);
            if (currentOrg && currentOrg.role) {
              role = currentOrg.role;
            }
          }
        } catch (e) {}
      }

      recordSuccessfulLogin(clientIp, inputUser);
      const token = crypto.randomBytes(32).toString('hex');
      sessions.set(token, {
        username: userData.login,
        name: userData.name || userData.login,
        role: role,
        isEmergency: false,
        expires: Date.now() + SESSION_EXPIRY
      });

      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': `nm_session=${token}; HttpOnly; Path=/; Max-Age=86400; SameSite=Lax${secureFlag}`,
      });
      return res.end(JSON.stringify({ success: true, user: { username: userData.login, role, name: userData.name || userData.login, isEmergency: false } }));
    } catch (err) {
      recordFailedLogin(clientIp, inputUser);
      return sendJson(res, 500, { success: false, error: err.message });
    }
  }

  if (pathname === '/api/auth/me' && req.method === 'GET') {
    const session = requireAuth(req, res);
    if (!session) return;
    return sendJson(res, 200, {
      user: {
        username: session.username,
        role: session.role,
        name: session.name,
        isEmergency: !!session.isEmergency,
        isShared: !!session.isShared
      }
    });
  }

  // Read-Only Dashboard Share Session Endpoint (Allows opening dashboard without credentials)
  if (pathname === '/api/auth/share-session' && (req.method === 'POST' || req.method === 'GET')) {
    try {
      let shareKey = 'readonly';
      if (req.method === 'POST') {
        const body = await parseBody(req);
        if (body && body.shareKey !== undefined) shareKey = String(body.shareKey).trim();
      } else {
        const parsedUrl = new URL(req.url, `http://${req.headers?.host || 'localhost'}`);
        if (parsedUrl.searchParams.has('key')) shareKey = (parsedUrl.searchParams.get('key') || '').trim();
        if (parsedUrl.searchParams.has('share')) shareKey = (parsedUrl.searchParams.get('share') || '').trim();
      }

      const db = readDb();
      const settings = db.settings || {};
      const configuredShareKey = String(settings.dashboardShareKey || 'readonly').trim() || 'readonly';

      // BUG-005: Strictly enforce configuredShareKey so Admin can revoke 'readonly' by rotating dashboardShareKey
      if (!shareKey || shareKey !== configuredShareKey) {
        return sendJson(res, 403, {
          success: false,
          error: 'รหัส Share Link ไม่ถูกต้อง หรือถูกยกเลิกแล้ว',
          code: 'FORBIDDEN'
        });
      }

      const token = 'share_' + crypto.randomBytes(24).toString('hex');
      const shareUser = {
        username: 'public_viewer',
        name: 'Read-Only Viewer',
        role: 'Viewer',
        isShared: true,
        isEmergency: false,
        expires: Date.now() + 30 * 24 * 60 * 60 * 1000 // 30-day rolling session
      };

      sessions.set(token, shareUser);

      const secureFlag = (req.headers && (req.headers['x-forwarded-proto'] === 'https' || req.socket?.encrypted)) ? '; Secure' : '';
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': `nm_session=${token}; HttpOnly; Path=/; Max-Age=2592000; SameSite=Lax${secureFlag}`,
      });
      return res.end(JSON.stringify({
        success: true,
        token,
        user: {
          username: shareUser.username,
          name: shareUser.name,
          role: shareUser.role,
          isShared: true,
          isEmergency: false
        }
      }));
    } catch (err) {
      if (err && err.message === 'Invalid JSON payload') {
        return sendJson(res, 400, { success: false, error: 'Invalid JSON payload' });
      }
      console.error('[Server] Share session error:', err);
      return sendJson(res, 500, { success: false, error: err.message });
    }
  }

  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    const cookies = parseCookies(req);
    const token = cookies['nm_session'];
    if (token) sessions.delete(token);
    const secureFlag = (req.headers && (req.headers['x-forwarded-proto'] === 'https' || req.socket?.encrypted)) ? '; Secure' : '';
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Set-Cookie': `nm_session=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax${secureFlag}`,
    });
    return res.end(JSON.stringify({ success: true }));
  }

  // Change Emergency Admin Password Endpoint
  if (pathname === '/api/auth/emergency-password' && req.method === 'POST') {
    if (!requireAdmin(req, res)) return;

    try {
      const body = await parseBody(req);
      const targetPass = body.newPassword || body.emergencyPassword;
      const targetUser = body.newUsername || body.emergencyUsername;

      if (!targetPass) {
        return sendJson(res, 400, { success: false, error: 'กรุณาระบุรหัสผ่านฉุกเฉินใหม่' });
      }
      const strPass = String(targetPass).trim();
      if (strPass.length < 6) {
        return sendJson(res, 400, { success: false, error: 'รหัสผ่านฉุกเฉินต้องมีความยาวอย่างน้อย 6 ตัวอักษร' });
      }
      if (strPass.length > 64) {
        return sendJson(res, 400, { success: false, error: 'รหัสผ่านฉุกเฉินต้องมีความยาวไม่เกิน 64 ตัวอักษร' });
      }

      const salt = crypto.randomBytes(16).toString('hex');
      const hash = hashPassword(strPass, salt);

      await updateDb(db => {
        if (!db.settings) db.settings = {};
        db.settings.emergencyPasswordHash = hash;
        db.settings.emergencyPasswordSalt = salt;
        delete db.settings.emergencyPassword; // Clean up plaintext
        if (targetUser && String(targetUser).trim()) {
          db.settings.emergencyUsername = String(targetUser).trim();
        }
      });

      return sendJson(res, 200, {
        success: true,
        message: 'เปลี่ยนรหัสผ่านฉุกเฉินสำเร็จเรียบร้อย',
        emergencyUsername: targetUser ? String(targetUser).trim() : 'emergency'
      });
    } catch (err) {
      return sendJson(res, 500, { success: false, error: err.message });
    }
  }

  // Health check endpoint (Public, tells status of Backend, Database, Prometheus, SSE)
  if (req.method === 'GET' && (pathname === '/api/health' || pathname === '/health')) {
    const db = readDb();
    const promBase = (db.settings?.prometheusUrl || 'http://127.0.0.1:9090').replace(/\/+$/, '');

    return sendJson(res, 200, {
      status: 'ok',
      backend: 'running',
      port: PORT,
      timestamp: new Date().toISOString(),
      uptime: Math.floor(process.uptime()),
      database: {
        status: fs.existsSync(DB_FILE) ? 'connected' : 'uninitialized',
        devicesCount: Array.isArray(db.devices) ? db.devices.length : 0,
      },
      prometheus: {
        url: promBase,
        status: 'configured',
      },
      sse: {
        status: 'active',
        trafficSubscribers: trafficSubscribers ? trafficSubscribers.size : 0,
        alertSubscribers: alertSubscribers ? alertSubscribers.size : 0,
      },
      discovery: {
        status: topologyDiscoveryState.status,
        lastJobId: topologyDiscoveryState.jobId,
        lastDurationMs: topologyDiscoveryState.lastDurationMs,
      }
    });
  }

  // POST /api/prometheus/sync-targets & /api/targets/sync (BUG-004 & BUG-010: placed BEFORE /api/prometheus/ proxy, POST-only + requireEditor)
  if (pathname === '/api/prometheus/sync-targets' || pathname === '/api/targets/sync') {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return sendJson(res, 405, { ok: false, error: 'Method Not Allowed. Use POST.' });
    }
    if (!requireEditor(req, res)) return;
    try {
      await syncPrometheusTargets({ reason: 'manual_api_trigger' });
      const db = readDb();
      const activeDevices = getActiveDevices(db);
      const { targetCount } = generateTargetsYaml(activeDevices, db.settings || {}, db.sites || []);
      return sendJson(res, 200, { ok: true, message: 'Prometheus targets synchronized successfully', targetCount });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message });
    }
  }

  // Prometheus Proxy endpoint (for remote client UI access without CORS / local port issues)
  if (pathname === '/api/prometheus' || pathname.startsWith('/api/prometheus/')) {
    const session = requireAuth(req, res, { allowUnconfigured: true });
    if (!session) return;

    const subPath = pathname.replace(/^\/api\/prometheus/, '') || '/';

    // Disallow destructive or administrative Prometheus endpoints
    const forbiddenPatterns = [/^\/-\/quit/, /^\/-\/reload/, /^\/api\/v1\/admin\//, /delete_series/, /clean_tombstones/];
    if (forbiddenPatterns.some(p => p.test(subPath))) {
      return sendJson(res, 403, {
        status: 'error',
        error: 'Forbidden: Administrative and destructive Prometheus endpoints are disabled via proxy'
      });
    }

    // Whitelist operational query endpoints
    const isAllowed = subPath.startsWith('/api/v1/query') ||
                      subPath.startsWith('/api/v1/query_range') ||
                      subPath.startsWith('/api/v1/series') ||
                      subPath.startsWith('/api/v1/labels') ||
                      subPath.startsWith('/api/v1/label/') ||
                      subPath.startsWith('/api/v1/targets') ||
                      subPath.startsWith('/api/v1/status/') ||
                      subPath === '/api/v1/metadata' ||
                      subPath === '/api/v1/rules' ||
                      subPath === '/';

    if (!isAllowed && session.role !== 'Admin') {
      return sendJson(res, 403, {
        status: 'error',
        error: `Forbidden: Access to ${subPath} requires Admin role`
      });
    }

    // Check query size limit (prevent excessive URI or PromQL payload)
    if (url.search && url.search.length > 4096) {
      return sendJson(res, 400, {
        status: 'error',
        error: 'Bad Request: Query string exceeds 4096 bytes limit'
      });
    }

    // Step format validation if present
    const stepParam = url.searchParams.get('step');
    if (stepParam && !/^([0-9]+)(s|m|h|d)$/.test(stepParam)) {
      return sendJson(res, 400, {
        status: 'error',
        error: 'Bad Request: Invalid step parameter format'
      });
    }

    const db = readDb();
    const promBase = (db.settings?.prometheusUrl || 'http://127.0.0.1:9090').replace(/\/+$/, '');
    const targetUrl = `${promBase}${subPath}${url.search}`;

    // Short-TTL Cache (including negative 502 error cache) & In-Flight Coalescing for GET requests (BUG-013)
    if (req.method === 'GET') {
      const cached = promProxyCache.get(targetUrl);
      const ttl = cached && cached.status >= 500 ? PROM_PROXY_ERROR_CACHE_TTL_MS : PROM_PROXY_CACHE_TTL_MS;
      if (cached && (Date.now() - cached.timestamp) < ttl) {
        res.writeHead(cached.status, {
          'Content-Type': cached.contentType,
          'Access-Control-Allow-Origin': '*',
          'X-Proxy-Cache': cached.status >= 500 ? 'NEGATIVE-HIT' : 'HIT',
        });
        return res.end(cached.bodyText);
      }

      const inFlight = promProxyInFlight.get(targetUrl);
      if (inFlight) {
        try {
          const shared = await inFlight;
          res.writeHead(shared.status, {
            'Content-Type': shared.contentType,
            'Access-Control-Allow-Origin': '*',
            'X-Proxy-Cache': 'COALESCED',
          });
          return res.end(shared.bodyText);
        } catch {
          // Fall through to normal fetch if in-flight failed
        }
      }
    }

    // Rate limiting (Section 10 - evaluated on cache miss / upstream query)
    const clientIp = getClientIp(req);
    const rateKey = session?.username ? `${clientIp}:${session.username}` : clientIp;
    const rateCheck = checkQueryRateLimit(rateKey);
    if (!rateCheck.allowed) {
      res.setHeader('Retry-After', rateCheck.retryAfter);
      return sendJson(res, 429, {
        status: 'error',
        error: `Too Many Requests: Prometheus query rate limit exceeded (max ${MAX_QUERIES_PER_MINUTE} queries/min)`,
        retryAfter: rateCheck.retryAfter
      });
    }

    try {
      const fetchOpts = {
        method: req.method,
        headers: { 'Accept': 'application/json' },
        signal: AbortSignal.timeout(8000),
      };
      if (req.method === 'POST' || req.method === 'PUT') {
        const body = await parseBody(req);
        fetchOpts.body = typeof body === 'string' ? body : JSON.stringify(body);
        fetchOpts.headers['Content-Type'] = req.headers['content-type'] || 'application/json';
      }

      const executeUpstream = async () => {
        const pRes = await fetch(targetUrl, fetchOpts);
        const bodyText = await pRes.text();
        const contentType = pRes.headers.get('content-type') || 'application/json';
        return { status: pRes.status, contentType, bodyText };
      };

      let upstreamPromise;
      if (req.method === 'GET') {
        upstreamPromise = executeUpstream();
        promProxyInFlight.set(targetUrl, upstreamPromise);
      } else {
        upstreamPromise = executeUpstream();
      }

      let result;
      try {
        result = await upstreamPromise;
      } finally {
        if (req.method === 'GET') {
          promProxyInFlight.delete(targetUrl);
        }
      }

      if (req.method === 'GET' && result.status === 200) {
        if (promProxyCache.size >= PROM_PROXY_CACHE_MAX_ENTRIES) {
          const oldestKey = promProxyCache.keys().next().value;
          if (oldestKey !== undefined) promProxyCache.delete(oldestKey);
        }
        promProxyCache.set(targetUrl, {
          status: result.status,
          contentType: result.contentType,
          bodyText: result.bodyText,
          timestamp: Date.now(),
        });
      }

      res.writeHead(result.status, {
        'Content-Type': result.contentType,
        'Access-Control-Allow-Origin': '*',
        'X-Proxy-Cache': 'MISS',
      });
      return res.end(result.bodyText);
    } catch (err) {
      const errBody = JSON.stringify({
        status: 'error',
        error: `Prometheus proxy unreachable: ${err.message}`,
      });
      // Short negative cache on upstream 502 so offline Prometheus doesn't exhaust rate limit (BUG-013)
      if (req.method === 'GET') {
        if (promProxyCache.size >= PROM_PROXY_CACHE_MAX_ENTRIES) {
          const oldestKey = promProxyCache.keys().next().value;
          if (oldestKey !== undefined) promProxyCache.delete(oldestKey);
        }
        promProxyCache.set(targetUrl, {
          status: 502,
          contentType: 'application/json; charset=utf-8',
          bodyText: errBody,
          timestamp: Date.now(),
        });
      }
      res.writeHead(502, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'X-Proxy-Cache': 'NEGATIVE-MISS',
      });
      return res.end(errBody);
    }
  }

  // Admin Raw PromQL Query Endpoint (Section 10 - Strictly requires Admin role)
  if (pathname === '/api/admin/prometheus/query' && (req.method === 'GET' || req.method === 'POST')) {
    if (!requireAdmin(req, res)) return;

    let query = url.searchParams.get('query');
    let time = url.searchParams.get('time');
    if (req.method === 'POST') {
      try {
        const body = await parseBody(req);
        if (body.query) query = body.query;
        if (body.time) time = body.time;
      } catch {}
    }

    if (!query) {
      return sendJson(res, 400, { ok: false, error: 'Query parameter is required' });
    }

    if (query.length > 4096) {
      return sendJson(res, 400, { ok: false, error: 'Query exceeds maximum allowed length of 4096 characters' });
    }

    const clientIp = getClientIp(req);
    const rateKey = req.user?.username ? `${clientIp}:${req.user.username}` : clientIp;
    const rateCheck = checkQueryRateLimit(rateKey);
    if (!rateCheck.allowed) {
      res.setHeader('Retry-After', rateCheck.retryAfter);
      return sendJson(res, 429, {
        ok: false,
        error: `Too Many Requests: Query rate limit exceeded (max ${MAX_QUERIES_PER_MINUTE} queries/min)`,
        retryAfter: rateCheck.retryAfter
      });
    }

    console.log(`[Audit] Admin PromQL executed by ${req.user?.username || 'admin'}: ${query.slice(0, 100)}`);

    const db = readDb();
    const promBase = (db.settings?.prometheusUrl || 'http://127.0.0.1:9090').replace(/\/+$/, '');
    const targetUrl = `${promBase}/api/v1/query?query=${encodeURIComponent(query)}${time ? `&time=${encodeURIComponent(time)}` : ''}`;

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000);
      const pRes = await fetch(targetUrl, { signal: controller.signal });
      clearTimeout(timeoutId);

      const bodyText = await pRes.text();
      res.writeHead(pRes.status, {
        'Content-Type': pRes.headers.get('content-type') || 'application/json',
        'Access-Control-Allow-Origin': '*',
      });
      return res.end(bodyText);
    } catch (err) {
      return sendJson(res, 502, {
        ok: false,
        error: `Prometheus unreachable: ${err.message}`
      });
    }
  }

  // Admin Backup Endpoint (Section 49 - Strictly requires Admin role)
  if (pathname === '/api/admin/backup' && req.method === 'GET') {
    if (!requireAdmin(req, res)) return;
    try {
      const db = readDb();
      const backup = createDatabaseBackup(db);
      return sendJson(res, 200, {
        ok: true,
        backup
      });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message });
    }
  }

  // Admin Restore Endpoint (Section 49 - Strictly requires Admin role)
  if (pathname === '/api/admin/restore' && req.method === 'POST') {
    if (!requireAdmin(req, res)) return;
    try {
      const body = await parseBody(req);
      const backupPayload = body.backup || body;
      const currentDb = readDb();
      const restoredDb = restoreDatabaseFromBackup(backupPayload, currentDb);

      await updateDb(db => {
        db.devices = restoredDb.devices;
        db.sites = Array.isArray(restoredDb.sites) ? restoredDb.sites : [];
        db.settings = restoredDb.settings;
        db.topology = restoredDb.topology;
        db.topologyPositions = restoredDb.topologyPositions;
        db.alerts = restoredDb.alerts;
        if (restoredDb.alert_rules !== undefined) {
          db.alert_rules = restoredDb.alert_rules;
        }
        db.deletedIps = restoredDb.deletedIps;
      });
      purgeDeletedDeviceTelemetry(restoredDb.deletedIps);

      schedulePrometheusSync('database_restored');
      restartBackendPollers();

      console.log(`[Backup] Database successfully restored from backup by ${req.user?.username || 'admin'}`);
      return sendJson(res, 200, {
        ok: true,
        message: 'Database successfully restored from backup',
        devicesCount: restoredDb.devices.length
      });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // Direct SNMP Topology Discovery Endpoint (Crawls LLDP & CDP with Concurrency Limit, Locks, & Partial Failure)
  if ((pathname === '/api/topology/discover' || pathname === '/api/storage/topology/discover') && (req.method === 'GET' || req.method === 'POST')) {
    const db = readDb();

    // Authentication and Role Authorization
    const session = requireAuth(req, res, { allowUnconfigured: true });
    if (!session) return;

    if (req.method === 'POST' && !requireEditor(req, res, { allowUnconfigured: true })) {
      return;
    }

    // Fast-path GET: return persisted/cached discovery results if not forced fresh
    if (req.method === 'GET' && url.searchParams.get('fresh') !== 'true') {
      const persistedEdges = db.topology?.edges || [];
      return sendJson(res, 200, {
        ok: true,
        status: topologyDiscoveryState.status === 'RUNNING' ? 'running' : 'success',
        count: persistedEdges.length,
        edges: persistedEdges,
        summary: topologyDiscoveryState.summary || {
          total: getActiveDevices(db).length,
          success: getActiveDevices(db).length,
          failed: 0,
        },
        discoveryState: {
          status: topologyDiscoveryState.status,
          jobId: topologyDiscoveryState.jobId,
          startedAt: topologyDiscoveryState.startedAt ? new Date(topologyDiscoveryState.startedAt).toISOString() : null,
          completedAt: topologyDiscoveryState.completedAt ? new Date(topologyDiscoveryState.completedAt).toISOString() : null,
          lastDurationMs: topologyDiscoveryState.lastDurationMs,
        }
      });
    }

    // Step 16: Discovery Lock / Prevent Duplicate Concurrent Runs
    const now = Date.now();
    if (topologyDiscoveryState.status === 'RUNNING' && (now - (topologyDiscoveryState.startedAt || 0)) < 60000) {
      return sendJson(res, 409, {
        ok: false,
        status: 'conflict',
        message: 'Discovery already running',
        jobId: topologyDiscoveryState.jobId,
        startedAt: new Date(topologyDiscoveryState.startedAt).toISOString(),
        edges: db.topology?.edges || [],
      });
    }

    // Acquire lock
    const jobId = `job-${Date.now()}`;
    topologyDiscoveryState.status = 'RUNNING';
    topologyDiscoveryState.jobId = jobId;
    topologyDiscoveryState.startedAt = now;
    topologyDiscoveryState.completedAt = null;
    topologyDiscoveryState.errors = [];

    try {
      const defaultCommunity = db.settings?.defaultCommunity || 'public';
      const activeDevices = getActiveDevices(db);
      const concurrency = Math.max(1, parseInt(process.env.TOPOLOGY_DISCOVERY_CONCURRENCY, 10) || 5);

      const result = await crawlTopologyLinks(activeDevices, defaultCommunity, { concurrency });
      const edges = result.edges || result;
      const summary = result.summary || { total: activeDevices.length, success: activeDevices.length, failed: 0 };
      const errors = result.errors || [];
      const durationMs = result.durationMs || (Date.now() - now);

      topologyDiscoveryState.status = 'COMPLETED';
      topologyDiscoveryState.completedAt = Date.now();
      topologyDiscoveryState.lastDurationMs = durationMs;
      topologyDiscoveryState.summary = summary;
      topologyDiscoveryState.edges = edges;
      topologyDiscoveryState.errors = errors;

      // Auto-save discovered edges to db.topology if any found
      if (edges.length > 0) {
        await updateDb(database => {
          if (!database.topology) {
            database.topology = { nodes: [], edges: [], positions: database.topologyPositions || {}, metadata: {} };
          }
          database.topology.edges = edges;
          database.topology.metadata = {
            ...(database.topology.metadata || {}),
            lastDiscovered: new Date().toISOString(),
            discoverySource: 'backend-snmp-crawler',
            edgeCount: edges.length,
            jobId,
            durationMs,
          };
        });
      }

      return sendJson(res, 200, {
        ok: true,
        status: summary.failed > 0 ? (summary.success > 0 ? 'partial' : 'failed') : 'success',
        jobId,
        count: edges.length,
        edges,
        summary,
        errors,
        durationMs,
      });
    } catch (err) {
      topologyDiscoveryState.status = 'FAILED';
      topologyDiscoveryState.completedAt = Date.now();
      topologyDiscoveryState.lastDurationMs = Date.now() - now;
      topologyDiscoveryState.errors = [{ error: err.message }];

      console.error('[Server] Topology discovery error:', err);
      return sendJson(res, 500, {
        ok: false,
        status: 'failed',
        jobId,
        error: err.message,
        edges: db.topology?.edges || [],
      });
    }
  }

  // 2. Protect Storage API
  if (
    (pathname === '/api/storage' || pathname.startsWith('/api/storage/')) &&
    !pathname.startsWith('/api/storage/stream/') &&
    pathname !== '/api/storage/device_performance' &&
    pathname !== '/api/storage/devices/performance' &&
    !pathname.startsWith('/api/storage/device_history') &&
    pathname !== '/api/storage/topology/discover'
  ) {
    const session = requireAuth(req, res, { allowUnconfigured: false });
    if (!session) return;
  }

  const currentSession = getSessionFromReq(req);
  if (currentSession) req.user = currentSession;

  console.log(`[${new Date().toLocaleTimeString()}] ${req.method} ${pathname}`);

  try {
    // Traffic SSE Stream
    if (pathname === '/api/storage/stream/traffic') {
      const session = requireAuth(req, res, { allowUnconfigured: true });
      if (!session) return;

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*',
        'X-Accel-Buffering': 'no'
      });
      if (typeof res.flushHeaders === 'function') res.flushHeaders();
      res.write(': keepalive\n\n');
      trafficSubscribers.add(res);
      if (latestTrafficData) {
        res.write('data: ' + JSON.stringify(latestTrafficData) + '\n\n');
      }
      req.on('close', () => trafficSubscribers.delete(res));
      return;
    }

    // Traffic REST endpoint (Initial Load / Non-SSE clients)
    if ((pathname === '/api/traffic' || pathname === '/api/traffic/latest') && req.method === 'GET') {
      const session = requireAuth(req, res, { allowUnconfigured: true });
      if (!session) return;
      return sendJson(res, 200, {
        ok: true,
        data: latestTrafficData || { status: 'no_data', resIn: null, resOut: null }
      });
    }

    // Alerts SSE Stream
    if (pathname === '/api/storage/stream/alerts') {
      const session = requireAuth(req, res, { allowUnconfigured: true });
      if (!session) return;

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*',
        'X-Accel-Buffering': 'no'
      });
      if (typeof res.flushHeaders === 'function') res.flushHeaders();
      res.write(': keepalive\n\n');
      alertSubscribers.add(res);
      if (latestAlerts) {
        res.write('data: ' + JSON.stringify(latestAlerts) + '\n\n');
      }
      req.on('close', () => alertSubscribers.delete(res));
      return;
    }

    // --- Unified Alert API Endpoints (Backend Source of Truth) ---
    if (pathname === '/api/alerts/active' && req.method === 'GET') {
      const session = requireAuth(req, res, { allowUnconfigured: true });
      if (!session) return;
      return sendJson(res, 200, { ok: true, alerts: Array.from(activeAlertsMap.values()) });
    }

    if ((pathname === '/api/alerts/history' || pathname === '/api/storage/alert_history') && req.method === 'GET') {
      const session = requireAuth(req, res, { allowUnconfigured: true });
      if (!session) return;
      const list = backendAlertHistory.slice(-500).reverse();
      return sendJson(res, 200, { ok: true, data: list, history: list });
    }

    if (pathname === '/api/alerts/acknowledged' && req.method === 'GET') {
      const session = requireAuth(req, res, { allowUnconfigured: true });
      if (!session) return;
      return sendJson(res, 200, { ok: true, acknowledgedIds: Array.from(acknowledgedAlertIds) });
    }

    if (pathname === '/api/alerts/acknowledge' && req.method === 'POST') {
      if (!requireEditor(req, res, { allowUnconfigured: true })) return;
      try {
        const body = await parseBody(req);
        const id = body.id;
        if (!id) return sendJson(res, 400, { ok: false, error: 'Alert ID is required' });
        acknowledgedAlertIds.add(id);
        saveAcknowledgedAlerts();
        const alert = activeAlertsMap.get(id);
        if (alert) alert.acknowledged = true;
        broadcastActiveAlerts();
        return sendJson(res, 200, { ok: true, id, acknowledged: true });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    if (pathname === '/api/alerts/unacknowledge' && req.method === 'POST') {
      if (!requireEditor(req, res, { allowUnconfigured: true })) return;
      try {
        const body = await parseBody(req);
        const id = body.id;
        if (!id) return sendJson(res, 400, { ok: false, error: 'Alert ID is required' });
        acknowledgedAlertIds.delete(id);
        saveAcknowledgedAlerts();
        const alert = activeAlertsMap.get(id);
        if (alert) alert.acknowledged = false;
        broadcastActiveAlerts();
        return sendJson(res, 200, { ok: true, id, acknowledged: false });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    if (pathname === '/api/alerts/acknowledge-all' && req.method === 'POST') {
      if (!requireEditor(req, res, { allowUnconfigured: true })) return;
      for (const [id, alert] of activeAlertsMap.entries()) {
        acknowledgedAlertIds.add(id);
        alert.acknowledged = true;
      }
      saveAcknowledgedAlerts();
      broadcastActiveAlerts();
      return sendJson(res, 200, { ok: true, count: activeAlertsMap.size });
    }

    if (pathname === '/api/alerts/clear-history' && req.method === 'POST') {
      if (!requireAdmin(req, res, { allowUnconfigured: true })) return;
      backendAlertHistory = [];
      saveAlertHistory();
      return sendJson(res, 200, { ok: true, message: 'Alert history cleared' });
    }

    // --- Historical Analytics API Endpoints (Batch query_range + 5m Server Cache) ---
    if (pathname === '/api/analytics/query_range' && (req.method === 'GET' || req.method === 'POST')) {
      const session = requireAuth(req, res, { allowUnconfigured: true });
      if (!session) return;

      let query = url.searchParams.get('query');
      let start = url.searchParams.get('start');
      let end = url.searchParams.get('end');
      let step = url.searchParams.get('step') || '30s';
      let bypassCache = url.searchParams.get('bypassCache') === 'true';

      if (req.method === 'POST') {
        try {
          const body = await parseBody(req);
          if (body.query) query = body.query;
          if (body.start) start = body.start;
          if (body.end) end = body.end;
          if (body.step) step = body.step;
          if (body.bypassCache !== undefined) bypassCache = !!body.bypassCache;
        } catch {}
      }

      if (!query || !start || !end) {
        return sendJson(res, 400, { ok: false, error: 'Missing required parameters: query, start, end' });
      }

      // Query Rate Limiting (Section 11)
      const clientIp = getClientIp(req);
      const rateKey = session?.username ? `${clientIp}:${session.username}` : clientIp;
      const rateCheck = checkQueryRateLimit(rateKey);
      if (!rateCheck.allowed) {
        res.setHeader('Retry-After', rateCheck.retryAfter);
        return sendJson(res, 429, {
          ok: false,
          error: `Too Many Requests: Analytics query rate limit exceeded (max ${MAX_QUERIES_PER_MINUTE} queries/min)`,
          retryAfter: rateCheck.retryAfter
        });
      }

      // Security validations (Section 11)
      if (query.length > 2048) {
        return sendJson(res, 400, { ok: false, error: 'Query exceeds maximum allowed length of 2048 characters' });
      }

      // Step parameter validation
      if (step && !/^([0-9]+)(s|m|h|d)$/.test(step)) {
        return sendJson(res, 400, { ok: false, error: 'Invalid step parameter format (must match e.g. 15s, 1m, 1h)' });
      }
      const stepMatch = step ? step.match(/^([0-9]+)(s|m|h|d)$/) : null;
      if (stepMatch && stepMatch[2] === 's' && parseInt(stepMatch[1], 10) < 1) {
        return sendJson(res, 400, { ok: false, error: 'Step must be at least 1s' });
      }

      const numStart = parseInt(start, 10);
      const numEnd = parseInt(end, 10);
      if (!isNaN(numStart) && !isNaN(numEnd)) {
        if (numEnd < numStart) {
          return sendJson(res, 400, { ok: false, error: 'End time must be greater than or equal to start time' });
        }
        const rangeSec = Math.abs(numEnd - numStart);
        if (rangeSec > 31 * 86400) { // 31 days max
          return sendJson(res, 400, { ok: false, error: 'Time range exceeds maximum limit of 31 days' });
        }
      }

      const cacheKey = `${query}:${start}:${end}:${step}`;
      const now = Date.now();

      // Check cache with adaptive TTL
      if (!bypassCache) {
        const cached = analyticsServerCache.get(cacheKey);
        const itemTtl = getAnalyticsCacheTtl(start, end);
        if (cached && (now - cached.time) < itemTtl) {
          return sendJson(res, 200, {
            ok: true,
            cached: true,
            cacheAgeMs: now - cached.time,
            data: cached.data
          });
        }
      }

      const db = readDb();
      const promBase = (db.settings?.prometheusUrl || 'http://127.0.0.1:9090').replace(/\/+$/, '');
      const promUrl = `${promBase}/api/v1/query_range?query=${encodeURIComponent(query)}&start=${start}&end=${end}&step=${step}`;

      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 45000); // 45s timeout for Prometheus range query (allows 7d/30d aggregations across all switches)
        const pRes = await fetch(promUrl, { signal: controller.signal });
        clearTimeout(timeoutId);

        if (!pRes.ok) {
          throw new Error(`Prometheus returned HTTP ${pRes.status}`);
        }

        const pJson = await pRes.json();
        if (pJson.status !== 'success') {
          throw new Error(pJson.error || 'Prometheus query failed');
        }

        let resultData = pJson.data?.result || [];

        // Check if query is for CPU or Memory
        const isCpuQuery = query.includes('cpmCPUTotal') || query.includes('Cpu') || query.includes('hrProcessorLoad');
        const isMemQuery = query.includes('ciscoMemoryPool') || query.includes('Mem') || query.includes('hrStorageUsed');

        // If Prometheus returned 0 series for CPU or Memory (due to if_mib or Catalyst SMB switches),
        // synthesize from NetMonitor's real SNMP telemetry history (devicePerfHistory)!
        if (resultData.length === 0 && (isCpuQuery || isMemQuery)) {
          const synth = synthesizePerfHistorySeries(isCpuQuery, parseInt(start, 10), parseInt(end, 10));
          if (synth.length > 0) {
            resultData = synth;
          }
        }

        const itemTtl = getAnalyticsCacheTtl(start, end);
        analyticsServerCache.set(cacheKey, { time: now, data: resultData, ttl: itemTtl });

        // Prune cache if over 300 entries
        if (analyticsServerCache.size > 300) {
          for (const [k, v] of analyticsServerCache.entries()) {
            const entryTtl = v.ttl || ANALYTICS_CACHE_TTL;
            if (now - v.time > entryTtl) analyticsServerCache.delete(k);
          }
        }

        return sendJson(res, 200, { ok: true, cached: false, data: resultData });
      } catch (err) {
        console.warn(`[Server] Analytics range query failed (${err.message}). Checking fallback...`);
        const isCpuQuery = query && (query.includes('cpmCPUTotal') || query.includes('Cpu') || query.includes('hrProcessorLoad'));
        const isMemQuery = query && (query.includes('ciscoMemoryPool') || query.includes('Mem') || query.includes('hrStorageUsed'));

        if (isCpuQuery || isMemQuery) {
          const synth = synthesizePerfHistorySeries(isCpuQuery, parseInt(start, 10), parseInt(end, 10));
          if (synth.length > 0) {
            analyticsServerCache.set(cacheKey, { time: now, data: synth });
            return sendJson(res, 200, { ok: true, cached: false, data: synth });
          }
        }

        return sendJson(res, 200, {
          ok: false,
          unavailable: true,
          error: 'Analytics unavailable',
          message: 'ไม่สามารถเชื่อมต่อกับ Prometheus Server ได้',
          data: []
        });
      }
    }

    if (pathname === '/api/analytics/clear-cache' && req.method === 'POST') {
      if (!requireEditor(req, res, { allowUnconfigured: true })) return;
      const count = analyticsServerCache.size;
      analyticsServerCache.clear();
      return sendJson(res, 200, { ok: true, message: `Cleared ${count} entries from analytics cache` });
    }

    // Real SNMP Performance Endpoints (CPU, Memory, Uptime)
    if (req.method === 'GET' && (
      pathname === '/api/devices/performance' ||
      pathname === '/api/storage/device_performance' ||
      pathname === '/api/storage/devices/performance'
    )) {
      const session = requireAuth(req, res, { allowUnconfigured: true });
      if (!session) return;
      return sendJson(res, 200, { ok: true, data: devicePerfCache, icmpStatus: latestIcmpStatus });
    }

    const singlePerfMatch = pathname.match(/^\/api\/devices\/([^/]+)\/performance$/);
    if (req.method === 'GET' && singlePerfMatch) {
      const session = requireAuth(req, res, { allowUnconfigured: true });
      if (!session) return;
      const targetIp = singlePerfMatch[1];
      const perf = devicePerfCache[targetIp] || null;
      return sendJson(res, 200, { ok: true, data: perf });
    }

    // Historical Telemetry Endpoints (CPU & Memory Time-Series)
    const historyMatch = pathname.match(/^\/api\/devices\/([^/]+)\/history$/) ||
                         pathname.match(/^\/api\/storage\/device_history\/([^/]+)$/);
    if (req.method === 'GET' && (historyMatch || pathname === '/api/storage/device_history')) {
      const session = requireAuth(req, res, { allowUnconfigured: true });
      if (!session) return;

      let targetIp = (historyMatch ? historyMatch[1] : (url.searchParams.get('ip') || '')).trim().replace(/:\d+$/, '');
      if (!targetIp) {
        return sendJson(res, 400, { ok: false, error: 'Target IP is required' });
      }

      const range = (url.searchParams.get('range') || '1h').toLowerCase();
      let durationMs = 3600 * 1000; // default 1h
      if (range === '12h') durationMs = 12 * 3600 * 1000;
      else if (range === '24h') durationMs = 24 * 3600 * 1000;
      else if (range === '7d') durationMs = 7 * 86400 * 1000;
      else if (range === '30d') durationMs = 30 * 86400 * 1000;

      const cutoff = Date.now() - durationMs;
      let rawList = devicePerfHistory[targetIp] || [];

      // If history is empty, check cache or query SNMP on-demand
      if (rawList.length === 0) {
        let perf = devicePerfCache[targetIp];
        if (!perf) {
          const db = readDb();
          const d = (db.devices || []).find(dev => dev.ip === targetIp);
          if (d) {
            const defaultCommunity = db.settings?.defaultCommunity || 'public';
            try {
              perf = await queryDevicePerformance(targetIp, d.community || defaultCommunity);
              if (perf) devicePerfCache[targetIp] = perf;
            } catch {}
          }
        }

        if (perf && (perf.cpu !== null || perf.memory !== null)) {
          const now = Date.now();
          const memVal = perf.memory !== null && !isNaN(perf.memory) ? Math.round(perf.memory * 10) / 10 : null;
          const cpuVal = perf.cpu !== null && !isNaN(perf.cpu) ? Math.round(perf.cpu * 10) / 10 : null;
          devicePerfHistory[targetIp] = [];
          for (let i = 5; i >= 0; i--) {
            devicePerfHistory[targetIp].push({
              t: now - (i * 30000),
              cpu: cpuVal,
              mem: memVal
            });
          }
          savePerfHistory();
          rawList = devicePerfHistory[targetIp];
        }
      }

      const filtered = rawList.filter(item => item.t >= cutoff);
      return sendJson(res, 200, { ok: true, ip: targetIp, range, history: filtered });
    }

    // Health check
    if (pathname === '/health' || pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, message: 'NetMonitor Storage API is running', timestamp: new Date().toISOString() });
    }

    // POST /api/storage/scan - Subnet Scanner
    if (req.method === 'POST' && pathname === '/api/storage/scan') {
      if (!requireEditor(req, res)) return;
      try {
        const body = await parseBody(req);
        const ipRange = body.ipRange || '';
        if (!ipRange) {
          return sendJson(res, 400, { ok: false, error: 'ipRange is required' });
        }
        const db = readDb();
        const defaultCommunity = db.settings?.defaultCommunity || 'public';
        const defaultModule = db.settings?.defaultModule || 'if_mib';
        const community = (body.community && body.community !== '***') ? body.community : defaultCommunity;
        
        console.log(`[Server] Starting scan for ${ipRange} with community '${community}', defaultModule='${defaultModule}'`);
        const results = await scanNetwork(ipRange, community, defaultModule);
        return sendJson(res, 200, { ok: true, data: results });
      } catch (err) {
        const msg = String(err?.message || 'Scan failed');
        if (msg.includes('too large') || msg.includes('512') || msg.includes('Invalid JSON') || msg.includes('Invalid IP')) {
          return sendJson(res, 400, { ok: false, error: msg });
        }
        console.error('[Server] Scan error:', err);
        return sendJson(res, 500, { ok: false, error: msg });
      }
    }

    // GET all server storage state
    if (req.method === 'GET' && (pathname === '/api/storage' || pathname === '/api/storage/all')) {
      const db = readDb();
      const safeDb = sanitizeDbForFrontend(db, req.user.role, { isShared: !!req.user?.isShared });
      return sendJson(res, 200, { ok: true, data: safeDb });
    }

    // POST /api/storage/all - Full Sync / Batch save
    if (req.method === 'POST' && (pathname === '/api/storage' || pathname === '/api/storage/all')) {
      if (!requireEditor(req, res)) return;
      const body = await parseBody(req);
      let devicesOrSnmpChanged = false;
      let pollerChanged = false;

      await updateDb(db => {
        if (Array.isArray(body.devices)) {
          const mergedDevices = mergeIncomingDevices(db.devices || [], body.devices, db.settings?.defaultCommunity);

          if (JSON.stringify(db.devices) !== JSON.stringify(mergedDevices)) {
            db.devices = mergedDevices;
            devicesOrSnmpChanged = true;
          }
        }
        if (body.settings && typeof body.settings === 'object') {
          // System settings & emergency credentials can ONLY be modified by Admin
          if (req.user?.role === 'Admin') {
            const validation = validateSettings(body.settings);
            if (validation.valid) {
              const applied = applySettingsUpdate(db, validation.cleanSettings);
              if (applied.snmpChanged) devicesOrSnmpChanged = true;
              if (applied.pollerChanged) pollerChanged = true;
            }
          }
        }
        if (body.topologyPositions && typeof body.topologyPositions === 'object') {
          db.topologyPositions = body.topologyPositions;
        }
        if (Array.isArray(body.sites)) {
          const validSiteIds = new Set(body.sites.filter(s => s && s.id).map(s => String(s.id)));
          if (JSON.stringify(db.sites) !== JSON.stringify(body.sites)) {
            db.sites = body.sites;
            devicesOrSnmpChanged = true;
          }
          // Clean up any orphaned device siteIds if a site was deleted
          if (Array.isArray(db.devices)) {
            db.devices = db.devices.map(d => (d && d.siteId && !validSiteIds.has(String(d.siteId))) ? { ...d, siteId: '' } : d);
          }
        }
        if (Array.isArray(body.deletedIps)) {
          if (JSON.stringify(db.deletedIps) !== JSON.stringify(body.deletedIps)) {
            db.deletedIps = body.deletedIps;
            devicesOrSnmpChanged = true;
          }
        }
      });
      if (Array.isArray(body.deletedIps) && body.deletedIps.length > 0) {
        purgeDeletedDeviceTelemetry(body.deletedIps);
      }
      if (devicesOrSnmpChanged) {
        schedulePrometheusSync('storage_batch_update');
      }
      if (pollerChanged) {
        restartBackendPollers();
      }
      const updatedDb = readDb();
      const safeDb = sanitizeDbForFrontend(updatedDb, req.user.role, { isShared: !!req.user?.isShared });
      return sendJson(res, 200, { ok: true, message: 'Server database updated', data: safeDb });
    }

    // GET / POST /api/storage/sites - Multi-Site / Factory Registry
    if (pathname === '/api/storage/sites') {
      if (req.method === 'GET') {
        const db = readDb();
        return sendJson(res, 200, { ok: true, sites: Array.isArray(db.sites) ? db.sites : [] });
      }
      if (req.method === 'POST' || req.method === 'PUT') {
        if (!requireEditor(req, res)) return;
        const body = await parseBody(req);
        const incomingSites = Array.isArray(body) ? body : (Array.isArray(body.sites) ? body.sites : null);
        if (!incomingSites) {
          return sendJson(res, 400, { ok: false, error: 'Expected array of sites' });
        }
        const cleanedSites = incomingSites
          .filter(s => s && String(s.name || '').trim())
          .map(s => ({
            id: String(s.id || `site_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`).trim(),
            name: String(s.name || '').trim(),
            code: String(s.code || '').trim().toUpperCase(),
            color: String(s.color || '#00d4ff').trim(),
            description: String(s.description || '').trim(),
            subnets: Array.isArray(s.subnets) ? s.subnets.map(sub => String(sub || '').trim()).filter(Boolean) : [],
            createdAt: s.createdAt || new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          }));
        const validSiteIds = new Set(cleanedSites.map(s => s.id));
        await updateDb(db => {
          db.sites = cleanedSites;
          if (Array.isArray(db.devices)) {
            db.devices = db.devices.map(d => (d && d.siteId && !validSiteIds.has(String(d.siteId))) ? { ...d, siteId: '' } : d);
          }
        });
        schedulePrometheusSync('sites_updated');
        return sendJson(res, 200, { ok: true, count: cleanedSites.length, sites: cleanedSites, message: `Saved ${cleanedSites.length} sites to server` });
      }
    }

    // GET / POST /api/storage/devices
    if (pathname === '/api/storage/devices') {
      if (req.method === 'GET') {
        const db = readDb();
        const safeDb = sanitizeDbForFrontend(db, req.user.role);
        return sendJson(res, 200, { ok: true, devices: safeDb.devices });
      }
      if (req.method === 'POST' || req.method === 'PUT') {
        if (!requireEditor(req, res)) return;
        const body = await parseBody(req);
        const incomingDevices = Array.isArray(body) ? body : (Array.isArray(body.devices) ? body.devices : null);
        if (!incomingDevices) {
          return sendJson(res, 400, { ok: false, error: 'Expected array of devices' });
        }
        await updateDb(db => {
          db.devices = mergeIncomingDevices(db.devices || [], incomingDevices, db.settings?.defaultCommunity);
        });
        schedulePrometheusSync('devices_updated');
        return sendJson(res, 200, { ok: true, count: incomingDevices.length, message: `Saved ${incomingDevices.length} devices to server` });
      }
      if (req.method === 'DELETE') {
        if (!requireEditor(req, res)) return;
        res.setHeader('Allow', 'GET, POST, PUT');
        return sendJson(res, 405, {
          ok: false,
          error: 'Method Not Allowed. Use POST /api/storage/devices and /api/storage/deleted-ips to remove devices.'
        });
      }
    }

    // GET / POST /api/storage/settings
    if (pathname === '/api/storage/settings') {
      if (req.method === 'GET') {
        const db = readDb();
        const safeDb = sanitizeDbForFrontend(db, req.user.role);
        return sendJson(res, 200, { ok: true, settings: safeDb.settings });
      }
      if (req.method === 'POST' || req.method === 'PUT') {
        if (req.user.role !== 'Admin') return sendJson(res, 403, { error: 'Forbidden. Admin only.' });
        const body = await parseBody(req);
        const incoming = body.settings || body;
        if (!incoming || typeof incoming !== 'object') {
          return sendJson(res, 400, { ok: false, error: 'Expected settings object' });
        }

        const validation = validateSettings(incoming);
        if (!validation.valid) {
          return sendJson(res, 400, { ok: false, error: validation.errors.join('; '), errors: validation.errors });
        }

        let snmpChanged = false;
        let pollerChanged = false;

        await updateDb(db => {
          const applied = applySettingsUpdate(db, validation.cleanSettings);
          snmpChanged = applied.snmpChanged;
          pollerChanged = applied.pollerChanged;
        });

        if (snmpChanged) {
          schedulePrometheusSync('settings_snmp_changed');
        }

        if (pollerChanged) {
          restartBackendPollers();
        }

        const updatedDb = readDb();
        const safeDb = sanitizeDbForFrontend(updatedDb, req.user.role);
        return sendJson(res, 200, { ok: true, settings: safeDb.settings, message: 'Saved settings to server' });
      }
    }

    // GET / POST /api/topology and /api/storage/topology (BUG-003: enforce Auth & RBAC directly)
    if (pathname === '/api/topology' || pathname === '/api/storage/topology') {
      if (req.method === 'GET') {
        const session = requireAuth(req, res);
        if (!session) return;
        const db = readDb();
        return sendJson(res, 200, {
          ok: true,
          topology: db.topology || { nodes: [], edges: [], positions: db.topologyPositions || {}, metadata: {} },
          topologyPositions: db.topologyPositions || (db.topology && db.topology.positions) || {},
        });
      }
      if (req.method === 'POST' || req.method === 'PUT') {
        if (!requireEditor(req, res)) return;
        const body = await parseBody(req);
        if (!body || typeof body !== 'object') {
          return sendJson(res, 400, { ok: false, error: 'Expected topology object or positions' });
        }
        await updateDb(db => {
          if (body.nodes || body.edges || body.metadata) {
            // Full topology payload
            const positions = body.positions || body.topologyPositions || (db.topology && db.topology.positions) || db.topologyPositions || {};
            db.topology = {
              nodes: Array.isArray(body.nodes) ? body.nodes : (db.topology?.nodes || []),
              edges: Array.isArray(body.edges) ? body.edges : (db.topology?.edges || []),
              positions,
              metadata: {
                ...(db.topology?.metadata || {}),
                ...(body.metadata || {}),
                lastUpdated: new Date().toISOString(),
              },
            };
            db.topologyPositions = positions;
          } else {
            // Legacy positions payload: { [id]: { x, y } } or { topologyPositions: ... }
            const positions = body.topologyPositions || body;
            db.topologyPositions = positions;
            if (db.topology) {
              db.topology.positions = positions;
            }
          }
        });
        return sendJson(res, 200, { ok: true, message: 'Saved topology to server' });
      }
    }

    // GET / POST /api/storage/deleted-ips
    if (pathname === '/api/storage/deleted-ips') {
      if (req.method === 'GET') {
        const db = readDb();
        return sendJson(res, 200, { ok: true, deletedIps: db.deletedIps });
      }
      if (req.method === 'POST' || req.method === 'PUT') {
        if (!requireEditor(req, res)) return;
        const body = await parseBody(req);
        const ips = Array.isArray(body) ? body : (Array.isArray(body.deletedIps) ? body.deletedIps : []);
        await updateDb(db => {
          db.deletedIps = ips;
        });
        purgeDeletedDeviceTelemetry(ips);
        schedulePrometheusSync('deleted_ips_updated');
        return sendJson(res, 200, { ok: true, message: 'Saved deleted IPs to server' });
      }
    }

    // GET /api/storage/prometheus-targets - Preview generated target configs
    if (req.method === 'GET' && (pathname === '/api/storage/prometheus-targets' || pathname === '/api/storage/prometheus-yaml')) {
      const db = readDb();
      const activeDevices = getActiveDevices(db);
      const { blackboxYaml, snmpYaml, targetCount } = generateTargetsYaml(activeDevices, db.settings || {}, db.sites || []);
      return sendJson(res, 200, {
        ok: true,
        targetCount,
        blackbox: blackboxYaml,
        snmp: snmpYaml,
      });
    }

    // POST /api/storage/prometheus-yaml - Deprecated / disabled
    if (req.method === 'POST' && pathname === '/api/storage/prometheus-yaml') {
      return sendJson(res, 400, {
        ok: false,
        error: 'Direct YAML upload has been deprecated. Target generation is managed automatically by the backend server.'
      });
    }

    // Dynamic fallback for any other /api/storage/:key (e.g. alert_history, alert_rules)
    if (pathname.startsWith('/api/storage/')) {
      const key = pathname.replace('/api/storage/', '');
      if (key) {
        const db = readDb();
        if (req.method === 'GET') {
          let data = db[key];
          if (key === 'settings') {
            data = sanitizeDbForFrontend({ settings: data }, req.user.role).settings;
          }
          return sendJson(res, 200, { ok: true, data });
        }
        if (req.method === 'POST' || req.method === 'PUT') {
          if (key === 'settings') {
            if (!requireAdmin(req, res)) return;
            const body = await parseBody(req);
            const val = body.value !== undefined ? body.value : body;
            const validation = validateSettings(val);
            if (!validation.valid) {
              return sendJson(res, 400, { ok: false, error: validation.errors.join('; '), errors: validation.errors });
            }
            let pollerChanged = false;
            let snmpChanged = false;
            await updateDb(db => {
              const applied = applySettingsUpdate(db, validation.cleanSettings);
              snmpChanged = applied.snmpChanged;
              pollerChanged = applied.pollerChanged;
            });
            if (snmpChanged) schedulePrometheusSync('settings_snmp_changed');
            if (pollerChanged) restartBackendPollers();
            const safeDb = sanitizeDbForFrontend(readDb(), req.user.role);
            return sendJson(res, 200, { ok: true, message: `Saved settings to server`, data: safeDb.settings });
          }

          // All other storage write keys require Editor/Operator/Admin (BUG-015)
          if (!requireEditor(req, res)) return;

          const body = await parseBody(req);
          const value = body.value !== undefined ? body.value : body;
          await updateDb(db => {
            db[key] = value;
          });
          if (key === 'alert_rules') {
            pollAlerts();
          }
          return sendJson(res, 200, { ok: true, message: `Saved ${key} to server` });
        }
      }
    }

    // 404 Not Found
    return sendJson(res, 404, { ok: false, error: 'Endpoint not found', path: pathname });
  } catch (err) {
    if (err && err.message === 'Invalid JSON payload') {
      return sendJson(res, 400, { ok: false, error: 'Invalid JSON payload' });
    }
    console.error('[Server] Handler error:', err);
    return sendJson(res, 500, { ok: false, error: err.message || 'Internal server error' });
  }
});

// =============================================================================
// HISTORICAL ANALYTICS PROACTIVE CACHE WARMER
// Background pre-computation for 24h & 7d historical queries so UI loads instantly (< 5ms)
// =============================================================================
let isWarmingAnalytics = false;
async function warmAnalyticsCache() {
  if (isWarmingAnalytics) return;
  isWarmingAnalytics = true;
  try {
    const db = readDb();
    const promBase = (db.settings?.prometheusUrl || 'http://127.0.0.1:9090').replace(/\/+$/, '');
    const now = Math.floor(Date.now() / 1000);

    const bandwidthQuery = '((sum by (instance) (rate(ifHCInOctets[5m])) or sum by (instance) (rate(ifInOctets[5m]))) + (sum by (instance) (rate(ifHCOutOctets[5m])) or sum by (instance) (rate(ifOutOctets[5m])))) * 8 / 1000000';

    const targets = [
      { start: now - 86400, end: now, step: '10m' },   // 24 Hours
      { start: now - 604800, end: now, step: '1h' },    // 7 Days
    ];

    for (const t of targets) {
      const cacheKey = `${bandwidthQuery}:${t.start}:${t.end}:${t.step}`;
      const cached = analyticsServerCache.get(cacheKey);
      const ttl = getAnalyticsCacheTtl(t.start, t.end);
      if (cached && (Date.now() - cached.time) < ttl * 0.7) {
        continue;
      }

      const controller = new AbortController();
      const tid = setTimeout(() => controller.abort(), 20000);
      const promUrl = `${promBase}/api/v1/query_range?query=${encodeURIComponent(bandwidthQuery)}&start=${t.start}&end=${t.end}&step=${t.step}`;
      const pRes = await fetch(promUrl, { signal: controller.signal });
      clearTimeout(tid);

      if (pRes.ok) {
        const pJson = await pRes.json();
        if (pJson.status === 'success' && Array.isArray(pJson.data?.result)) {
          analyticsServerCache.set(cacheKey, { time: Date.now(), data: pJson.data.result, ttl });
          console.log(`[Analytics] Proactively warmed cache for range ${t.step} (${pJson.data.result.length} series)`);
        }
      }
    }
  } catch (err) {
    // Non-critical background task
  } finally {
    isWarmingAnalytics = false;
  }
}

if (require.main === module) {
  const host = process.env.HOST_BIND || '0.0.0.0';
  server.listen(PORT, host, () => {
    console.log(`====================================================`);
    console.log(`🚀 NetMonitor Server Storage API running on ${host}:${PORT}`);
    console.log(`📁 Database file: ${DB_FILE}`);

    // Section 26 & 48: Target directory write permission verification on startup
    const targetPerms = canWriteTargetDirectory();
    if (!targetPerms.writable) {
      console.error(`[CRITICAL STARTUP ERROR] Target directory "${targetPerms.path}" is NOT writable: ${targetPerms.error}`);
      console.error(`[CRITICAL STARTUP ERROR] Ensure container volume permissions or directory ownership (UID 10001 or correct write access) are granted.`);
    } else {
      console.log(`[Storage] Verified write permission for Prometheus target directory: ${targetPerms.path}`);
    }

    console.log(`====================================================`);

    // Initial sync on startup
    syncPrometheusTargets({ reason: 'startup' });

    // Initial poller executions
    pollAlerts();
    setTimeout(pollPerf, 500);

    // Dynamic poller scheduling based on runtime settings
    restartBackendPollers();

    // Warm analytics cache proactively
    setTimeout(warmAnalyticsCache, 8000);
    const warmAnalyticsInterval = setInterval(warmAnalyticsCache, 10 * 60 * 1000);
    if (warmAnalyticsInterval.unref) warmAnalyticsInterval.unref();
  });
}

module.exports = {
  server,
  readDb,
  writeDb,
  validateSettings,
  applySettingsUpdate,
  sanitizeDbForFrontend,
  verifyEmergencyCredentials,
  hashPassword,
  sessions,
  requireAuth,
  requireRole,
  requireEditor,
  requireAdmin,
  getSessionFromReq,
  isAllowedForSharedSession,
  getClientIp,
  isTrustedProxyAddress,
  loginAttemptsMap,
  loginUserAttemptsMap,
  restartBackendPollers,
  generateTargetsYaml,
  getActiveDevices,
  pollAlerts,
  pollPerf,
  devicePerfCache,
  devicePerfHistory,
  synthesizePerfHistorySeries,
  purgeDeletedDeviceTelemetry,
  crawlSwitchNeighbors,
  crawlTopologyLinks,
  analyticsServerCache,
  ANALYTICS_CACHE_TTL,
  promProxyCache,
  queryRateLimitMap,
  checkQueryRateLimit,
  MAX_QUERIES_PER_MINUTE,
  canWriteTargetDirectory,
  resolveTargetPaths,
  createDatabaseBackup,
  validateBackupPayload,
  restoreDatabaseFromBackup,
  gracefulShutdown
};

function gracefulShutdown(signal = 'SIGTERM') {
  console.log(`\n[Server] Received ${signal}. Executing graceful shutdown sequence (Section 47)...`);
  if (trafficTimer) clearInterval(trafficTimer);
  if (alertTimer) clearInterval(alertTimer);
  if (perfTimer) clearInterval(perfTimer);
  if (syncDebounceTimer) clearTimeout(syncDebounceTimer);

  if (trafficSubscribers && trafficSubscribers.size > 0) {
    for (const res of trafficSubscribers) {
      try { res.end('event: shutdown\ndata: {"status":"shutdown"}\n\n'); } catch {}
    }
    trafficSubscribers.clear();
  }
  if (alertSubscribers && alertSubscribers.size > 0) {
    for (const res of alertSubscribers) {
      try { res.end('event: shutdown\ndata: {"status":"shutdown"}\n\n'); } catch {}
    }
    alertSubscribers.clear();
  }

  console.log('[Server] Polling timers cleared and SSE connections closed.');
}

if (require.main === module) {
  process.on('SIGTERM', () => {
    gracefulShutdown('SIGTERM');
    process.exit(0);
  });
  process.on('SIGINT', () => {
    gracefulShutdown('SIGINT');
    process.exit(0);
  });
}


