import { rem } from '../ui/scale';
import { useScreenSize } from '../hooks/useScreenSize';
import Icon from './Icon';

export const TABS = [
  { id: 'home',       icon: 'home',            label: 'Home' },
  { id: 'calendar',   icon: 'calendar',        label: 'Calendar' },
  { id: 'chores',     icon: 'check-square',    label: 'Chores' },
  { id: 'tasks',      icon: 'clipboard-list',  label: 'Tasks' },
  { id: 'meals',      icon: 'chef-hat',        label: 'Meals' },
  { id: 'pantry',     icon: 'package',         label: 'Pantry' },
  { id: 'shopping',   icon: 'shopping-cart',   label: 'Shopping' },
  { id: 'homeschool', icon: 'graduation-cap',  label: 'Homeschool' },
  { id: 'beach',      icon: 'waves',           label: 'Beach' },
  { id: 'workouts',   icon: 'dumbbell',        label: 'Workouts' },
  { id: 'timer',      icon: 'timer',           label: 'Timer' },
  { id: 'edit',       icon: 'settings',        label: 'Manage' },
];

// Nav items the household can hide via Manage → General. Everything else
// (home, etc.) always shows so the dashboard can't be navigated into a corner.
export const TOGGLEABLE_TAB_IDS = ['chores', 'tasks', 'meals', 'pantry', 'shopping', 'homeschool', 'beach', 'workouts', 'timer'];

// `compact` exists for short viewports (landscape phones, short laptop
// windows) where ten full-height items don't fit. Everything else in the rail
// is authored px and scaled by rem, so a wall display gets a bigger rail rather
// than a bigger icon in the same rail — hence only the width varies by size.
const DENSITY = {
  normal:  { icon: 23, itemPad: '7px 0', gap: 4, pill: [48, 38, 14], label: 12 },
  compact: { icon: 20, itemPad: '3px 0', gap: 2, pill: [40, 32, 12], label: 11 },
};
const RAIL_WIDTH = { normal: 84, large: 96, xl: 108 };

function TabButton({ t, active, hideLabel, density, onClick, badge = 0 }) {
  return (
    <button
      style={{ ...s.item, padding: rem(density.itemPad), gap: rem(density.gap) }}
      onClick={onClick}
      aria-label={badge > 0 ? `${t.label}, ${badge} waiting` : t.label}
      aria-current={active ? 'page' : undefined}
      title={t.label}
    >
      <div style={{
        ...s.pill,
        width: rem(density.pill[0]),
        height: rem(density.pill[1]),
        borderRadius: rem(density.pill[2]),
        ...(active ? s.pillActive : {}),
      }}>
        <Icon
          name={t.icon}
          size={density.icon}
          strokeWidth={active ? 2.2 : 2}
          style={{ color: active ? 'var(--sidebar-active-text)' : 'var(--sidebar-inactive)' }}
        />
        {badge > 0 && (
          <span style={s.badge} aria-hidden="true">{badge > 9 ? '9+' : badge}</span>
        )}
      </div>
      {!hideLabel && (
        <span style={{ ...s.label, fontSize: rem(density.label), ...(active ? s.labelActive : {}) }}>{t.label}</span>
      )}
    </button>
  );
}

export default function Sidebar({ tab, onChange, hiddenNavItems = [], navLabels = {}, pendingApprovals = 0, pendingBadgeTab = null }) {
  const { isMobile, isShort, isLarge, isXl } = useScreenSize();
  // Short viewports win over wide ones: fitting all ten items on screen
  // matters more than matching a TV's proportions.
  const density = isShort ? DENSITY.compact : DENSITY.normal;
  const railWidth = isMobile ? 66 : isXl ? RAIL_WIDTH.xl : isLarge ? RAIL_WIDTH.large : RAIL_WIDTH.normal;
  const withLabel = t => navLabels[t.id] ? { ...t, label: navLabels[t.id] } : t;
  const mainTabs = TABS
    .filter(t => t.id !== 'edit' && !(TOGGLEABLE_TAB_IDS.includes(t.id) && hiddenNavItems.includes(t.id)))
    .map(withLabel);
  const manageTab = withLabel(TABS.find(t => t.id === 'edit'));

  return (
    <nav style={{ ...s.wrap, ...(isShort ? s.wrapShort : {}), width: railWidth }} aria-label="Primary">
      <div style={s.tabs} className="no-scrollbar">
        {mainTabs.map(t => (
          <TabButton
            key={t.id}
            t={t}
            active={tab === t.id}
            hideLabel={isMobile}
            density={density}
            badge={t.id === pendingBadgeTab ? pendingApprovals : 0}
            onClick={() => onChange(t.id)}
          />
        ))}
      </div>

      <div style={s.divider} />
      <TabButton
        t={manageTab}
        active={tab === manageTab.id}
        hideLabel={isMobile}
        density={density}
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
    padding: rem('14px 0'), gap: rem(2), overflowY: 'auto',
  },
  wrapShort: { padding: rem('8px 0'), gap: 0 },
  item: {
    display: 'flex', flexDirection: 'column', alignItems: 'center',
    justifyContent: 'center', width: '100%',
    background: 'transparent', border: 'none',
    cursor: 'pointer', borderRadius: rem(14), flexShrink: 0,
  },
  // The main tabs take the room above Manage and scroll once they can't all
  // fit (a landscape phone, a short laptop window, an iPad on its side), while
  // Manage stays pinned to the bottom instead of being pushed off-screen.
  tabs: {
    display: 'flex', flexDirection: 'column', alignItems: 'center',
    width: '100%', flex: 1, minHeight: 0,
    overflowY: 'auto', overflowX: 'hidden', scrollbarWidth: 'none',
  },
  divider: { width: rem(28), height: 1, background: 'rgba(255,255,255,0.16)', marginBottom: rem(8), flexShrink: 0 },
  pill: {
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    position: 'relative',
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
  badge: {
    position: 'absolute', top: rem(-4), right: rem(-5),
    minWidth: rem(18), height: rem(18), padding: rem('0 4px'),
    borderRadius: 99, background: '#dc2626', color: '#fff',
    fontSize: rem(10), fontWeight: 800, lineHeight: 1,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    boxShadow: '0 1px 3px rgba(0,0,0,0.3)',
  },
};
