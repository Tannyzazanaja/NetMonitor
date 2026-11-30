import React, { useState, useEffect } from 'react';
import { Activity, Radio, Shield, Clock, CheckCircle2, AlertCircle, User, LogOut, Menu, Building2 } from 'lucide-react';
import { useSettings } from '../../context/SettingsContext';
import { useDevices } from '../../context/DeviceContext';
import { useAlerts } from '../../context/AlertContext';
import { useAuth } from '../../context/AuthContext';
import { UNASSIGNED_SITE_ID } from '../../services/siteUtils';

export function Navbar({ onMenuClick, isSidebarCollapsed, isPublicShared = false }) {
  const { settings, isConnected } = useSettings();
  const { scopedDevices, devices, sites, selectedSiteId, setSelectedSiteId } = useDevices();
  const { criticalCount } = useAlerts();
  const { user, logout } = useAuth();
  const [timeStr, setTimeStr] = useState('');

  useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      setTimeStr(now.toLocaleTimeString('th-TH', { hour12: false }) + ' ICT');
    };
    updateTime();
    const interval = setInterval(updateTime, 1000);
    return () => clearInterval(interval);
  }, []);

  const onlineCount = scopedDevices.filter(d => d.status === 'online').length;
  const hasUnassigned = devices.some(d => !d.siteId || d.siteId === UNASSIGNED_SITE_ID);
  const pUrl = settings.prometheusUrl || settings.proxyUrl || (typeof window !== 'undefined' ? `http://${window.location.hostname}:9090` : 'http://localhost:9090');

  return (
    <header
      className="top-navbar"
      style={{
        position: 'fixed',
        top: 0,
        left: isSidebarCollapsed ? 0 : 'var(--sidebar-width)',
        transition: 'left 0.3s ease',
        right: 0,
        height: 'var(--navbar-height)',
        background: 'rgba(6, 9, 19, 0.85)',
        backdropFilter: 'blur(16px)',
        borderBottom: '1px solid var(--border)',
        zIndex: 100,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: isSidebarCollapsed ? (isPublicShared ? '0 32px' : '0 32px 0 64px') : '0 32px',
      }}
    >
      {/* Left: Org Title */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0, flex: '1 1 auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <div
            style={{
              width: 34,
              height: 34,
              minWidth: 34,
              flexShrink: 0,
              borderRadius: 'var(--radius-sm)',
              background: 'linear-gradient(135deg, rgba(0,212,255,0.2) 0%, rgba(139,92,246,0.2) 100%)',
              border: '1px solid rgba(0,212,255,0.4)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: '0 0 12px rgba(0,212,255,0.2)',
            }}
          >
            <Activity size={18} color="var(--primary)" />
          </div>
          <div style={{ minWidth: 0, overflow: 'hidden' }}>
            <div
              className="navbar-brand-title"
              style={{
                fontFamily: 'var(--font-heading)',
                fontWeight: 800,
                fontSize: 'clamp(13px, 3.5vw, 15px)',
                color: 'var(--text-primary)',
                letterSpacing: '0.5px',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {settings.orgName}
            </div>
            <div
              className="navbar-subtitle"
              style={{
                fontSize: 11,
                color: 'var(--text-muted)',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              Infrastructure Telemetry & Topology
            </div>
          </div>
        </div>
      </div>

      {/* Right: Global Site Filter, Metrics, User Profile & System Status */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexShrink: 0 }}>
        {/* Global Site Switcher Dropdown */}
        <div
          className="hide-on-mobile"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '3px 8px',
            borderRadius: 'var(--radius)',
            background: selectedSiteId !== 'all' ? 'rgba(0, 212, 255, 0.12)' : 'rgba(15, 23, 42, 0.75)',
            border: `1px solid ${selectedSiteId !== 'all' ? 'rgba(0, 212, 255, 0.4)' : 'var(--border)'}`,
          }}
          title="เลือกดูข้อมูลแยกตาม Site งาน / โรงงาน"
        >
          <Building2 size={13} color={selectedSiteId !== 'all' ? 'var(--primary)' : 'var(--text-muted)'} />
          <select
            value={selectedSiteId}
            onChange={(e) => setSelectedSiteId(e.target.value)}
            aria-label="Global Site Filter"
            style={{
              background: 'transparent',
              border: 'none',
              color: selectedSiteId !== 'all' ? 'var(--primary)' : 'var(--text-primary)',
              fontSize: 12,
              fontWeight: 700,
              outline: 'none',
              cursor: 'pointer',
              maxWidth: 165,
            }}
          >
            <option value="all" style={{ background: '#0b1120', color: '#f8fafc' }}>
              ทุกโรงงาน ({devices.length})
            </option>
            {sites.map((s) => (
              <option key={s.id} value={s.id} style={{ background: '#0b1120', color: '#f8fafc' }}>
                {s.code ? `[${s.code}] ` : ''}{s.name}
              </option>
            ))}
            {hasUnassigned && (
              <option value={UNASSIGNED_SITE_ID} style={{ background: '#0b1120', color: '#94a3b8' }}>
                ยังไม่ระบุ Site
              </option>
            )}
          </select>
        </div>

        {/* Device Status Summary */}
        <div className="hide-on-mobile" style={{ display: 'flex', alignItems: 'center', gap: 14, fontSize: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--text-secondary)' }}>
            <span style={{ color: 'var(--text-muted)' }}>Devices:</span>
            <strong style={{ color: 'var(--text-primary)' }}>{scopedDevices.length}</strong>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--green)' }}>
            <span className="status-dot online"></span>
            <span>Online: <strong>{onlineCount}</strong></span>
          </div>
          {criticalCount > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--red)' }}>
              <span className="status-dot offline"></span>
              <span>Alerts: <strong>{criticalCount}</strong></span>
            </div>
          )}
        </div>

        <div className="hide-on-mobile" style={{ width: 1, height: 24, background: 'var(--border)' }}></div>

        {/* Live Clock */}
        <div className="hide-on-mobile" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>
          <Clock size={14} color="var(--primary)" />
          <span>{timeStr}</span>
        </div>

        {/* Prometheus Connection Pill */}
        <div
          className={`badge ${isConnected ? 'badge-online' : 'badge-offline'} hide-on-mobile`}
          style={{ padding: '4px 10px', fontSize: 11 }}
          title={`Prometheus Server: ${pUrl}`}
        >
          {isConnected ? <CheckCircle2 size={12} /> : <AlertCircle size={12} />}
          <span>{isConnected ? 'Prometheus OK' : 'Disconnected'}</span>
        </div>

        {/* Logged in User Badge & Logout */}
        {user && (
          <div
            className="navbar-user-box"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '4px 8px 4px 6px',
              borderRadius: 'var(--radius)',
              background: 'rgba(15, 23, 42, 0.75)',
              border: '1px solid var(--border)',
              flexShrink: 0,
            }}
          >
            <div
              style={{
                width: 24,
                height: 24,
                minWidth: 24,
                flexShrink: 0,
                borderRadius: '50%',
                background: user.isEmergency ? 'rgba(245, 158, 11, 0.25)' : (user.role === 'Admin' ? 'rgba(0, 212, 255, 0.2)' : 'rgba(249, 115, 22, 0.2)'),
                border: `1px solid ${user.isEmergency ? 'rgba(245, 158, 11, 0.5)' : (user.role === 'Admin' ? 'rgba(0, 212, 255, 0.4)' : 'rgba(249, 115, 22, 0.4)')}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <User size={13} color={user.isEmergency ? '#f59e0b' : (user.role === 'Admin' ? 'var(--primary)' : '#fb923c')} />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.1, minWidth: 0 }}>
              <div
                className="navbar-username"
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  color: 'var(--text-primary)',
                  maxWidth: 180,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
                title={user.isShared ? 'Public Viewer' : (user.name || user.login)}
              >
                {user.isShared ? 'Public Viewer' : (user.name || user.login)}
              </div>
              {!user.isShared && (
                <div
                  className="navbar-user-role"
                  style={{
                    fontSize: 10,
                    color: user.isEmergency ? '#fbbf24' : (user.role === 'Admin' ? 'var(--cyan)' : '#fb923c'),
                    fontWeight: 600,
                    whiteSpace: 'nowrap',
                  }}
                >
                  <span className="navbar-role-full">
                    {user.isEmergency ? '🚨 Admin (Break-Glass)' : `${user.role} (Grafana SSO)`}
                  </span>
                  <span className="navbar-role-short">
                    {user.isEmergency ? '🚨 Break-Glass' : user.role}
                  </span>
                </div>
              )}
            </div>
            <button
              onClick={logout}
              style={{
                background: 'none',
                border: 'none',
                color: 'var(--text-muted)',
                cursor: 'pointer',
                padding: '4px',
                borderRadius: '4px',
                display: 'flex',
                alignItems: 'center',
                marginLeft: 2,
                transition: 'color 0.2s',
                flexShrink: 0,
              }}
              title={user.isShared ? 'สลับไปยังหน้าเข้าสู่ระบบ (Sign In)' : 'ออกจากระบบ (Sign Out)'}
              onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--red)')}
              onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--text-muted)')}
            >
              <LogOut size={14} />
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
