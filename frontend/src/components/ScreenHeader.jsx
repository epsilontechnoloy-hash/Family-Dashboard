import { rem } from '../ui/scale';

// One title per tab: the serif screen name, an optional line of context, and
// any actions that belong to the whole screen. Section dividers below it are
// plain serif italics, not a tracked uppercase eyebrow on every block.
export default function ScreenHeader({ title, subtitle, badge, spaceAfter = false, children }) {
  return (
    <div style={{ ...s.wrap, ...(spaceAfter ? s.spaceAfter : {}) }}>
      <div style={s.copy}>
        <div style={s.titleRow}>
          <div style={s.title}>{title}</div>
          {badge && <span style={s.badge}>{badge}</span>}
        </div>
        {subtitle && <div style={s.subtitle}>{subtitle}</div>}
      </div>
      {children && <div style={s.actions}>{children}</div>}
    </div>
  );
}

const s = {
  wrap: { display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: rem(12), flexWrap: 'wrap' },
  copy: { display: 'flex', flexDirection: 'column', gap: rem(3), minWidth: 0 },
  titleRow: { display: 'flex', alignItems: 'center', gap: rem(10), flexWrap: 'wrap' },
  title: {
    fontSize: rem(21), fontWeight: 700, color: 'var(--text-1)',
    fontFamily: 'var(--font-heading)', whiteSpace: 'nowrap',
  },
  badge: {
    fontSize: rem(13), fontWeight: 700, padding: rem('3px 9px'), borderRadius: 20,
    background: 'var(--bg)', border: '0.5px solid var(--border)', color: 'var(--text-2)',
  },
  subtitle: { fontSize: rem(13), color: 'var(--text-3)' },
  spaceAfter: { marginBottom: rem(18) },
  actions: { display: 'flex', alignItems: 'center', gap: rem(8), flexWrap: 'wrap' },
};