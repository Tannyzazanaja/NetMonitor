import React, { useState, useMemo } from 'react';
import {
  Building2,
  Plus,
  Edit2,
  Trash2,
  Save,
  X,
  Check,
  Server,
  Network,
  AlertCircle,
} from 'lucide-react';
import { useDevices } from '../../context/DeviceContext';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import {
  SITE_COLOR_PALETTE,
  UNASSIGNED_SITE_ID,
  isSwitchDevice,
} from '../../services/siteUtils';

const EMPTY_FORM = {
  id: null,
  name: '',
  code: '',
  color: SITE_COLOR_PALETTE[0].hex,
  description: '',
  subnetsText: '',
};

export function SiteManagementSection() {
  const { sites, devices, addSite, updateSite, deleteSite } = useDevices();
  const { canEdit } = useAuth();
  const { showToast } = useToast();

  const [form, setForm] = useState(EMPTY_FORM);
  const [isSaving, setIsSaving] = useState(false);

  const isEditing = Boolean(form.id);

  // Per-site stats from live devices
  const siteStatsMap = useMemo(() => {
    const map = {};
    let unassignedCount = 0;
    devices.forEach((d) => {
      if (!d.siteId || d.siteId === UNASSIGNED_SITE_ID) {
        unassignedCount += 1;
        return;
      }
      if (!map[d.siteId]) {
        map[d.siteId] = { total: 0, switches: 0, online: 0, offline: 0 };
      }
      map[d.siteId].total += 1;
      if (isSwitchDevice(d)) map[d.siteId].switches += 1;
      if (d.status === 'offline') map[d.siteId].offline += 1;
      else map[d.siteId].online += 1;
    });
    return { map, unassignedCount };
  }, [devices]);

  const handleEditStart = (site) => {
    if (!canEdit) return;
    setForm({
      id: site.id,
      name: site.name || '',
      code: site.code || '',
      color: site.color || SITE_COLOR_PALETTE[0].hex,
      description: site.description || '',
      subnetsText: Array.isArray(site.subnets) ? site.subnets.join(', ') : '',
    });
  };

  const handleCancelEdit = () => {
    setForm(EMPTY_FORM);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!canEdit) {
      showToast('error', 'สิทธิ์ไม่เพียงพอ', 'เฉพาะ Admin หรือ Editor เท่านั้นที่สามารถจัดการ Site ได้');
      return;
    }
    if (!form.name.trim()) {
      showToast('warning', 'กรุณาระบุชื่อ Site', 'ต้องกรอกชื่อ Site งาน / โรงงานก่อนบันทึก');
      return;
    }

    setIsSaving(true);
    try {
      const payload = {
        name: form.name.trim(),
        code: form.code.trim().toUpperCase(),
        color: form.color,
        description: form.description.trim(),
        subnets: form.subnetsText
          .split(/[\n,;]+/)
          .map((s) => s.trim())
          .filter(Boolean),
      };

      if (isEditing) {
        await updateSite(form.id, payload);
      } else {
        await addSite(payload);
      }
      setForm(EMPTY_FORM);
    } catch (err) {
      showToast('error', 'บันทึก Site ไม่สำเร็จ', err.message || 'เกิดข้อผิดพลาด');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async (site) => {
    if (!canEdit) return;
    const count = siteStatsMap.map[site.id]?.total || 0;
    const msg = count > 0
      ? `คุณต้องการลบ Site "${site.name}" หรือไม่?\nอุปกรณ์จำนวน ${count} รายการที่ผูกอยู่จะถูกย้ายเป็น "ยังไม่ระบุ Site"`
      : `คุณต้องการลบ Site "${site.name}" ออกจากระบบหรือไม่?`;
    if (window.confirm(msg)) {
      await deleteSite(site.id);
      if (form.id === site.id) {
        setForm(EMPTY_FORM);
      }
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Header Banner */}
      <div className="panel" style={{ padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, paddingBottom: 12, borderBottom: '1px solid var(--border)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 36,
                height: 36,
                borderRadius: 'var(--radius-sm)',
                background: 'rgba(0, 212, 255, 0.14)',
                border: '1px solid rgba(0, 212, 255, 0.35)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Building2 size={18} color="var(--primary)" />
            </div>
            <div>
              <div style={{ fontFamily: 'var(--font-heading)', fontWeight: 800, fontSize: 15, color: 'var(--text-primary)' }}>
                หมวดหมู่จัดการ Site งาน / โรงงาน (Multi-Site Registry)
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                กำหนดรายชื่อ Site หรือโรงงานเพื่อใช้เป็น Dropdown เลือกหมวดหมู่ในหน้าเพิ่มอุปกรณ์, Scanner และกรองข้อมูลทั้งระบบ
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span className="badge" style={{ background: 'rgba(0, 212, 255, 0.12)', color: 'var(--primary)', border: '1px solid rgba(0, 212, 255, 0.3)', padding: '4px 10px', fontSize: 11 }}>
              {sites.length} Sites
            </span>
            {siteStatsMap.unassignedCount > 0 && (
              <span className="badge" style={{ background: 'rgba(245, 158, 11, 0.12)', color: 'var(--amber)', border: '1px solid rgba(245, 158, 11, 0.3)', padding: '4px 10px', fontSize: 11 }}>
                ยังไม่ระบุ Site: {siteStatsMap.unassignedCount} อุปกรณ์
              </span>
            )}
          </div>
        </div>

        {/* Add / Edit Site Form */}
        <form
          onSubmit={handleSubmit}
          style={{
            padding: 16,
            borderRadius: 'var(--radius)',
            background: isEditing ? 'rgba(245, 158, 11, 0.06)' : 'rgba(15, 23, 42, 0.55)',
            border: `1px solid ${isEditing ? 'rgba(245, 158, 11, 0.35)' : 'var(--border)'}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: isEditing ? 'var(--amber)' : 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 6 }}>
              {isEditing ? <Edit2 size={14} /> : <Plus size={14} />}
              <span>{isEditing ? `แก้ไขข้อมูล Site: ${form.name}` : 'เพิ่ม Site งาน / โรงงานใหม่'}</span>
            </div>
            {isEditing && (
              <button type="button" onClick={handleCancelEdit} className="btn btn-secondary" style={{ fontSize: 11, padding: '4px 10px' }}>
                <X size={12} />
                <span>ยกเลิกการแก้ไข</span>
              </button>
            )}
          </div>

          <div className="form-grid-2">
            <div className="input-group">
              <label className="input-label">
                ชื่อ Site / โรงงาน <span style={{ color: 'var(--red)' }}>*</span>
              </label>
              <input
                type="text"
                className="form-input"
                placeholder="เช่น โรงงาน 1 (บางปู), สำนักงานใหญ่ (HQ)"
                value={form.name}
                onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
                disabled={!canEdit || isSaving}
                required
              />
            </div>

            <div className="input-group">
              <label className="input-label">รหัสย่อ Site (Site Code)</label>
              <input
                type="text"
                className="form-input"
                placeholder="เช่น FAC1, BP, HQ (สร้างอัตโนมัติหากเว้นว่าง)"
                value={form.code}
                maxLength={12}
                onChange={(e) => setForm((prev) => ({ ...prev, code: e.target.value.toUpperCase() }))}
                disabled={!canEdit || isSaving}
                style={{ fontFamily: 'var(--font-mono)', textTransform: 'uppercase' }}
              />
            </div>
          </div>

          <div className="form-grid-2">
            <div className="input-group">
              <label className="input-label">IP Subnets / CIDR (ไม่บังคับ — ช่วยจับคู่ตอนสแกน)</label>
              <input
                type="text"
                className="form-input"
                placeholder="เช่น 10.10.0.0/16, 192.168.10.0/24"
                value={form.subnetsText}
                onChange={(e) => setForm((prev) => ({ ...prev, subnetsText: e.target.value }))}
                disabled={!canEdit || isSaving}
                style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}
              />
            </div>

            <div className="input-group">
              <label className="input-label">รายละเอียดเพิ่มเติม (Description)</label>
              <input
                type="text"
                className="form-input"
                placeholder="เช่น อาคารผลิต A และคลังสินค้า"
                value={form.description}
                onChange={(e) => setForm((prev) => ({ ...prev, description: e.target.value }))}
                disabled={!canEdit || isSaving}
              />
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, color: 'var(--text-secondary)', fontWeight: 600 }}>สี Badge ประจำ Site:</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {SITE_COLOR_PALETTE.map((c) => {
                  const selected = form.color === c.hex;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      disabled={!canEdit || isSaving}
                      onClick={() => setForm((prev) => ({ ...prev, color: c.hex }))}
                      title={c.label}
                      style={{
                        width: 24,
                        height: 24,
                        borderRadius: '50%',
                        background: c.hex,
                        border: selected ? '2px solid #ffffff' : '2px solid transparent',
                        boxShadow: selected ? `0 0 0 2px ${c.hex}` : 'none',
                        cursor: canEdit ? 'pointer' : 'not-allowed',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: 0,
                      }}
                    >
                      {selected && <Check size={12} color="#060913" strokeWidth={3} />}
                    </button>
                  );
                })}
              </div>
            </div>

            <button
              type="submit"
              disabled={!canEdit || isSaving || !form.name.trim()}
              className="btn btn-primary"
              style={{ fontSize: 12, padding: '8px 18px', opacity: !canEdit ? 0.5 : 1 }}
            >
              <Save size={14} />
              <span>{isEditing ? 'บันทึกการแก้ไข Site' : 'เพิ่ม Site ใหม่'}</span>
            </button>
          </div>
        </form>

        {/* Sites Table / List */}
        {sites.length === 0 ? (
          <div
            style={{
              padding: '36px 20px',
              textAlign: 'center',
              borderRadius: 'var(--radius)',
              border: '1px dashed var(--border)',
              color: 'var(--text-muted)',
            }}
          >
            <Building2 size={32} style={{ opacity: 0.4, margin: '0 auto 10px' }} />
            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>
              ยังไม่มีรายชื่อ Site / โรงงานในระบบ
            </div>
            <div style={{ fontSize: 12, marginTop: 4 }}>
              เพิ่มรายชื่อโรงงานด้านบนเพื่อให้เลือกใช้งานผ่าน Dropdown ในหน้าจัดการอุปกรณ์ได้ทันที
            </div>
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, textAlign: 'left' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border)', color: 'var(--text-muted)', fontSize: 11, textTransform: 'uppercase' }}>
                  <th style={{ padding: '10px 12px' }}>รหัส / ชื่อ Site</th>
                  <th style={{ padding: '10px 12px' }}>IP Subnets</th>
                  <th style={{ padding: '10px 12px' }}>อุปกรณ์ (Switches)</th>
                  <th style={{ padding: '10px 12px' }}>สถานะ</th>
                  <th style={{ padding: '10px 12px', textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {sites.map((site) => {
                  const st = siteStatsMap.map[site.id] || { total: 0, switches: 0, online: 0, offline: 0 };
                  return (
                    <tr
                      key={site.id}
                      style={{ borderBottom: '1px solid rgba(148, 163, 184, 0.08)' }}
                    >
                      <td style={{ padding: '12px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <span
                            style={{
                              padding: '3px 8px',
                              borderRadius: 6,
                              fontSize: 11,
                              fontWeight: 800,
                              fontFamily: 'var(--font-mono)',
                              background: `${site.color || '#00d4ff'}22`,
                              color: site.color || '#00d4ff',
                              border: `1px solid ${site.color || '#00d4ff'}55`,
                              flexShrink: 0,
                            }}
                          >
                            {site.code || 'SITE'}
                          </span>
                          <div>
                            <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{site.name}</div>
                            {site.description && (
                              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{site.description}</div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td style={{ padding: '12px' }}>
                        {Array.isArray(site.subnets) && site.subnets.length > 0 ? (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                            {site.subnets.map((sub, i) => (
                              <span
                                key={`${site.id}-sub-${i}`}
                                style={{
                                  fontSize: 11,
                                  fontFamily: 'var(--font-mono)',
                                  padding: '2px 7px',
                                  borderRadius: 4,
                                  background: 'rgba(255,255,255,0.04)',
                                  border: '1px solid var(--border)',
                                  color: 'var(--text-secondary)',
                                }}
                              >
                                {sub}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>—</span>
                        )}
                      </td>
                      <td style={{ padding: '12px', fontSize: 12 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'var(--text-secondary)' }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <Server size={12} color="var(--primary)" /> <strong>{st.total}</strong>
                          </span>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: 'var(--text-muted)' }}>
                            <Network size={12} color="var(--cyan)" /> {st.switches} SW
                          </span>
                        </div>
                      </td>
                      <td style={{ padding: '12px', fontSize: 12 }}>
                        {st.total === 0 ? (
                          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>ยังไม่มีอุปกรณ์</span>
                        ) : (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span style={{ color: 'var(--green)', fontWeight: 600 }}>{st.online} Online</span>
                            {st.offline > 0 && (
                              <span style={{ color: 'var(--red)', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                                <AlertCircle size={11} /> {st.offline} Down
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '12px', textAlign: 'right' }}>
                        {canEdit ? (
                          <div style={{ display: 'inline-flex', gap: 6 }}>
                            <button
                              type="button"
                              onClick={() => handleEditStart(site)}
                              className="btn-icon"
                              title="แก้ไข Site"
                            >
                              <Edit2 size={13} />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDelete(site)}
                              className="btn-icon"
                              style={{ color: '#f87171' }}
                              title="ลบ Site"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        ) : (
                          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Read-Only</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
