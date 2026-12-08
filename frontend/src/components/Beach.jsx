import { rem } from '../ui/scale';
import { useState, useEffect } from 'react';
import { api } from '../api';
import { useScreenSize } from '../hooks/useScreenSize';
import { useIsDarkTheme } from '../hooks/useIsDarkTheme';
import { accentText } from '../utils/accentColor';
import Icon from './Icon';
import ScreenHeader from './ScreenHeader';

const RISING_COLOR = '#16a34a';
const FALLING_COLOR = '#dc2626';
const REFRESH_MS = 30 * 60 * 1000;

function formatTime(iso) {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function formatHeight(ft) {
  return `${ft.toFixed(1)} ft`;
}

export default function Beach() {
  const [data, setData] = useState(null);
  const { isMobile } = useScreenSize();

  useEffect(() => {
    api.tides().then(setData).catch(console.error);
    const t = setInterval(() => api.tides().then(setData).catch(console.error), REFRESH_MS);
    return () => clearInterval(t);
  }, []);

  if (!data) return <div style={s.loading}>Loading tides…</div>;

  return (
    <div style={s.wrap}>
      <ScreenHeader title="Beach" subtitle="Tide times for the next day." />
      <div style={{ ...s.grid, ...(isMobile ? s.gridMobile : {}) }}>
        {data.beaches.map(beach => <BeachCard key={beach.id} beach={beach} />)}
      </div>
    </div>
  );
}

function BeachCard({ beach }) {
  const isDark = useIsDarkTheme();
  const rising = beach.state === 'rising';
  const tint = rising ? RISING_COLOR : FALLING_COLOR;
  const tintText = accentText(tint, isDark);
  const badgeText = accentText(tint, isDark, 4.5, 0.13);

  return (
    <div style={s.card}>
      <div style={s.cardHead}>
        <Icon name="waves" size={22} style={{ color: '#3c7ec3' }} />
        <div style={s.name}>{beach.name}</div>
      </div>

      {beach.error ? (
        <div style={s.errorText}>Tide data unavailable</div>
      ) : (
        <>
          <div style={s.stateRow}>
            <Icon name={rising ? 'trending-up' : 'trending-down'} size={20} style={{ color: tintText }} />
            <span style={{ ...s.stateLabel, color: tintText }}>
              {rising ? 'Rising' : 'Falling'}
            </span>
          </div>

          <div style={s.events}>
            {beach.events.map((ev, i) => (
              <div key={i} style={s.eventRow}>
                <span style={{ ...s.eventBadge, ...(ev.type === 'high' ? s.eventBadgeHigh : s.eventBadgeLow), color: badgeText }}>
                  {ev.type === 'high' ? 'High' : 'Low'}
                </span>
                <span style={s.eventTime}>{formatTime(ev.time)}</span>
                <span style={s.eventHeight}>{formatHeight(ev.height)}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

const s = {
  loading: { padding: rem(20), color: 'var(--text-3)' },
  wrap: { padding: rem(20), overflowY: 'auto', height: '100%', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: rem(16) },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: rem(14) },
  gridMobile: { gridTemplateColumns: '1fr' },

  card: {
    background: 'var(--bg)', borderRadius: 'var(--radius-md)', border: '1px solid var(--border)',
    padding: rem(16), boxShadow: 'var(--shadow-sm)', display: 'flex', flexDirection: 'column', gap: rem(12),
  },
  cardHead: { display: 'flex', alignItems: 'center', gap: rem(8) },
  name: { fontSize: rem(16), fontWeight: 600, color: 'var(--text-1)', fontFamily: 'var(--font-heading)' },

  stateRow: { display: 'flex', alignItems: 'center', gap: rem(6) },
  stateLabel: { fontSize: rem(22), fontWeight: 600, lineHeight: 1, fontFamily: 'var(--font-heading)', fontVariantNumeric: 'tabular-nums' },

  events: { display: 'flex', flexDirection: 'column', gap: rem(6) },
  eventRow: {
    display: 'flex', alignItems: 'center', gap: rem(10), fontSize: rem(14),
    padding: rem('6px 10px'), borderRadius: 8, background: 'var(--surface)', border: '1px solid var(--border)',
  },
  eventBadge: {
    fontSize: rem(11), fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em',
    padding: rem('2px 7px'), borderRadius: 20, flexShrink: 0,
  },
  eventBadgeHigh: { background: RISING_COLOR + '22', color: RISING_COLOR },
  eventBadgeLow: { background: FALLING_COLOR + '22', color: FALLING_COLOR },
  eventTime: {
    color: 'var(--text-1)', fontWeight: 500, flex: 1, textAlign: 'right',
    fontVariantNumeric: 'tabular-nums',
  },
  eventHeight: {
    color: 'var(--text-3)', minWidth: rem(68), textAlign: 'right',
    fontVariantNumeric: 'tabular-nums',
  },

  errorText: { fontSize: rem(13), color: 'var(--text-3)', fontStyle: 'italic' },
};
