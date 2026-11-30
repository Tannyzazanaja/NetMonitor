/**
 * server/services/backup.js
 * Database Backup and Atomic Restore Service
 *
 * Implements Section 49 (Phase 49) of Master Development Prompt:
 * - Preserves atomic JSON database architecture
 * - Generates clean, reproducible backups without transient cache or session state
 * - Schema validation before atomic database restoration
 */

const crypto = require('crypto');

function createDatabaseBackup(db, metadata = {}) {
  if (!db || typeof db !== 'object') {
    throw new Error('Invalid database object provided for backup');
  }

  const cleanDevices = Array.isArray(db.devices) ? JSON.parse(JSON.stringify(db.devices)) : [];
  const cleanSites = Array.isArray(db.sites) ? JSON.parse(JSON.stringify(db.sites)) : [];
  const cleanSettings = db.settings ? JSON.parse(JSON.stringify(db.settings)) : {};
  // Never export plaintext break-glass emergency password in backups (BUG-002)
  delete cleanSettings.emergencyPassword;
  const cleanTopology = db.topology ? JSON.parse(JSON.stringify(db.topology)) : { nodes: [], edges: [], positions: {} };
  const cleanAlerts = Array.isArray(db.alerts) ? JSON.parse(JSON.stringify(db.alerts)) : [];
  const cleanAlertRules = db.alert_rules ? JSON.parse(JSON.stringify(db.alert_rules)) : undefined;
  const cleanDeletedIps = Array.isArray(db.deletedIps) ? [...db.deletedIps] : [];

  // Exclude transient runtime states
  const backupData = {
    schemaVersion: '1.1.0',
    exportTimestamp: new Date().toISOString(),
    metadata: {
      generator: 'NetMonitor Enterprise V1.1',
      ...metadata
    },
    data: {
      devices: cleanDevices,
      sites: cleanSites,
      settings: cleanSettings,
      topology: cleanTopology,
      alerts: cleanAlerts,
      ...(cleanAlertRules !== undefined ? { alert_rules: cleanAlertRules } : {}),
      deletedIps: cleanDeletedIps
    }
  };

  const payloadString = JSON.stringify(backupData.data);
  backupData.checksum = crypto.createHash('sha256').update(payloadString).digest('hex');

  return backupData;
}

function validateBackupPayload(backupPayload) {
  if (!backupPayload || typeof backupPayload !== 'object') {
    return { valid: false, error: 'Backup payload must be a valid JSON object' };
  }

  const data = backupPayload.data || backupPayload;

  if (!Array.isArray(data.devices)) {
    return { valid: false, error: "Invalid backup format: 'devices' must be an array" };
  }

  if (!data.settings || typeof data.settings !== 'object') {
    return { valid: false, error: "Invalid backup format: 'settings' must be an object" };
  }

  // Validate checksum if provided
  if (backupPayload.checksum && backupPayload.data) {
    const computed = crypto.createHash('sha256').update(JSON.stringify(backupPayload.data)).digest('hex');
    if (computed !== backupPayload.checksum) {
      return { valid: false, error: 'Backup checksum mismatch: data may be corrupted or modified' };
    }
  }

  return { valid: true, cleanData: data };
}

function restoreDatabaseFromBackup(backupPayload, existingDb = {}) {
  const validation = validateBackupPayload(backupPayload);
  if (!validation.valid) {
    throw new Error(`Backup restoration rejected: ${validation.error}`);
  }

  const restored = validation.cleanData;
  const mergedSettings = {
    ...(existingDb.settings || {}),
    ...(restored.settings || {})
  };
  // Migrate or strip any legacy plaintext emergencyPassword during restore (BUG-002)
  if (typeof mergedSettings.emergencyPassword === 'string' && mergedSettings.emergencyPassword.trim()) {
    if (!mergedSettings.emergencyPasswordHash || !mergedSettings.emergencyPasswordSalt) {
      const salt = crypto.randomBytes(16).toString('hex');
      mergedSettings.emergencyPasswordSalt = salt;
      mergedSettings.emergencyPasswordHash = crypto
        .pbkdf2Sync(mergedSettings.emergencyPassword.trim(), salt, 100000, 64, 'sha512')
        .toString('hex');
    }
  }
  delete mergedSettings.emergencyPassword;

  return {
    devices: restored.devices || [],
    sites: Array.isArray(restored.sites) ? restored.sites : (Array.isArray(existingDb.sites) ? existingDb.sites : []),
    settings: mergedSettings,
    topology: restored.topology || { nodes: [], edges: [], positions: {} },
    topologyPositions: restored.topology?.positions || existingDb.topologyPositions || {},
    alerts: restored.alerts || [],
    alert_rules: restored.alert_rules !== undefined ? restored.alert_rules : existingDb.alert_rules,
    deletedIps: restored.deletedIps || []
  };
}

module.exports = {
  createDatabaseBackup,
  validateBackupPayload,
  restoreDatabaseFromBackup
};
