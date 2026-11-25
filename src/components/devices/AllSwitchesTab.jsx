import React, { useState, useMemo, useEffect } from 'react';
import {
  Network,
  Search,
  Copy,
  Edit2,
  ExternalLink,
  Activity,
  LayoutGrid,
  List,
  Layers,
  Download,
  ChevronDown,
  ChevronRight,
  Cpu,
  Thermometer,
  Zap,
  Clock,
  Building2,
} from 'lucide-react';
import { useDevices } from '../../context/DeviceContext';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { copyToClipboard } from '../../utils/clipboard';
import { formatLatencyMs, formatTemperatureC } from '../../utils/trafficFormat';
import { PerformanceModal } from '../services/PerformanceModal';
import { SiteBadge } from './SiteBadge';
import {
  UNASSIGNED_SITE_ID,
  UNASSIGNED_SITE_META,
  isSwitchDevice,
  formatUptimeTicks,
} from '../../services/siteUtils';

function MetricBar({ value, unit = '%' }) {
  if (value === null || value === undefined || isNaN(value)) {
    return <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>—</span>;
  }
  const num = Math.round(Number(value));
  const color = num >= 90 ? 'var(--red)' : num >= 75 ? 'var(--amber)' : 'var(--green)';
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 74 }}>
      <div
        style={{
          flex: 1,
          height: 5,
          borderRadius: 999,
          background: 'rgba(148, 163, 184, 0.16)',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            width: `${Math.min(Math.max(num, 0), 100)}%`,
            height: '100%',
            background: color,
            borderRadius: 999,
          }}
        />
      </div>
      <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 700, color, minWidth: 34, textAlign: 'right' }}>
        {num}{unit}
      </span>
    </div>
  );
}

function isSwitchWarning(sw) {
  return (
    sw.status === 'warning' ||
    sw.switchHealth === 'warning' ||
    sw.switchHealth === 'critical' ||
    (sw.cpu || 0) >= 80 ||
    (sw.memory || 0) >= 85 ||
    (sw.temp || 0) >= 65 ||
    sw.rebootRecent
  );
}

