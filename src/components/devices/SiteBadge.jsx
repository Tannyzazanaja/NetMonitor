import React from 'react';
import { UNASSIGNED_SITE_ID } from '../../services/siteUtils';

export function SiteBadge({ siteMeta, compact = false }) {
  if (!siteMeta) return null;
  const isUnassigned = !siteMeta.id || siteMeta.id === UNASSIGNED_SITE_ID;
  const color = siteMeta.color || '#64748b';

  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        padding: compact ? '2px 7px' : '3px 9px',
        borderRadius: 6,
        fontSize: compact ? 10 : 11,
        fontWeight: 700,
        background: isUnassigned ? 'rgba(100, 116, 139, 0.14)' : `${color}20`,
        color: isUnassigned ? '#94a3b8' : color,
        border: `1px solid ${isUnassigned ? 'rgba(100, 116, 139, 0.3)' : `${color}45`}`,
        whiteSpace: 'nowrap',
      }}
      title={siteMeta.name}
    >
      <span
        style={{
          width: 6,
          height: 6,
          borderRadius: '50%',
          background: isUnassigned ? '#64748b' : color,
          flexShrink: 0,
        }}
      />
      <span>{siteMeta.code && !isUnassigned ? `${siteMeta.code} · ${siteMeta.name}` : siteMeta.name}</span>
    </span>
  );
}
