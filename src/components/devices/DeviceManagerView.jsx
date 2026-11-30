import React, { useState, useMemo, useEffect } from 'react';
import {
  Server,
  PlusCircle,
  Search,
  Copy,
  ExternalLink,
  Edit2,
  Trash2,
  Network,
  Building2,
  Layers,
  Check,
  X,
  FileCode2,
} from 'lucide-react';
import { useDevices } from '../../context/DeviceContext';
import { useToast } from '../../context/ToastContext';
import { useAuth } from '../../context/AuthContext';
import { copyToClipboard } from '../../utils/clipboard';
import { ScannerModal } from '../discovery/ScannerModal';
import { AllSwitchesTab } from './AllSwitchesTab';
import { SiteBadge } from './SiteBadge';
import { UNASSIGNED_SITE_ID, isSwitchDevice, resolveDeviceCategory } from '../../services/siteUtils';

export function DeviceManagerView({ onOpenAddDevice, onOpenEditDevice, onOpenExportYaml, onOpenSiteSettings }) {
  const {
    filteredDevices,
    scopedDevices,
    devices,
    sites,
    selectedSiteId,
    setSelectedSiteId,
    bulkAssignSite,
    deleteDevice,
    searchQuery,
    setSearchQuery,
    categoryFilter,
    setCategoryFilter,
    typeFilter,
    setTypeFilter,
  } = useDevices();

  const { canEdit } = useAuth();
  const { showToast } = useToast();
  const [activeSubTab, setActiveSubTab] = useState('inventory'); // 'inventory' | 'all_switches'
  const [isScannerOpen, setIsScannerOpen] = useState(false);

  // Bulk Site Assignment State
  const [selectedIps, setSelectedIps] = useState(() => new Set());
  const [bulkTargetSiteId, setBulkTargetSiteId] = useState('');

  // Prune selected IPs if they leave the filtered view
  useEffect(() => {
    const visibleSet = new Set(filteredDevices.map((d) => d.ip));
    setSelectedIps((prev) => {
      let changed = false;
      const next = new Set();
      prev.forEach((ip) => {
        if (visibleSet.has(ip)) next.add(ip);
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [filteredDevices]);

  const switchStats = useMemo(() => {
    const switches = devices.filter(isSwitchDevice);
    const offline = switches.filter((s) => s.status === 'offline').length;
    return { total: switches.length, online: switches.length - offline, offline };
  }, [devices]);

  const toggleSelectIp = (ip) => {
    setSelectedIps((prev) => {
      const next = new Set(prev);
      if (next.has(ip)) next.delete(ip);
      else next.add(ip);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (filteredDevices.length === 0) return;
    if (selectedIps.size === filteredDevices.length) {
      setSelectedIps(new Set());
    } else {
      setSelectedIps(new Set(filteredDevices.map((d) => d.ip)));
    }
  };

  const handleBulkAssign = () => {
    if (!canEdit || selectedIps.size === 0) return;
    bulkAssignSite(Array.from(selectedIps), bulkTargetSiteId);
    setSelectedIps(new Set());
  };

  const handleCopyIp = async (text) => {
    if (!text) return;
    const ok = await copyToClipboard(text);
    if (ok) {
      showToast('success', 'คัดลอก IP สำเร็จ', `คัดลอก ${text} ไปยัง Clipboard แล้ว`);
    } else {
      showToast('error', 'คัดลอกไม่สำเร็จ', 'เบราว์เซอร์ไม่อนุญาตให้เข้าถึง Clipboard');
    }
  };

  const handleDeleteConfirm = (ip, name) => {
    if (!canEdit) {
      showToast('error', 'สิทธิ์ไม่เพียงพอ', 'เฉพาะผู้ใช้ระดับ Editor หรือ Admin เท่านั้นที่สามารถลบอุปกรณ์ได้');
      return;
    }
    if (window.confirm(`คุณแน่ใจหรือไม่ว่าต้องการลบอุปกรณ์ "${name || ip}" (${ip}) ออกจากระบบ?`)) {
      deleteDevice(ip);
    }
  };

  // Mutually exclusive category counts: Network Infra + Servers + Endpoints === Total (BUG-LIVE-003)
  const categoryCounts = useMemo(() => {
    let network = 0;
    let server = 0;
    let endpoint = 0;
    scopedDevices.forEach((d) => {
      const cat = resolveDeviceCategory(d);
      if (cat === 'network') network += 1;
      else if (cat === 'server') server += 1;
      else endpoint += 1;
    });
    return { network, server, endpoint };
  }, [scopedDevices]);

  const categories = [
    { id: 'all', label: `ทั้งหมด (${scopedDevices.length})` },
    { id: 'network', label: `Network Infra (${categoryCounts.network})` },
    { id: 'server', label: `Servers (${categoryCounts.server})` },
    { id: 'endpoint', label: `Endpoints (${categoryCounts.endpoint})` },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* 1. Header Toolbar + Sub-Tabs */}
      <div
        className="panel"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          padding: '16px 20px',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 16,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <div
              style={{
                width: 40,
                height: 40,
                borderRadius: 'var(--radius)',
                background: 'rgba(0, 212, 255, 0.15)',
                border: '1px solid rgba(0, 212, 255, 0.4)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Server size={22} color="var(--primary)" />
            </div>
            <div>
              <div style={{ fontFamily: 'var(--font-heading)', fontSize: 17, fontWeight: 800, color: 'var(--text-primary)' }}>
                จัดการรายการอุปกรณ์ (Device Manager)
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                จัดการอุปกรณ์แยกตาม Site งาน / โรงงาน, ตั้งค่า SNMP และตรวจสอบรวม Switch ทุกโรงงานในหน้าเดียว
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {canEdit && onOpenSiteSettings && (
              <button
                type="button"
                onClick={onOpenSiteSettings}
                className="btn btn-secondary"
                style={{ fontSize: 12, padding: '7px 14px' }}
                title="เพิ่ม/แก้ไขรายชื่อ Site งาน / โรงงาน ในหน้า Settings"
              >
                <Building2 size={14} color="var(--primary)" />
                <span>จัดการ Site (Settings)</span>
              </button>
            )}
            {canEdit && onOpenExportYaml && (
              <button
                type="button"
                onClick={onOpenExportYaml}
                className="btn btn-secondary"
                style={{ fontSize: 12, padding: '7px 14px' }}
                title="ดูและส่งออกไฟล์ Prometheus Targets YAML"
              >
                <FileCode2 size={14} color="var(--cyan)" />
                <span>Export YAML</span>
              </button>
            )}
            {canEdit && (
              <>
                <button
                  onClick={() => setIsScannerOpen(true)}
                  className="btn btn-secondary"
                  style={{ fontSize: 12, padding: '7px 14px', borderColor: 'var(--green)', color: 'var(--green)' }}
                  title="ค้นหาอุปกรณ์อัตโนมัติในวงแลน"
                >
                  <Search size={14} />
                  <span>Network Scanner</span>
                </button>
                <button
                  onClick={onOpenAddDevice}
                  className="btn btn-primary"
                  style={{ fontSize: 12, padding: '7px 16px' }}
                >
                  <PlusCircle size={14} />
                  <span>เพิ่มอุปกรณ์ (Add Device)</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Sub-Tab Bar inside Device Manager (Responsive wrap on 390px mobile — BUG-018) */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            paddingTop: 12,
            borderTop: '1px solid var(--border)',
            maxWidth: '100%',
          }}
        >
          <button
            type="button"
            onClick={() => setActiveSubTab('inventory')}
            className={`btn ${activeSubTab === 'inventory' ? 'btn-primary' : 'btn-secondary'}`}
            style={{ fontSize: 12, padding: '7px 14px', whiteSpace: 'normal', maxWidth: '100%', textAlign: 'left' }}
          >
            <Layers size={14} style={{ flexShrink: 0 }} />
            <span>รายการอุปกรณ์ทั้งหมด (Inventory)</span>
            <span
              style={{
                fontSize: 10,
                fontWeight: 800,
                padding: '1px 7px',
                borderRadius: 999,
                background: activeSubTab === 'inventory' ? 'rgba(6, 9, 19, 0.25)' : 'rgba(255, 255, 255, 0.08)',
                marginLeft: 4,
                flexShrink: 0,
              }}
            >
              {devices.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveSubTab('all_switches')}
            className={`btn ${activeSubTab === 'all_switches' ? 'btn-primary' : 'btn-secondary'}`}
            style={{ fontSize: 12, padding: '7px 14px', whiteSpace: 'normal', maxWidth: '100%', textAlign: 'left' }}
          >
            <Network size={14} style={{ flexShrink: 0 }} />
            <span>รวม Switch ทุกโรงงาน (All Switches Overview)</span>
            <span
              style={{
                fontSize: 10,
                fontWeight: 800,
                padding: '1px 7px',
                borderRadius: 999,
                background: switchStats.offline > 0
                  ? 'rgba(239, 68, 68, 0.22)'
                  : activeSubTab === 'all_switches'
                  ? 'rgba(6, 9, 19, 0.25)'
                  : 'rgba(16, 185, 129, 0.16)',
                color: switchStats.offline > 0 ? '#fca5a5' : activeSubTab === 'all_switches' ? 'inherit' : 'var(--green)',
                marginLeft: 4,
                flexShrink: 0,
              }}
            >
              {switchStats.online}/{switchStats.total}
            </span>
          </button>
        </div>
      </div>

      {activeSubTab === 'all_switches' ? (
        <AllSwitchesTab onOpenEditDevice={onOpenEditDevice} onOpenAddDevice={onOpenAddDevice} />
      ) : (
        /* 2. Filter Tabs & Search Bar (Inventory Tab) */
        <div className="panel" style={{ padding: '16px 20px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 14 }}>
            {/* Category Tabs */}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {categories.map((c) => (
                <button
                  key={c.id}
                  onClick={() => setCategoryFilter(c.id)}
                  style={{
                    padding: '6px 14px',
                    borderRadius: 'var(--radius)',
                    background: categoryFilter === c.id ? 'rgba(0, 212, 255, 0.15)' : 'rgba(255, 255, 255, 0.04)',
                    border: '1px solid',
                    borderColor: categoryFilter === c.id ? 'var(--primary)' : 'var(--border)',
                    color: categoryFilter === c.id ? 'var(--primary)' : 'var(--text-secondary)',
                    fontWeight: categoryFilter === c.id ? 700 : 500,
                    fontSize: 12,
                    cursor: 'pointer',
                    transition: 'all 0.15s',
                  }}
                >
                  {c.label}
                </button>
              ))}
            </div>

            {/* Search, Site Dropdown & Type Select */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', flex: '1 1 auto', justifyContent: 'flex-end' }}>
              <div style={{ position: 'relative', flex: '1 1 150px', minWidth: 140 }}>
                <Search size={14} style={{ position: 'absolute', left: 10, top: 10, color: 'var(--text-muted)' }} />
                <input
                  type="text"
                  placeholder="ค้นหาชื่อ, IP, Site, สถานที่..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="form-input"
                  style={{ paddingLeft: 30, fontSize: 12, width: '100%' }}
                />
              </div>

              <select
                value={selectedSiteId}
                onChange={(e) => setSelectedSiteId(e.target.value)}
                className="form-select"
                style={{ fontSize: 12, flex: '1 1 150px', minWidth: 145 }}
                aria-label="กรองตาม Site / โรงงาน"
              >
                <option value="all">ทุกโรงงาน / All Sites</option>
                {sites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code ? `[${s.code}] ` : ''}{s.name}
                  </option>
                ))}
                <option value={UNASSIGNED_SITE_ID}>ยังไม่ระบุ Site</option>
              </select>

              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                className="form-select"
                style={{ fontSize: 12, flex: '1 1 130px', minWidth: 125 }}
              >
                <option value="all">ชนิดอุปกรณ์ทั้งหมด</option>
                <option value="firewall">🛡️ Firewall</option>
                <option value="router">🌐 Router</option>
                <option value="l3switch">👑 L3 Switch</option>
                <option value="l2switch">🔀 L2 Switch</option>
                <option value="other">📦 Other</option>
              </select>
            </div>
          </div>

          {/* Bulk Site Assignment Action Bar */}
          {canEdit && selectedIps.size > 0 && (
            <div
              style={{
                marginTop: 14,
                padding: '10px 14px',
                borderRadius: 'var(--radius)',
                background: 'rgba(0, 212, 255, 0.08)',
                border: '1px solid rgba(0, 212, 255, 0.35)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 10,
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--primary)', display: 'flex', alignItems: 'center', gap: 8 }}>
                <Check size={14} />
                <span>เลือกอยู่ {selectedIps.size} อุปกรณ์ — จัดกลุ่มไปยัง Site:</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <select
                  value={bulkTargetSiteId}
                  onChange={(e) => setBulkTargetSiteId(e.target.value)}
                  className="form-select"
                  style={{ fontSize: 12, minWidth: 180 }}
                >
                  <option value="">— ยังไม่ระบุ Site —</option>
                  {sites.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code ? `[${s.code}] ` : ''}{s.name}
                    </option>
                  ))}
                </select>
                <button type="button" onClick={handleBulkAssign} className="btn btn-primary" style={{ fontSize: 12, padding: '6px 14px' }}>
                  บันทึกการย้าย Site
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedIps(new Set())}
                  className="btn btn-secondary"
                  style={{ fontSize: 12, padding: '6px 10px' }}
                >
                  <X size={13} />
                </button>
              </div>
            </div>
          )}

          {/* 3. Devices Table */}
          <div style={{ overflowX: 'auto', marginTop: 16 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, textAlign: 'left' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border)', color: 'var(--text-muted)', fontSize: 11, textTransform: 'uppercase' }}>
                  {canEdit && (
                    <th style={{ padding: '10px 8px 10px 12px', width: 32 }}>
                      <input
                        type="checkbox"
                        checked={filteredDevices.length > 0 && selectedIps.size === filteredDevices.length}
                        onChange={toggleSelectAll}
                        disabled={filteredDevices.length === 0}
                        aria-label="เลือกอุปกรณ์ทั้งหมด"
                      />
                    </th>
                  )}
                  <th style={{ padding: '10px 14px' }}>สถานะ</th>
                  <th style={{ padding: '10px 14px' }}>ชื่ออุปกรณ์ (Name)</th>
                  <th style={{ padding: '10px 14px' }}>IP Address</th>
                  <th style={{ padding: '10px 14px' }}>Site / โรงงาน</th>
                  <th style={{ padding: '10px 14px' }}>บทบาท (Role)</th>
                  <th style={{ padding: '10px 14px' }}>ผู้ผลิต / รุ่น (Vendor & Model)</th>
                  <th style={{ padding: '10px 14px' }}>ตำแหน่งย่อย</th>
                  <th style={{ padding: '10px 14px' }}>Latency</th>
                  <th style={{ padding: '10px 14px', textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredDevices.length === 0 ? (
                  <tr>
                    <td colSpan={canEdit ? 10 : 9} style={{ textAlign: 'center', padding: '60px 20px', color: 'var(--text-muted)' }}>
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
                        <Server size={36} color="var(--primary)" style={{ opacity: 0.7 }} />
                        <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>
                          {devices.length === 0 ? 'No Devices Configured' : 'ไม่พบอุปกรณ์ที่ตรงกับเงื่อนไข'}
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--text-muted)', maxWidth: 420 }}>
                          {devices.length === 0
                            ? 'No network devices currently configured in monitoring inventory. Add your switches or servers manually, or run subnet auto-discovery.'
                            : 'ลองเปลี่ยนตัวกรอง Site งาน / ชนิดอุปกรณ์ หรือล้างคำค้นหา'}
                        </div>
                        {devices.length === 0 && (canEdit ? (
                          <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
                            <button onClick={() => onOpenAddDevice()} className="btn btn-primary" style={{ fontSize: 12, padding: '7px 16px' }}>
                              + Add Device
                            </button>
                            <button onClick={() => setIsScannerOpen(true)} className="btn btn-secondary" style={{ fontSize: 12, padding: '7px 16px' }}>
                              Auto-Discovery
                            </button>
                          </div>
                        ) : (
                          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 8, fontStyle: 'italic' }}>
                            โหมดอ่านอย่างเดียว (Viewer Role) - ไม่มีสิทธิ์เพิ่มหรือค้นหาอุปกรณ์
                          </div>
                        ))}
                      </div>
                    </td>
                  </tr>
                ) : (
                  filteredDevices.map((dev) => (
                    <tr
                      key={dev.ip}
                      style={{ borderBottom: '1px solid rgba(148, 163, 184, 0.06)', transition: 'background 0.15s' }}
                      onMouseEnter={(e) => (e.currentTarget.style.background = 'rgba(255, 255, 255, 0.02)')}
                      onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                    >
                      {canEdit && (
                        <td style={{ padding: '12px 8px 12px 12px' }}>
                          <input
                            type="checkbox"
                            checked={selectedIps.has(dev.ip)}
                            onChange={() => toggleSelectIp(dev.ip)}
                            aria-label={`เลือก ${dev.name || dev.ip}`}
                          />
                        </td>
                      )}
                      <td style={{ padding: '12px 14px' }}>
                        <span className={`status-dot ${dev.status}`}></span>
                      </td>
                      <td style={{ padding: '12px 14px' }}>
                        <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{dev.name}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                          SNMP: {dev.hasCustomCommunity ? 'Custom Override' : 'Default'}
                        </div>
                      </td>
                      <td style={{ padding: '12px 14px', fontFamily: 'var(--font-mono)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span style={{ color: 'var(--cyan)' }}>{dev.ip}</span>
                          <button
                            onClick={() => handleCopyIp(dev.ip)}
                            style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}
                            title="คัดลอก IP"
                          >
                            <Copy size={12} />
                          </button>
                        </div>
                      </td>
                      <td style={{ padding: '12px 14px' }}>
                        <SiteBadge siteMeta={dev.siteMeta} />
                      </td>
                      <td style={{ padding: '12px 14px' }}>
                        <span
                          className="badge"
                          style={{
                            background: dev.isFirewall ? 'rgba(239, 68, 68, 0.15)' : dev.isCore ? 'rgba(245, 158, 11, 0.15)' : 'rgba(0, 212, 255, 0.12)',
                            color: dev.isFirewall ? '#f87171' : dev.isCore ? '#fbbf24' : 'var(--primary)',
                            border: `1px solid ${dev.isFirewall ? 'rgba(239, 68, 68, 0.3)' : dev.isCore ? 'rgba(245, 158, 11, 0.3)' : 'rgba(0, 212, 255, 0.3)'}`,
                          }}
                        >
                          {dev.type}
                        </span>
                      </td>
                      <td style={{ padding: '12px 14px', color: 'var(--text-secondary)' }}>
                        <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{dev.vendor || '—'}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{dev.model || dev.os || '—'}</div>
                      </td>
                      <td style={{ padding: '12px 14px', color: 'var(--text-muted)', fontSize: 12 }}>
                        {dev.location || '—'}
                      </td>
                      <td style={{ padding: '12px 14px', fontFamily: 'var(--font-mono)', fontSize: 12 }}>
                        <span style={{ color: dev.latency > 100 ? 'var(--amber)' : 'var(--green)' }}>
                          {dev.latency} ms
                        </span>
                      </td>
                      <td style={{ padding: '12px 14px', textAlign: 'right' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6 }}>
                          <a
                            href={`http://${dev.ip}`}
                            target="_blank"
                            rel="noreferrer"
                            className="btn-icon"
                            style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                            title="เปิด Web Management Console"
                          >
                            <ExternalLink size={12} />
                          </a>
                          {canEdit && (
                            <>
                              <button
                                onClick={() => onOpenEditDevice(dev.ip)}
                                className="btn-icon"
                                title="แก้ไขข้อมูลอุปกรณ์"
                              >
                                <Edit2 size={12} />
                              </button>
                              <button
                                onClick={() => handleDeleteConfirm(dev.ip, dev.name)}
                                className="btn-icon"
                                style={{ color: '#f87171' }}
                                title="ลบอุปกรณ์"
                              >
                                <Trash2 size={12} />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <ScannerModal isOpen={isScannerOpen} onClose={() => setIsScannerOpen(false)} />
    </div>
  );
}