export function AllSwitchesTab({ onOpenEditDevice, onOpenAddDevice }) {
  const { devices, sites, selectedSiteId } = useDevices();
  const { canEdit } = useAuth();
  const { showToast } = useToast();

  // Default to global selectedSiteId when user changes it, while still allowing local exploration
  const [siteFilter, setSiteFilter] = useState(selectedSiteId || 'all');
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'online' | 'warning' | 'offline'
  const [searchQuery, setSearchQuery] = useState('');
  const [groupBySite, setGroupBySite] = useState(true);
  const [viewMode, setViewMode] = useState('table'); // 'table' | 'matrix'
  const [sortBy, setSortBy] = useState('status'); // 'status' | 'cpu' | 'memory' | 'temp' | 'latency' | 'name'
  const [collapsedSites, setCollapsedSites] = useState({});
  const [selectedPerfDevice, setSelectedPerfDevice] = useState(null);

  useEffect(() => {
    setSiteFilter(selectedSiteId || 'all');
  }, [selectedSiteId]);

  const allSwitches = useMemo(() => devices.filter(isSwitchDevice), [devices]);

  // Summary metrics per Site across all switches
  const siteSummaryCards = useMemo(() => {
    const cards = [];
    const bySite = {};

    allSwitches.forEach((sw) => {
      const sid = sw.siteId || UNASSIGNED_SITE_ID;
      if (!bySite[sid]) {
        bySite[sid] = { total: 0, online: 0, warning: 0, offline: 0, cpuSum: 0, cpuCount: 0 };
      }
      const bucket = bySite[sid];
      bucket.total += 1;
      if (sw.status === 'offline') bucket.offline += 1;
      else if (isSwitchWarning(sw)) {
        bucket.online += 1;
        bucket.warning += 1;
      } else {
        bucket.online += 1;
      }
      if (sw.status !== 'offline' && sw.cpu != null && !isNaN(sw.cpu)) {
        bucket.cpuSum += Number(sw.cpu);
        bucket.cpuCount += 1;
      }
    });

    sites.forEach((site) => {
      const b = bySite[site.id] || { total: 0, online: 0, warning: 0, offline: 0, cpuSum: 0, cpuCount: 0 };
      cards.push({
        site,
        ...b,
        avgCpu: b.cpuCount > 0 ? Math.round(b.cpuSum / b.cpuCount) : null,
      });
    });

    const unassigned = bySite[UNASSIGNED_SITE_ID];
    if (unassigned && unassigned.total > 0) {
      cards.push({
        site: UNASSIGNED_SITE_META,
        ...unassigned,
        avgCpu: unassigned.cpuCount > 0 ? Math.round(unassigned.cpuSum / unassigned.cpuCount) : null,
      });
    }

    return cards;
  }, [allSwitches, sites]);

  const totals = useMemo(() => {
    let online = 0;
    let warning = 0;
    let offline = 0;
    allSwitches.forEach((sw) => {
      if (sw.status === 'offline') offline += 1;
      else if (isSwitchWarning(sw)) {
        online += 1;
        warning += 1;
      } else {
        online += 1;
      }
    });
    return { total: allSwitches.length, online, warning, offline };
  }, [allSwitches]);

  // Filtered and sorted switch list
  const visibleSwitches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = allSwitches.filter((sw) => {
      if (siteFilter !== 'all' && sw.siteId !== siteFilter) return false;
      if (statusFilter === 'online' && sw.status === 'offline') return false;
      if (statusFilter === 'offline' && sw.status !== 'offline') return false;
      if (statusFilter === 'warning' && (sw.status === 'offline' || !isSwitchWarning(sw))) return false;
      if (q) {
        const hay = `${sw.name} ${sw.ip} ${sw.vendor || ''} ${sw.model || ''} ${sw.location || ''} ${sw.siteMeta?.name || ''} ${sw.siteMeta?.code || ''} ${sw.serial || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const severityRank = (sw) => {
      if (sw.status === 'offline') return 0;
      if (sw.switchHealth === 'critical') return 1;
      if (isSwitchWarning(sw)) return 2;
      return 3;
    };

    return [...list].sort((a, b) => {
      if (sortBy === 'cpu') return (b.cpu ?? -1) - (a.cpu ?? -1);
      if (sortBy === 'memory') return (b.memory ?? -1) - (a.memory ?? -1);
      if (sortBy === 'temp') return (b.temp ?? -1) - (a.temp ?? -1);
      if (sortBy === 'latency') return (b.latency ?? -1) - (a.latency ?? -1);
      if (sortBy === 'name') return (a.name || a.ip).localeCompare(b.name || b.ip);

      const rankDiff = severityRank(a) - severityRank(b);
      if (rankDiff !== 0) return rankDiff;
      return (a.name || a.ip).localeCompare(b.name || b.ip);
    });
  }, [allSwitches, siteFilter, statusFilter, searchQuery, sortBy]);

  // Grouped switches by site
  const groupedSections = useMemo(() => {
    if (!groupBySite) {
      return [{ site: null, switches: visibleSwitches }];
    }

    const orderIds = [...sites.map((s) => s.id), UNASSIGNED_SITE_ID];
    const groupsMap = new Map();

    visibleSwitches.forEach((sw) => {
      const sid = sw.siteId || UNASSIGNED_SITE_ID;
      if (!groupsMap.has(sid)) {
        groupsMap.set(sid, {
          site: sw.siteMeta || UNASSIGNED_SITE_META,
          switches: [],
        });
      }
      groupsMap.get(sid).switches.push(sw);
    });

    const ordered = [];
    orderIds.forEach((id) => {
      if (groupsMap.has(id)) {
        ordered.push(groupsMap.get(id));
        groupsMap.delete(id);
      }
    });
    for (const leftover of groupsMap.values()) {
      ordered.push(leftover);
    }
    return ordered;
  }, [visibleSwitches, groupBySite, sites]);

  const toggleGroupCollapse = (siteId) => {
    setCollapsedSites((prev) => ({ ...prev, [siteId]: !prev[siteId] }));
  };

  const handleCopyIp = async (ip) => {
    const ok = await copyToClipboard(ip);
    if (ok) showToast('success', 'คัดลอก IP สำเร็จ', `คัดลอก ${ip} ไปยัง Clipboard แล้ว`);
  };

  const handleExportCsv = () => {
    if (visibleSwitches.length === 0) {
      showToast('warning', 'ไม่มีข้อมูลส่งออก', 'ไม่พบ Switch ที่ตรงกับเงื่อนไขที่เลือก');
      return;
    }
    const headers = [
      'Site Code',
      'Site Name',
      'Switch Name',
      'IP Address',
      'Role',
      'Vendor',
      'Model',
      'Location',
      'Status',
      'CPU (%)',
      'Memory (%)',
      'Temp (°C)',
      'Latency (ms)',
      'Uptime',
      'Serial',
    ];
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = visibleSwitches.map((sw) => [
      sw.siteMeta?.code || 'N/A',
      sw.siteMeta?.name || 'ยังไม่ระบุ Site',
      sw.name || sw.ip,
      sw.ip,
      sw.type || 'switch',
      sw.vendor || '',
      sw.model || '',
      sw.location || '',
      sw.status || 'online',
      sw.cpu != null ? Math.round(sw.cpu) : '',
      sw.memory != null ? Math.round(sw.memory) : '',
      sw.temp != null ? Math.round(sw.temp) : '',
      sw.latency ?? '',
      formatUptimeTicks(sw.uptime),
      sw.serial || '',
    ]);
    const csv = '\uFEFF' + [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `switches-overview-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast('success', 'ส่งออก CSV สำเร็จ', `ส่งออกข้อมูล Switch ${visibleSwitches.length} รายการเรียบร้อยแล้ว`);
  };

  const renderSwitchTable = (swList) => (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, textAlign: 'left' }}>
        <thead>
          <tr style={{ borderBottom: '1px solid var(--border)', color: 'var(--text-muted)', fontSize: 11, textTransform: 'uppercase' }}>
            <th style={{ padding: '10px 12px' }}>สถานะ</th>
            {!groupBySite && <th style={{ padding: '10px 12px' }}>Site / โรงงาน</th>}
            <th style={{ padding: '10px 12px' }}>Switch / IP Address</th>
            <th style={{ padding: '10px 12px' }}>บทบาท & รุ่น</th>
            <th style={{ padding: '10px 12px' }}>CPU Load</th>
            <th style={{ padding: '10px 12px' }}>Memory</th>
            <th style={{ padding: '10px 12px' }}>Temp / PoE</th>
            <th style={{ padding: '10px 12px' }}>Uptime</th>
            <th style={{ padding: '10px 12px' }}>Latency</th>
            <th style={{ padding: '10px 12px', textAlign: 'right' }}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {swList.map((sw) => {
            const isOffline = sw.status === 'offline';
            const isWarn = !isOffline && isSwitchWarning(sw);
            const poeUsedPct = sw.poe?.actualPercent ?? sw.poe?.allocatedPercent ?? sw.poe?.percent;
            return (
              <tr
                key={sw.ip}
                style={{
                  borderBottom: '1px solid rgba(148, 163, 184, 0.06)',
                  background: isOffline ? 'rgba(239, 68, 68, 0.04)' : 'transparent',
                  transition: 'background 0.15s',
                }}
                onMouseEnter={(e) => (e.currentTarget.style.background = isOffline ? 'rgba(239, 68, 68, 0.08)' : 'rgba(255, 255, 255, 0.02)')}
                onMouseLeave={(e) => (e.currentTarget.style.background = isOffline ? 'rgba(239, 68, 68, 0.04)' : 'transparent')}
              >
                <td style={{ padding: '11px 12px', whiteSpace: 'nowrap' }}>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <span className={`status-dot ${sw.status}`}></span>
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 700,
                        color: isOffline ? '#f87171' : isWarn ? '#fbbf24' : 'var(--green)',
                      }}
                    >
                      {isOffline ? 'OFFLINE' : isWarn ? 'WARNING' : 'ONLINE'}
                    </span>
                  </div>
                </td>

                {!groupBySite && (
                  <td style={{ padding: '11px 12px' }}>
                    <SiteBadge siteMeta={sw.siteMeta} compact />
                  </td>
                )}

                <td style={{ padding: '11px 12px' }}>
                  <div style={{ fontWeight: 700, color: 'var(--text-primary)', fontSize: 13 }}>{sw.name || sw.ip}</div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                    <span style={{ color: 'var(--cyan)' }}>{sw.ip}</span>
                    <button
                      type="button"
                      onClick={() => handleCopyIp(sw.ip)}
                      style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 0 }}
                      title="คัดลอก IP"
                    >
                      <Copy size={11} />
                    </button>
                    {sw.location && (
                      <span style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-sans)' }}>· {sw.location}</span>
                    )}
                  </div>
                </td>

                <td style={{ padding: '11px 12px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span
                      className="badge"
                      style={{
                        fontSize: 10,
                        padding: '1px 6px',
                        background: sw.isCore ? 'rgba(245, 158, 11, 0.15)' : 'rgba(0, 212, 255, 0.12)',
                        color: sw.isCore ? '#fbbf24' : 'var(--primary)',
                        border: `1px solid ${sw.isCore ? 'rgba(245, 158, 11, 0.3)' : 'rgba(0, 212, 255, 0.3)'}`,
                      }}
                    >
                      {sw.isCore ? 'Core/L3' : sw.type || 'Switch'}
                    </span>
                    <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>{sw.vendor || '—'}</span>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                    {sw.model || '—'}{sw.serial ? ` · S/N: ${sw.serial}` : ''}
                  </div>
                </td>

                <td style={{ padding: '11px 12px' }}>
                  {isOffline ? <span style={{ color: 'var(--text-muted)' }}>—</span> : <MetricBar value={sw.cpu} />}
                </td>

                <td style={{ padding: '11px 12px' }}>
                  {isOffline ? <span style={{ color: 'var(--text-muted)' }}>—</span> : <MetricBar value={sw.memory} />}
                </td>

                <td style={{ padding: '11px 12px', fontSize: 11, fontFamily: 'var(--font-mono)' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span style={{ color: (sw.temp || 0) >= 65 ? 'var(--red)' : (sw.temp || 0) >= 55 ? 'var(--amber)' : 'var(--text-secondary)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <Thermometer size={11} /> {sw.temp != null && !isOffline ? formatTemperatureC(sw.temp) : '—'}
                    </span>
                    {sw.poe && !isOffline && (
                      <span style={{ color: (poeUsedPct || 0) >= 85 ? 'var(--amber)' : 'var(--cyan)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <Zap size={11} /> PoE {poeUsedPct != null ? `${Math.round(poeUsedPct)}%` : 'OK'}
                      </span>
                    )}
                  </div>
                </td>

                <td style={{ padding: '11px 12px', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text-secondary)' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <Clock size={11} color="var(--text-muted)" />
                    {isOffline ? 'Down' : formatUptimeTicks(sw.uptime)}
                  </span>
                </td>

                <td style={{ padding: '11px 12px', fontFamily: 'var(--font-mono)', fontSize: 12 }}>
                  <span style={{ color: isOffline ? 'var(--red)' : sw.latency > 100 ? 'var(--amber)' : 'var(--green)' }}>
                    {isOffline ? 'Timeout' : formatLatencyMs(sw.latency)}
                  </span>
                </td>

                <td style={{ padding: '11px 12px', textAlign: 'right' }}>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <button
                      type="button"
                      onClick={() => setSelectedPerfDevice(sw)}
                      className="btn-icon"
                      style={{ color: 'var(--primary)' }}
                      title="ดู Telemetry / Interfaces"
                    >
                      <Activity size={13} />
                    </button>
                    <a
                      href={`http://${sw.ip}`}
                      target="_blank"
                      rel="noreferrer"
                      className="btn-icon"
                      style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                      title="เปิด Web Console"
                    >
                      <ExternalLink size={12} />
                    </a>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => onOpenEditDevice(sw.ip)}
                        className="btn-icon"
                        title="แก้ไข / เปลี่ยน Site"
                      >
                        <Edit2 size={12} />
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  const renderMatrixGrid = (swList) => (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))',
        gap: 10,
      }}
    >
      {swList.map((sw) => {
        const isOffline = sw.status === 'offline';
        const isWarn = !isOffline && isSwitchWarning(sw);
        const borderColor = isOffline ? 'rgba(239, 68, 68, 0.55)' : isWarn ? 'rgba(245, 158, 11, 0.45)' : 'rgba(16, 185, 129, 0.35)';
        const bgColor = isOffline ? 'rgba(239, 68, 68, 0.08)' : isWarn ? 'rgba(245, 158, 11, 0.06)' : 'rgba(15, 23, 42, 0.65)';
        return (
          <div
            key={sw.ip}
            onClick={() => setSelectedPerfDevice(sw)}
            style={{
              padding: '12px 14px',
              borderRadius: 'var(--radius)',
              background: bgColor,
              border: `1px solid ${borderColor}`,
              cursor: 'pointer',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              transition: 'transform 0.12s',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <span className={`status-dot ${sw.status}`}></span>
                <span style={{ fontWeight: 700, fontSize: 12, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {sw.name || sw.ip}
                </span>
              </div>
              <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', color: isOffline ? '#f87171' : 'var(--green)' }}>
                {isOffline ? 'DOWN' : formatLatencyMs(sw.latency)}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)', color: 'var(--cyan)' }}>{sw.ip}</span>
              <SiteBadge siteMeta={sw.siteMeta} compact />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-muted)', paddingTop: 4, borderTop: '1px solid rgba(148,163,184,0.1)' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <Cpu size={11} /> {isOffline || sw.cpu == null ? '—' : `${Math.round(sw.cpu)}%`}
              </span>
              <span>{sw.vendor || 'Switch'}</span>
              <span>{sw.temp != null && !isOffline ? formatTemperatureC(sw.temp) : '—'}</span>
            </div>
          </div>
        );
      })}
    </div>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* 1. Multi-Factory Switch Health Summary Cards */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))',
          gap: 12,
        }}
      >
        {/* All Sites Summary Card */}
        <button
          type="button"
          onClick={() => setSiteFilter('all')}
          className="panel"
          style={{
            padding: '14px 16px',
            textAlign: 'left',
            cursor: 'pointer',
            border: siteFilter === 'all' ? '1px solid var(--primary)' : '1px solid var(--border)',
            background: siteFilter === 'all' ? 'rgba(0, 212, 255, 0.08)' : undefined,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 12, fontWeight: 800, color: 'var(--text-primary)', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Network size={14} color="var(--primary)" /> ทุกโรงงาน (All Sites)
            </span>
            <span style={{ fontSize: 12, fontWeight: 800, fontFamily: 'var(--font-mono)', color: 'var(--primary)' }}>
              {totals.total} SW
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 11 }}>
            <span style={{ color: 'var(--green)', fontWeight: 700 }}>{totals.online} Online</span>
            {totals.warning > 0 && <span style={{ color: 'var(--amber)', fontWeight: 700 }}>{totals.warning} Warn</span>}
            {totals.offline > 0 && <span style={{ color: 'var(--red)', fontWeight: 700 }}>{totals.offline} Down</span>}
          </div>
        </button>

        {/* Per-Site Summary Cards */}
        {siteSummaryCards.map(({ site, total, online, warning, offline, avgCpu }) => {
          const isSelected = siteFilter === site.id;
          const color = site.color || '#00d4ff';
          return (
            <button
              key={site.id}
              type="button"
              onClick={() => setSiteFilter(isSelected ? 'all' : site.id)}
              className="panel"
              style={{
                padding: '14px 16px',
                textAlign: 'left',
                cursor: 'pointer',
                border: isSelected ? `1px solid ${color}` : '1px solid var(--border)',
                borderLeft: `4px solid ${color}`,
                background: isSelected ? `${color}14` : undefined,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span style={{ fontSize: 12, fontWeight: 800, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {site.code && site.id !== UNASSIGNED_SITE_ID ? `[${site.code}] ` : ''}{site.name}
                </span>
                <span style={{ fontSize: 12, fontWeight: 800, fontFamily: 'var(--font-mono)', color, flexShrink: 0 }}>
                  {total} SW
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ color: 'var(--green)', fontWeight: 700 }}>{online} Up</span>
                  {warning > 0 && <span style={{ color: 'var(--amber)', fontWeight: 700 }}>{warning} Warn</span>}
                  {offline > 0 && <span style={{ color: 'var(--red)', fontWeight: 700 }}>{offline} Down</span>}
                </div>
                {avgCpu !== null && (
                  <span style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>CPU ~{avgCpu}%</span>
                )}
              </div>
            </button>
          );
        })}
      </div>

      {/* 2. Toolbar & Switch View Controls */}
      <div className="panel" style={{ padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          {/* Left: Status Pills */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {[
              { id: 'all', label: `ทั้งหมด (${allSwitches.length})` },
              { id: 'online', label: `Online (${totals.online})` },
              { id: 'warning', label: `Warning (${totals.warning})` },
              { id: 'offline', label: `Offline (${totals.offline})` },
            ].map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => setStatusFilter(st.id)}
                style={{
                  padding: '6px 12px',
                  borderRadius: 'var(--radius)',
                  border: '1px solid',
                  borderColor: statusFilter === st.id ? 'var(--primary)' : 'var(--border)',
                  background: statusFilter === st.id ? 'rgba(0, 212, 255, 0.14)' : 'rgba(255, 255, 255, 0.03)',
                  color: statusFilter === st.id ? 'var(--primary)' : 'var(--text-secondary)',
                  fontSize: 12,
                  fontWeight: statusFilter === st.id ? 700 : 500,
                  cursor: 'pointer',
                }}
              >
                {st.label}
              </button>
            ))}
          </div>

          {/* Right: Search, Site Dropdown, Sort, Grouping, View Toggle, CSV */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flex: '1 1 auto', justifyContent: 'flex-end' }}>
            <div style={{ position: 'relative', flex: '1 1 180px', maxWidth: 250 }}>
              <Search size={13} style={{ position: 'absolute', left: 10, top: 10, color: 'var(--text-muted)' }} />
              <input
                type="text"
                className="form-input"
                placeholder="ค้นหา Switch, IP, รุ่น, Site..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{ paddingLeft: 30, fontSize: 12, width: '100%' }}
              />
            </div>

            <select
              value={siteFilter}
              onChange={(e) => setSiteFilter(e.target.value)}
              className="form-select"
              style={{ fontSize: 12, minWidth: 155 }}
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
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              className="form-select"
              style={{ fontSize: 12, minWidth: 130 }}
              aria-label="เรียงลำดับ"
            >
              <option value="status">เรียงตาม: ปัญหา / สถานะ</option>
              <option value="cpu">เรียงตาม: CPU สูงสุด</option>
              <option value="memory">เรียงตาม: Memory สูงสุด</option>
              <option value="temp">เรียงตาม: อุณหภูมิสูงสุด</option>
              <option value="latency">เรียงตาม: Latency สูงสุด</option>
              <option value="name">เรียงตาม: ชื่ออุปกรณ์</option>
            </select>

            <button
              type="button"
              onClick={() => setGroupBySite((prev) => !prev)}
              className={`btn ${groupBySite ? 'btn-primary' : 'btn-secondary'}`}
              style={{ fontSize: 12, padding: '6px 12px' }}
              title="จัดกลุ่มแยกตามโรงงาน / Site"
            >
              <Layers size={13} />
              <span>Group by Site</span>
            </button>

            <div
              style={{
                display: 'inline-flex',
                background: 'rgba(15, 23, 42, 0.85)',
                borderRadius: 'var(--radius)',
                border: '1px solid var(--border)',
                padding: 2,
              }}
            >
              <button
                type="button"
                onClick={() => setViewMode('table')}
                style={{
                  padding: '5px 10px',
                  border: 'none',
                  borderRadius: 'var(--radius-sm)',
                  background: viewMode === 'table' ? 'rgba(0, 212, 255, 0.2)' : 'transparent',
                  color: viewMode === 'table' ? 'var(--primary)' : 'var(--text-muted)',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  fontSize: 11,
                  fontWeight: 600,
                }}
              >
                <List size={13} /> Table
              </button>
              <button
                type="button"
                onClick={() => setViewMode('matrix')}
                style={{
                  padding: '5px 10px',
                  border: 'none',
                  borderRadius: 'var(--radius-sm)',
                  background: viewMode === 'matrix' ? 'rgba(0, 212, 255, 0.2)' : 'transparent',
                  color: viewMode === 'matrix' ? 'var(--primary)' : 'var(--text-muted)',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  fontSize: 11,
                  fontWeight: 600,
                }}
              >
                <LayoutGrid size={13} /> NOC Grid
              </button>
            </div>

            <button
              type="button"
              onClick={handleExportCsv}
              className="btn btn-secondary"
              style={{ fontSize: 12, padding: '6px 12px' }}
              title="ส่งออกข้อมูล Switch เป็นไฟล์ CSV"
            >
              <Download size={13} />
              <span>CSV</span>
            </button>
          </div>
        </div>

        {/* 3. Switches Content Area */}
        {visibleSwitches.length === 0 ? (
          <div style={{ padding: '48px 20px', textAlign: 'center', color: 'var(--text-muted)' }}>
            <Network size={36} color="var(--primary)" style={{ opacity: 0.5, margin: '0 auto 10px' }} />
            <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>
              {allSwitches.length === 0 ? 'ยังไม่มีอุปกรณ์ Switch ในระบบ' : 'ไม่พบ Switch ที่ตรงกับตัวกรอง'}
            </div>
            <div style={{ fontSize: 12, marginTop: 4 }}>
              {allSwitches.length === 0
                ? 'เพิ่ม Switch เข้าสู่ระบบหรือรัน Network Scanner เพื่อเริ่มต้นติดตามสถานะ'
                : 'ลองเปลี่ยนตัวกรอง Site / สถานะ หรือล้างคำค้นหา'}
            </div>
            {allSwitches.length === 0 && canEdit && onOpenAddDevice && (
              <button onClick={onOpenAddDevice} className="btn btn-primary" style={{ marginTop: 14, fontSize: 12 }}>
                + เพิ่ม Switch เครื่องแรก
              </button>
            )}
          </div>
        ) : groupBySite ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {groupedSections.map((group) => {
              const s = group.site;
              const sid = s?.id || UNASSIGNED_SITE_ID;
              const isCollapsed = !!collapsedSites[sid];
              const gOnline = group.switches.filter((sw) => sw.status !== 'offline').length;
              const gOffline = group.switches.length - gOnline;

              return (
                <div
                  key={sid}
                  style={{
                    borderRadius: 'var(--radius)',
                    border: '1px solid var(--border)',
                    background: 'rgba(11, 16, 34, 0.55)',
                    overflow: 'hidden',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => toggleGroupCollapse(sid)}
                    style={{
                      width: '100%',
                      padding: '10px 14px',
                      background: 'rgba(15, 23, 42, 0.85)',
                      border: 'none',
                      borderBottom: isCollapsed ? 'none' : '1px solid var(--border)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      {isCollapsed ? <ChevronRight size={15} color="var(--text-muted)" /> : <ChevronDown size={15} color="var(--text-muted)" />}
                      <Building2 size={14} color={s?.color || '#64748b'} />
                      <SiteBadge siteMeta={s} />
                      <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                        ({group.switches.length} Switch)
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 11 }}>
                      <span style={{ color: 'var(--green)', fontWeight: 700 }}>{gOnline} Online</span>
                      {gOffline > 0 && <span style={{ color: 'var(--red)', fontWeight: 700 }}>{gOffline} Offline</span>}
                    </div>
                  </button>
                  {!isCollapsed && (
                    <div style={{ padding: viewMode === 'matrix' ? 12 : 0 }}>
                      {viewMode === 'matrix' ? renderMatrixGrid(group.switches) : renderSwitchTable(group.switches)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : viewMode === 'matrix' ? (
          renderMatrixGrid(visibleSwitches)
        ) : (
          renderSwitchTable(visibleSwitches)
        )}
      </div>

      {/* Switch Hardware & Interface Detail Modal */}
      {selectedPerfDevice && (
        <PerformanceModal
          isOpen={!!selectedPerfDevice}
          device={selectedPerfDevice}
          onClose={() => setSelectedPerfDevice(null)}
        />
      )}
    </div>
  );
}
