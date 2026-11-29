import { useScreenSize } from '../hooks/useScreenSize';
import Icon from './Icon';

export const TABS = [
  { id: 'home',       icon: 'home',            label: 'Home' },
  { id: 'calendar',   icon: 'calendar',        label: 'Calendar' },
  { id: 'chores',     icon: 'check-square',    label: 'Chores' },
  { id: 'tasks',      icon: 'clipboard-list',  label: 'Tasks' },
  { id: 'meals',      icon: 'chef-hat',        label: 'Meals' },
  { id: 'shopping',   icon: 'shopping-cart',   label: 'Shopping' },
  { id: 'homeschool', icon: 'graduation-cap',  label: 'Homeschool' },
  { id: 'beach',      icon: 'waves',           label: 'Beach' },
  { id: 'timer',      icon: 'timer',           label: 'Timer' },
  { id: 'edit',       icon: 'settings',        label: 'Manage' },
];

// Nav items the household can hide via Manage → General. Everything else
// (home, etc.) always shows so the dashboard can't be navigated into a corner.
export const TOGGLEABLE_TAB_IDS = ['chores', 'tasks', 'meals', 'shopping', 'homeschool', 'beach', 'timer'];

// One table instead of a boolean per variation: each tier lists only what
// differs. `compact` exists for short viewports (landscape phones, short
// laptop windows) where ten full-height items don't fit; `large`/`xl` are for
// wall displays, where a laptop-sized rail reads as a speck in the corner.
const DENSITY = {
  normal:  { width: 84,  icon: 23, itemPad: '7px 0', gap: 4, pill: [48, 38, 14], label: 12 },
  compact: { width: 84,  icon: 20, itemPad: '3px 0', gap: 2, pill: [40, 32, 12], label: 11 },
  large:   { width: 96,  icon: 26, itemPad: '9px 0', gap: 5, pill: [54, 44, 16], label: 13.5 },
  xl:      { width: 108, icon: 29, itemPad: '9px 0', gap: 5, pill: [54, 44, 16], label: 13.5 },
};

function TabButton({ t, active, hideLabel, tier, onClick }) {
  return (
    <button
      style={{ ...s.item, padding: tier.itemPad, gap: tier.gap }}
      onClick={onClick}
      aria-label={t.label}
      aria-current={active ? 'page' : undefined}
      title={t.label}
    >
      <div style={{
        ...s.pill,
        width: tier.pill[0],
        height: tier.pill[1],
        borderRadius: tier.pill[2],
        ...(active ? s.pillActive : {}),
      }}>
        <Icon
          name={t.icon}
          size={tier.icon}
          strokeWidth={active ? 2.2 : 2}
          style={{ color: active ? 'var(--sidebar-active-text)' : 'var(--sidebar-inactive)' }}
        />
      </div>
      {!hideLabel && (
        <span style={{ ...s.label, fontSize: tier.label, ...(active ? s.labelActive : {}) }}>{t.label}</span>
      )}
    </button>
  );
}

export default function Sidebar({ tab, onChange, hiddenNavItems = [], navLabels = {} }) {
  const { isMobile, isShort, isLarge, isXl } = useScreenSize();
  // Short viewports win over wide ones: fitting all ten items on screen
  // matters more than matching a TV's proportions.
  const tier = isShort ? DENSITY.compact : isXl ? DENSITY.xl : isLarge ? DENSITY.large : DENSITY.normal;
  const withLabel = t => navLabels[t.id] ? { ...t, label: navLabels[t.id] } : t;
  const mainTabs = TABS
    .filter(t => t.id !== 'edit' && !(TOGGLEABLE_TAB_IDS.includes(t.id) && hiddenNavItems.includes(t.id)))
    .map(withLabel);
  const manageTab = withLabel(TABS.find(t => t.id === 'edit'));

  return (
    <nav style={{ ...s.wrap, ...(isShort ? s.wrapShort : {}), width: isMobile ? 66 : tier.width }} aria-label="Primary">
      {mainTabs.map(t => (
        <TabButton
          key={t.id}
          t={t}
          active={tab === t.id}
          hideLabel={isMobile}
          tier={tier}
          onClick={() => onChange(t.id)}
        />
      ))}

      <div style={s.spacer} />

      <div style={s.divider} />
      <TabButton
        t={manageTab}
        active={tab === manageTab.id}
        hideLabel={isMobile}
        tier={tier}
        onClick={() => onChange(manageTab.id)}
      />
    </nav>
  );
}

const s = {
  wrap: {
    display: 'flex', flexDirection: 'column', alignItems: 'center',
    flexShrink: 0, height: '100%',
    background: 'linear-gradient(var(--sidebar-top), var(--sidebar-bottom))',
    padding: '14px 0', gap: 2, overflowY: 'auto',
  },
  wrapShort: { padding: '8px 0', gap: 0 },
  item: {
    display: 'flex', flexDirection: 'column', alignItems: 'center',
    justifyContent: 'center', width: '100%',
    background: 'transparent', border: 'none',
    cursor: 'pointer', borderRadius: 14, flexShrink: 0,
  },
  // Pushes Manage down to the bottom of the sidebar regardless of how many
  // toggleable items are shown/hidden above it.
  spacer: { flex: 1, minHeight: 8 },
  divider: { width: 28, height: 1, background: 'rgba(255,255,255,0.16)', marginBottom: 8, flexShrink: 0 },
  pill: {
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    background: 'transparent',
    transition: 'background var(--dur-mid) var(--ease), box-shadow var(--dur-mid) var(--ease)',
  },
  pillActive: {
    background: 'var(--sidebar-active-bg)',
    boxShadow: '0 4px 12px rgba(0,0,0,0.14)',
  },
  label: {
    fontWeight: 500, color: 'var(--sidebar-inactive)',
    lineHeight: 1, textAlign: 'center',
    transition: 'color var(--dur-mid) var(--ease)',
  },
  // Not var(--sidebar-active-text) — that color is tuned for the icon
  // sitting on its own white pill, not for text sitting directly on the
  // sidebar's blue/teal gradient, where (in light mode) it barely
  // contrasts. --sidebar-active-label is themed separately per mode:
  // white in light mode, the original cyan in dark mode (unchanged there).
  labelActive: { color: 'var(--sidebar-active-label)', fontWeight: 700 },
};
