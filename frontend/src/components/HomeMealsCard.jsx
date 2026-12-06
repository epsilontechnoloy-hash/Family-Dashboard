import { rem } from '../ui/scale';
import { useState, useEffect } from 'react';
import { api } from '../api';
import { useScreenSize } from '../hooks/useScreenSize';
import RecipeDetailModal from './RecipeDetailModal';
import { toDateStr, addDays, isSameDate, getWeekBounds, formatDateRange } from '../utils/weekDates';
import { groupsWithMeals } from '../utils/mealSlots';

// Same weekday palette as the Planner's WeekSection, so a meal keeps the same
// color whether you're glancing at it from Home or editing it in Meals.
const MEAL_COLORS = ['#ef4444','#f59e0b','#10b981','#3b82f6','#8b5cf6','#ec4899','#06b6d4'];

// Enter/Space on a focused element should do what a click does.
function onActivateKey(e, activate) {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault();
  activate();
}

// A read-only, single-week echo of the Planner's day grid for the Home
// page — same columns/colors/pill styling, just without the drag/add/edit
// affordances that belong to the actual Meals tab. Tapping a meal still
// opens the same recipe modal used everywhere else in the app.
export default function HomeMealsCard({ onNavigate, hideRecipeSourceLinks }) {
  const [days, setDays] = useState(null);
  const [detailTarget, setDetailTarget] = useState(null); // { date, mealName }
  const { isMobile } = useScreenSize();

  const today = new Date();
  const todayMidnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const { start, end } = getWeekBounds(today);
  const dayDates = Array.from({ length: 7 }, (_, i) => addDays(start, i));

  useEffect(() => {
    api.meals(toDateStr(start), toDateStr(end)).then(res => setDays(res.days || {})).catch(console.error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div style={{ ...s.card, ...(isMobile ? s.cardNarrow : {}) }}>
      <div style={s.header}>
        <div
          role="link"
          tabIndex={0}
          aria-label="Open Meals"
          style={s.title}
          onClick={() => onNavigate?.('meals')}
          onKeyDown={e => onActivateKey(e, () => onNavigate?.('meals'))}
          title="Open Meals"
        >Meals</div>
        <div style={s.range}>{formatDateRange(start, end)}</div>
      </div>

      <div style={{ ...s.body, ...(isMobile ? s.bodyNarrow : {}) }} className="no-scrollbar">
        <div style={{ ...s.grid, ...(isMobile ? s.gridNarrow : {}) }}>
          {dayDates.map((date, i) => {
            const dateKey = toDateStr(date);
            const dayData = days?.[dateKey] || { meals: [] };
            const groups = groupsWithMeals(dayData);
            const isToday = isSameDate(date, todayMidnight);
            const color = MEAL_COLORS[i];
            return (
              <div
                key={dateKey}
                style={{
                  ...s.col,
                  ...(i === dayDates.length - 1 ? { borderRight: 'none' } : {}),
                  ...(isToday ? { background: color + '12' } : {}),
                }}
              >
                <div style={s.mealContent}>
                  {days === null ? null : groups.length ? (
                    groups.map(group => (
                      <div key={group.id} style={s.slotGroup}>
                        <div style={s.slotLabel}>{group.label}</div>
                        {group.meals.map((m, j) => (
                          <div
                            key={`${m}-${j}`}
                            role="button"
                            tabIndex={0}
                            aria-label={`${group.label}: ${m}`}
                            style={{ ...s.mealPill, background: color + '18', color, borderLeft: `3px solid ${color}` }}
                            onClick={() => setDetailTarget({ date: dateKey, mealName: m })}
                            onKeyDown={e => onActivateKey(e, () => setDetailTarget({ date: dateKey, mealName: m }))}
                          >
                            <span style={s.mealPillText}>{m}</span>
                          </div>
                        ))}
                      </div>
                    ))
                  ) : (
                    <div style={s.emptyMeal}>—</div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {detailTarget && (
        <RecipeDetailModal
          date={detailTarget.date}
          mealName={detailTarget.mealName}
          onClose={() => setDetailTarget(null)}
          hideSourceLink={hideRecipeSourceLinks}
        />
      )}
    </div>
  );
}

const s = {
  card: {
    background: 'var(--surface)', borderRadius: 'var(--radius-xl)',
    border: '0.5px solid var(--border)', boxShadow: 'var(--shadow-sm)',
    // Sized to content (not a fixed height) so a light week takes only the
    // room it needs; maxHeight caps it and lets body scroll on a busy one.
    flexShrink: 0, maxHeight: 140, display: 'flex', flexDirection: 'column', overflow: 'hidden',
  },
  // On a phone the seven day columns get too narrow to read, so the week keeps
  // its shape and swipes sideways instead of squeezing every name to two letters.
  cardNarrow: { maxHeight: 168 },
  header: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: rem(8),
    padding: rem('14px 14px 10px'), flexShrink: 0,
  },
  title: { fontSize: rem(15), fontWeight: 700, color: 'var(--text-1)', fontFamily: 'var(--font-heading)', cursor: 'pointer', whiteSpace: 'nowrap' },
  range: { fontSize: rem(12), fontWeight: 600, color: 'var(--text-3)', whiteSpace: 'nowrap' },

  body: { flexShrink: 1, minHeight: 0, overflowY: 'auto' },
  bodyNarrow: { overflow: 'auto' },
  // Same column structure as the calendar's week view (WeekGrid in
  // Calendar.jsx): a single borderless grid divided by borderRight lines
  // between columns, rather than separate rounded day cards with gaps.
  grid: { display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', alignItems: 'stretch' },
  // Wide enough for "BREAKFAST" and a meal name on one or two lines; the body
  // scrolls sideways to reach the rest of the week.
  gridNarrow: { gridTemplateColumns: 'repeat(7, minmax(92px, 1fr))', width: 'max-content', minWidth: '100%' },
  col: {
    borderRight: '1px solid var(--border)', padding: rem('8px 6px'), minWidth: 0, overflow: 'hidden',
  },
  mealContent: { display: 'flex', flexDirection: 'column', gap: rem(6) },
  // Tiny slot heading, so a glance still says which meal is when.
  slotGroup: { display: 'flex', flexDirection: 'column', gap: rem(3) },
  slotLabel: {
    fontSize: rem(9), fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase',
    color: 'var(--text-3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  },
  mealPill: {
    fontSize: rem(11), padding: rem('3px 5px'), borderRadius: 5, fontWeight: 500, lineHeight: 1.25,
    cursor: 'pointer',
  },
  mealPillText: { whiteSpace: 'normal', wordBreak: 'break-word' },
  emptyMeal: { fontSize: rem(12), color: 'var(--text-3)' },
};
