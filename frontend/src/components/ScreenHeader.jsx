import { rem } from '../ui/scale';

// One title per tab: the serif screen name, an optional line of context, and
// any actions that belong to the whole screen. Section dividers below it are
// plain serif italics, not a tracked uppercase eyebrow on every block.
export default function ScreenHeader({ title, subtitle, children }) {
  return (
    <div style={s.wrap}>
      <div style={s.copy}>
        <div style={s.title}>{title}</div>
        {subtitle && <div style={s.subtitle}>{subtitle}</div>}
      </div>
      {children && <div style={s.actions}>{children}</div>}
    </div>
  );
}

const s = {
  wrap: { display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: rem(12), flexWrap: 'wrap' },
  copy: { display: 'flex', flexDirection: 'column', gap: rem(3), minWidth: 0 },
  title: {
    fontSize: rem(21), fontWeight: 700, color: 'var(--text-1)',
    fontFamily: 'var(--font-heading)', whiteSpace: 'nowrap',
  },
  subtitle: { fontSize: rem(13), color: 'var(--text-3)' },
  actions: { display: 'flex', alignItems: 'center', gap: rem(8), flexWrap: 'wrap' },
};