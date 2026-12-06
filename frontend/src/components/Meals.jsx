import { rem } from '../ui/scale';
import { Fragment, useState, useEffect, useRef } from 'react';
import { api } from '../api';
import { useScreenSize } from '../hooks/useScreenSize';
import MealLibrary from './MealLibrary';
import Icon from './Icon';
import RecipeDetailModal from './RecipeDetailModal';
import AddMealModal from './AddMealModal';
import { DOW_SHORT, toDateStr, addDays, formatDateRange, isSameDate, getThreeWeekRanges, formatLongDateOrdinal } from '../utils/weekDates';
import { useIsDarkTheme } from '../hooks/useIsDarkTheme';
import { accentText, onAccent } from '../utils/accentColor';
import { mealGroups, flattenGroups, MEAL_SLOT_IDS } from '../utils/mealSlots';

const MEAL_COLORS = ['#ef4444','#f59e0b','#10b981','#3b82f6','#8b5cf6','#ec4899','#06b6d4'];

// Enter/Space on a focused element should do what a click does.
function onActivateKey(e, activate) {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault();
  activate();
}

const MEALS_SUB_TABS = [
  { id: 'week',    label: 'Planner' },
  { id: 'library', label: 'Library' },
];

export default function Meals({ hideRecipeSourceLinks }) {
  const [subTab, setSubTab] = useState('week');

  return (
    <div style={s.tabWrap}>
      <div style={s.subNav}>
        {MEALS_SUB_TABS.map(t => (
          <button
            key={t.id}
            style={{ ...s.subNavTab, ...(subTab === t.id ? s.subNavActive : {}) }}
            onClick={() => setSubTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div style={s.tabBody}>
        {subTab === 'week' && <WeekPlanner hideRecipeSourceLinks={hideRecipeSourceLinks} />}
        {subTab === 'library' && <MealLibrary hideRecipeSourceLinks={hideRecipeSourceLinks} />}
      </div>
    </div>
  );
}

// ── Rolling 3-week planner ───────────────────────────────────────────────────

function WeekSection({
  week, todayMidnight, days, isMobile, onEmptyClick,
  dragMeal, dragOver, pressedMeal, onMealPointerDown, onDragPointerMove, onDragPointerUp, onMealClick,
  onMealReorder, onMealShiftSlot,
}) {
  const isDark = useIsDarkTheme();
  const dayDates = Array.from({ length: 7 }, (_, i) => addDays(week.start, i));

  return (
    <div style={s.weekSection} data-week-key={week.key}>
      <div style={s.weekHeading}>{week.label} · {formatDateRange(week.start, week.end)}</div>
      <div style={{ ...s.grid, ...(isMobile ? s.gridMobile : {}) }}>
        {dayDates.map((date, i) => {
          const dateKey = toDateStr(date);
          const dayData = days[dateKey] || { meals: [], mealData: {} };
          // Empty slots only take up room on the day being dragged over, so a
          // meal can be dropped into a Breakfast/Lunch/Dinner that day doesn't
          // have yet — without every card in the planner growing mid-drag.
          const allGroups = mealGroups(dayData);
          const showEmptySlots = Boolean(dragMeal) && dragOver?.date === dateKey;
          const groups = showEmptySlots ? allGroups : allGroups.filter(group => group.meals.length > 0);
          const isToday = isSameDate(date, todayMidnight);
          const isPast = date < todayMidnight;
          const color = MEAL_COLORS[i];
          const accent = accentText(color, isDark, 4.5, 0.05);
          const pillAccent = accentText(color, isDark, 4.5, 0.09);
          const isDragOver = dragOver?.date === dateKey && dragMeal?.date !== dateKey;
          const dayLabel = formatLongDateOrdinal(date, { month: 'short' });
          // `slot` is null for "no particular time", which is how the add modal
          // tells a meal it belongs under "Any time".
          const openAdd = slot => onEmptyClick(dateKey, dayLabel, slot);
          const dropLine = (group, index) => (
            dragOver && dragOver.date === dateKey && dragOver.slot === group.id && dragOver.index === index
              ? <div style={s.dropLine} />
              : null
          );
          return (
            <div
              key={dateKey}
              data-day-date={dateKey}
              role="button"
              tabIndex={0}
              aria-label={`Add a meal to ${dayLabel}`}
              style={{
                ...s.dayCard,
                ...(isMobile ? s.dayCardMobile : {}),
                ...(isPast ? s.dayCardPast : {}),
                ...(isToday ? { border: `2px solid ${color}`, background: color + '0d' } : {}),
                ...(isDragOver ? s.dayCardDragOver : {}),
              }}
              onClick={() => openAdd(null)}
              onKeyDown={e => onActivateKey(e, () => openAdd(null))}
            >
              <div style={{ ...s.dayLabel, color: accent }}>
                {DOW_SHORT[i]} {date.getDate()}
                {isToday && <span style={{ ...s.todayBadge, background: color, color: onAccent(color) }}>Today</span>}
              </div>
              <div style={s.mealContent}>
                {groups.length ? groups.map(group => (
                  <div
                    key={group.id}
                    data-meal-slot={group.id}
                    role="group"
                    aria-label={`${group.label} meals`}
                    style={{ ...s.slotGroup, ...(dragOver?.date === dateKey && dragOver?.slot === group.id ? s.slotGroupDrop : {}) }}
                    onClick={e => { e.stopPropagation(); openAdd(group.id); }}
                  >
                    <div style={s.slotLabel}>{group.label}</div>
                    {group.meals.length === 0 && <div style={s.emptyDropZone} aria-hidden="true" />}
                    {group.meals.map((m, j) => {
                      const isBeingDragged = dragMeal && dragMeal.date === dateKey && dragMeal.groupId === group.id && dragMeal.index === j;
                      const isPressed = pressedMeal && pressedMeal.date === dateKey && pressedMeal.groupId === group.id && pressedMeal.index === j;
                      return (
                        <Fragment key={`${m}-${j}`}>
                          {dropLine(group, j)}
                          <div
                            data-meal-name={m}
                            role="button"
                            tabIndex={0}
                            aria-label={m}
                            title="Drag to move this meal, or use the arrow keys"
                            style={{
                              ...s.mealPill, background: color + '18', color: pillAccent, borderLeft: `3px solid ${color}`,
                              ...(isPressed ? s.mealPillPressed : {}),
                              ...(isBeingDragged ? s.mealPillDragging : {}),
                            }}
                            onPointerDown={e => onMealPointerDown(e, dateKey, group.id, m, j, isPast)}
                            onPointerMove={onDragPointerMove}
                            onPointerUp={onDragPointerUp}
                            onPointerCancel={onDragPointerUp}
                            onClick={e => { e.stopPropagation(); onMealClick(dateKey, m, isPast); }}
                            onKeyDown={e => {
                              // The day card behind this pill is its own control, and
                              // React key events bubble — without this, Enter on a
                              // pill would also open the day's add-meal modal.
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                e.stopPropagation();
                                onMealClick(dateKey, m, isPast);
                                return;
                              }
                              // The keyboard way to do what a drag does: up/down
                              // reorders inside the slot, left/right moves it to a
                              // neighbouring time of day.
                              if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                                e.preventDefault();
                                e.stopPropagation();
                                onMealReorder(dateKey, group.id, j, e.key === 'ArrowUp' ? -1 : 1);
                                return;
                              }
                              if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                                e.preventDefault();
                                e.stopPropagation();
                                onMealShiftSlot(dateKey, group.id, j, e.key === 'ArrowLeft' ? -1 : 1);
                              }
                            }}
                          >
                            <span style={s.mealPillText}><Icon name="utensils" size={14} style={{ display: 'inline-block', verticalAlign: '-2px', marginRight: rem(5) }} />{m}</span>
                          </div>
                        </Fragment>
                      );
                    })}
                    {dropLine(group, group.meals.length)}
                  </div>
                )) : (
                  <div style={s.emptyMeal}>No meals planned</div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// Below this, a drag is real (not just an imprecise tap) — matches the hold
// distance used for the calendar page's long-press gesture area.
const DRAG_THRESHOLD_PX = 8;
// Holding a dragged meal inside this band at the top or bottom of the planner
// scrolls it, so a day that's off-screen is still a reachable drop target.
const AUTOSCROLL_EDGE_PX = 72;
const AUTOSCROLL_MAX_STEP_PX = 16; // per animation frame
// How long a press has to hold still before we show the "this is draggable"
// lift, so a quick tap never flashes it.
const PRESS_AFFORDANCE_DELAY_MS = 180;

function WeekPlanner({ hideRecipeSourceLinks }) {
  const [data, setData] = useState(null);
  const [detailTarget, setDetailTarget] = useState(null); // { date, mealName, isPast }
  const [addMealTarget, setAddMealTarget] = useState(null); // { date, label } — tapped empty space on this day
  const { isMobile } = useScreenSize();

  // Drag-to-reschedule state. dragMeal (and the ghost) only appear once the
  // pointer has moved past DRAG_THRESHOLD_PX, so a plain tap still opens the
  // recipe detail modal instead of starting a drag every time.
  const [dragMeal, setDragMeal] = useState(null); // { date, groupId, mealName, index }
  // Where the pill would land: a day, a slot group and a position inside it
  // (null index means "at the end of that group"). Kept in a ref as well, so
  // the drop reads the spot under the finger even if a render hasn't landed yet.
  const [dragOver, setDragOver] = useState(null);
  const dragOverRef = useRef(null);
  const [dragPos, setDragPos] = useState(null); // { x, y } for the ghost pill
  const [pressedMeal, setPressedMeal] = useState(null); // { date, groupId, index } — pre-drag "you can drag this" lift
  const dragInfoRef = useRef(null); // { date, groupId, mealName, index, isPast }
  const dragStartRef = useRef(null); // { x, y }
  const draggingRef = useRef(false);
  const pressTimerRef = useRef(null);
  const wrapRef = useRef(null);
  // Where the (possibly still) finger is, and the handle for the loop that
  // scrolls the planner while a meal is held near an edge.
  const autoScrollRef = useRef({ raf: null, x: 0, y: 0 });

  useEffect(() => () => {
    if (autoScrollRef.current.raf) cancelAnimationFrame(autoScrollRef.current.raf);
  }, []);

  const today = new Date();
  const todayMidnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const weeks = getThreeWeekRanges(today, 4);

  useEffect(() => {
    api.meals(toDateStr(weeks[0].start), toDateStr(weeks[3].end)).then(setData).catch(console.error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Land on "This Week" (not scrolled all the way to the top, where "Last
  // Week" starts) so today is immediately visible; scrolling up still
  // reaches last week for anyone who wants it. Only runs once, on the first
  // successful load — not on every later data refresh (drags, ratings, etc).
  const hasAutoScrolledRef = useRef(false);
  useEffect(() => {
    if (!data || hasAutoScrolledRef.current) return;
    hasAutoScrolledRef.current = true;
    document.querySelector('[data-week-key="this"]')?.scrollIntoView({ block: 'start' });
  }, [data]);

  function handleRated(date, mealName, stars) {
    setData(prev => ({
      days: {
        ...prev.days,
        [date]: {
          ...(prev.days[date] || { meals: [] }),
          mealData: { ...(prev.days[date]?.mealData || {}), [mealName]: { rated: true, stars } },
        },
      },
    }));
  }

  // Tap-to-open uses the browser's native click event (fires identically for
  // mouse and touch, and bubbles correctly no matter which child — icon,
  // text, padding — was actually hit). Pointer events are only used to
  // detect and execute an actual cross-day drag; a real drag sets
  // suppressClickRef so the click that follows a drag doesn't also pop the
  // modal open.
  const suppressClickRef = useRef(false);

  function handleMealPointerDown(e, date, groupId, mealName, index, isPast) {
    if (e.button !== undefined && e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragInfoRef.current = { date, groupId, mealName, index, isPast };
    dragStartRef.current = { x: e.clientX, y: e.clientY };
    draggingRef.current = false;

    clearTimeout(pressTimerRef.current);
    pressTimerRef.current = setTimeout(() => {
      // Still held, and hasn't already turned into an actual drag — show the
      // "this can be dragged" lift.
      if (dragInfoRef.current && !draggingRef.current) {
        setPressedMeal({ date, groupId, index });
      }
    }, PRESS_AFFORDANCE_DELAY_MS);
  }

  function setDropTarget(next) {
    const current = dragOverRef.current;
    const unchanged = current === next
      || (current && next && current.date === next.date && current.slot === next.slot && current.index === next.index);
    if (unchanged) return;
    dragOverRef.current = next;
    setDragOver(next);
  }

  // Whatever sits under the finger right now — the target can change while the
  // planner scrolls itself beneath a still hand.
  function updateDropTarget(clientX, clientY) {
    const el = document.elementFromPoint(clientX, clientY);
    const dayEl = el && el.closest('[data-day-date]');
    if (!dayEl) {
      // The gaps between cards and the planner's own padding shouldn't swallow
      // a drop that is still aimed at it; only leaving the planner cancels.
      const wrap = wrapRef.current;
      return setDropTarget(wrap && el && wrap.contains(el) ? dragOverRef.current : null);
    }
    const date = dayEl.dataset.dayDate;
    const groupEl = el.closest('[data-meal-slot]');
    if (!groupEl) return setDropTarget({ date, slot: dragInfoRef.current.groupId, index: null });

    const pills = Array.from(groupEl.querySelectorAll('[data-meal-name]'));
    let index = pills.findIndex(pill => {
      const rect = pill.getBoundingClientRect();
      return clientY < rect.top + rect.height / 2;
    });
    if (index === -1) index = pills.length;
    setDropTarget({ date, slot: groupEl.dataset.mealSlot, index });
  }

  // Pixels to scroll this frame so a day below the fold can be reached without
  // letting go: zero outside the edge band, faster the deeper into it you are.
  function autoScrollStep(clientY) {
    const el = wrapRef.current;
    if (!el) return 0;
    const { top, bottom } = el.getBoundingClientRect();
    const edge = AUTOSCROLL_EDGE_PX;
    const intoTop = top + edge - clientY;
    const intoBottom = clientY - (bottom - edge);
    if (intoTop > 0) return -Math.ceil((Math.min(intoTop, edge) / edge) * AUTOSCROLL_MAX_STEP_PX);
    if (intoBottom > 0) return Math.ceil((Math.min(intoBottom, edge) / edge) * AUTOSCROLL_MAX_STEP_PX);
    return 0;
  }

  function stopAutoScroll() {
    if (autoScrollRef.current.raf) cancelAnimationFrame(autoScrollRef.current.raf);
    autoScrollRef.current.raf = null;
  }

  function startAutoScroll() {
    if (autoScrollRef.current.raf) return;
    const tick = () => {
      const state = autoScrollRef.current;
      const el = wrapRef.current;
      if (!el || !dragInfoRef.current) {
        state.raf = null;
        return;
      }
      const from = el.scrollTop;
      el.scrollTop += autoScrollStep(state.y);
      // The day under the finger changes as the list moves, so re-read it.
      if (el.scrollTop !== from) updateDropTarget(state.x, state.y);
      state.raf = requestAnimationFrame(tick);
    };
    autoScrollRef.current.raf = requestAnimationFrame(tick);
  }

  function handleDragPointerMove(e) {
    if (!dragInfoRef.current) return;
    const { x, y } = dragStartRef.current;
    const dx = e.clientX - x, dy = e.clientY - y;
    if (!draggingRef.current) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      draggingRef.current = true;
      clearTimeout(pressTimerRef.current);
      setPressedMeal(null);
      setDragMeal(dragInfoRef.current);
      startAutoScroll();
    }
    setDragPos({ x: e.clientX, y: e.clientY });
    autoScrollRef.current.x = e.clientX;
    autoScrollRef.current.y = e.clientY;

    // Read the drop spot from the pointer: a slot group and the pill under it.
    // Over a group's own space (its label, the gap under the last pill) the
    // meal joins the end of that group; over the card's blank space it stays in
    // the slot it came from and goes to the end of it.
    updateDropTarget(e.clientX, e.clientY);
  }

  function handleDragPointerUp() {
    clearTimeout(pressTimerRef.current);
    const info = dragInfoRef.current;
    const target = dragOverRef.current;
    if (info && draggingRef.current && target) {
      if (info.isPast) {
        // A past day is history, not something to edit — dragging off of one
        // reuses that meal on the new day instead of removing it from the record.
        if (target.date !== info.date) {
          copyMeal(target.date, info.mealName, target.slot, target.index);
          suppressClickRef.current = true;
        }
      } else {
        moveMeal(info, target);
        suppressClickRef.current = true;
      }
    }
    stopAutoScroll();
    dragInfoRef.current = null;
    dragStartRef.current = null;
    draggingRef.current = false;
    setDragMeal(null);
    setDropTarget(null);
    setDragPos(null);
    setPressedMeal(null);
  }

  function handleMealClick(date, mealName, isPast) {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    setDetailTarget({ date, mealName, isPast });
  }

  // One write for a whole day: the ordered names plus which slot each is in.
  function saveGroups(date, groups) {
    const { meals, mealSlots } = flattenGroups(groups);
    setData(prev => ({
      days: {
        ...prev.days,
        [date]: { ...(prev.days[date] || { meals: [], mealData: {} }), meals, mealSlots },
      },
    }));
    api.updateMeal(date, meals, mealSlots).catch(console.error);
  }

  // Move between positions and slots in one go. The target index was measured
  // while the pill was still in its old place, so pulling it out of the same
  // group shifts that index down by one.
  function moveMeal(from, target) {
    const fromGroups = mealGroups(data.days[from.date]);
    const toGroups = target.date === from.date ? fromGroups : mealGroups(data.days[target.date]);

    const fromGroup = fromGroups.find(group => group.id === from.groupId);
    if (!fromGroup || fromGroup.meals[from.index] !== from.mealName) return;
    fromGroup.meals.splice(from.index, 1);

    const toGroup = toGroups.find(group => group.id === (target.slot || from.groupId));
    let insertAt = target.index === null || target.index === undefined ? toGroup.meals.length : target.index;
    if (toGroup === fromGroup && target.index !== null && target.index !== undefined && insertAt > from.index) {
      insertAt -= 1;
    }
    insertAt = Math.max(0, Math.min(insertAt, toGroup.meals.length));
    toGroup.meals.splice(insertAt, 0, from.mealName);

    if (toGroups === fromGroups) {
      saveGroups(from.date, fromGroups);
    } else {
      saveGroups(from.date, fromGroups);
      saveGroups(target.date, toGroups);
    }
  }

  function copyMeal(toDate, mealName, slot, index) {
    const groups = mealGroups(data.days[toDate]);
    const group = groups.find(g => g.id === (slot || 'anytime')) || groups[groups.length - 1];
    const at = index === null || index === undefined ? group.meals.length : Math.min(index, group.meals.length);
    group.meals.splice(at, 0, mealName);
    saveGroups(toDate, groups);
  }

  function addMeal(date, mealName, slot) {
    const groups = mealGroups(data.days[date]);
    groups.find(group => group.id === (slot || 'anytime')).meals.push(mealName);
    saveGroups(date, groups);
  }

  function reorderMeal(date, groupId, index, delta) {
    const groups = mealGroups(data.days[date]);
    const group = groups.find(g => g.id === groupId);
    const next = index + delta;
    if (!group || next < 0 || next >= group.meals.length) return;
    const [name] = group.meals.splice(index, 1);
    group.meals.splice(next, 0, name);
    saveGroups(date, groups);
  }

  function shiftMealSlot(date, groupId, index, dir) {
    const groups = mealGroups(data.days[date]);
    const at = MEAL_SLOT_IDS.indexOf(groupId);
    const nextId = at === -1 ? (dir > 0 ? MEAL_SLOT_IDS[0] : undefined) : MEAL_SLOT_IDS[at + dir];
    if (!nextId) return;
    const from = groups.find(g => g.id === groupId);
    if (!from) return;
    const [name] = from.meals.splice(index, 1);
    if (!name) return;
    groups.find(g => g.id === nextId).meals.push(name);
    saveGroups(date, groups);
  }

  if (!data) return <div style={{ padding: rem(20), color: 'var(--text-3)' }}>Loading meals…</div>;

  return (
    <div style={s.wrap} ref={wrapRef}>
      {weeks.map(week => (
        <WeekSection
          key={week.key}
          week={week}
          todayMidnight={todayMidnight}
          days={data.days}
          isMobile={isMobile}
          onEmptyClick={(date, label, slot) => setAddMealTarget({ date, label, slot })}
          dragMeal={dragMeal}
          dragOver={dragOver}
          pressedMeal={pressedMeal}
          onMealPointerDown={handleMealPointerDown}
          onDragPointerMove={handleDragPointerMove}
          onDragPointerUp={handleDragPointerUp}
          onMealClick={handleMealClick}
          onMealReorder={reorderMeal}
          onMealShiftSlot={shiftMealSlot}
        />
      ))}

      {dragMeal && dragPos && (
        <div style={{ ...s.dragGhost, left: dragPos.x, top: dragPos.y }}>
          <Icon name="utensils" size={13} style={{ marginRight: rem(5), flexShrink: 0 }} />
          {dragMeal.mealName}
          {dragMeal.isPast && <span style={s.dragGhostCopyTag}>copy</span>}
        </div>
      )}

      {detailTarget && (
        <RecipeDetailModal
          date={detailTarget.date}
          mealName={detailTarget.mealName}
          onClose={() => setDetailTarget(null)}
          onRated={handleRated}
          hideSourceLink={hideRecipeSourceLinks}
        />
      )}

      {addMealTarget && (
        <AddMealModal
          date={addMealTarget.date}
          dateLabel={addMealTarget.label}
          slot={addMealTarget.slot || 'dinner'}
          onClose={() => setAddMealTarget(null)}
          onAdd={(name, slot) => addMeal(addMealTarget.date, name, slot)}
        />
      )}
    </div>
  );
}

const s = {
  tabWrap: { display: 'flex', flexDirection: 'column', height: '100%' },
  subNav: { display: 'flex', gap: rem(4), padding: rem('10px 16px 0 16px'), flexShrink: 0 },
  // Every side is its own longhand — NEVER the `border` shorthand — so that
  // borderBottom (the one border property that differs between states) is
  // never silently reset by an unrelated shorthand assignment. React skips
  // reapplying a style key whose value is unchanged from the last render;
  // mixing a shorthand with a longhand override caused a real stuck-value
  // bug here before, in both toggle directions.
  // Inset shadow along the bottom (inside edge) by default — reads as this
  // tab receding under the raised active tab/panel in front of it, like a
  // stack of physical index cards.
  subNavTab: {
    padding: rem('9px 18px'), fontSize: rem(15), fontWeight: 500,
    color: 'var(--text-3)', background: 'var(--bg)',
    borderTop: '0.5px solid var(--border)', borderLeft: '0.5px solid var(--border)', borderRight: '0.5px solid var(--border)',
    borderBottom: '0.5px solid var(--border)',
    borderRadius: '10px 10px 0 0', cursor: 'pointer', fontFamily: 'inherit',
    boxShadow: 'var(--tab-shadow-inset)',
  },
  // Color (bold blue) carries the "this one's selected" signal. No bottom
  // border, so the active tab visually connects into its own panel below
  // instead of being boxed off from it. Its own shadow moves to the outside
  // (lifting it above the row) instead of the inset used by inactive tabs —
  // same intensity as theirs, just cast outward instead of inward. The
  // shadow is biased upward (negative offset + negative spread) so it stays
  // on the top/sides only — nothing bleeds onto the bottom edge, so the tab
  // reads as genuinely attached to its page, not floating above it.
  subNavActive: {
    color: 'var(--blue)', fontWeight: 700, background: 'var(--surface)',
    borderBottom: 'none',
    boxShadow: 'var(--tab-shadow)',
  },
  tabBody: { flex: 1, overflow: 'hidden' },

  wrap: { padding: rem(20), overflowY: 'auto', height: '100%', display: 'flex', flexDirection: 'column' },
  // marginTop (not flex gap) separates sections — margins can't be squeezed by
  // a sibling that renders taller than expected at odd zoom levels the way a
  // flex gap can, so this is the harder guarantee against row/heading overlap.
  weekSection: { display: 'flex', flexDirection: 'column', flexShrink: 0, marginTop: rem(14) },
  weekHeading: {
    fontWeight: 600, color: 'var(--text-2)', marginBottom: rem(6), letterSpacing: '0.04em', textTransform: 'uppercase', fontSize: rem(13),
    fontFamily: 'var(--font-heading)', fontStyle: 'italic',
    // Belt-and-suspenders: sits above and paints over anything behind it, so
    // even if a taller row bleeds upward the label stays fully legible.
    position: 'relative', zIndex: 1, background: 'var(--surface)',
  },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: rem(8), alignItems: 'stretch' },
  gridMobile: { gridTemplateColumns: '1fr', gap: rem(8) },
  dayCard: { background: 'var(--surface)', borderRadius: 16, padding: rem(14), border: '0.5px solid var(--border)', minHeight: 130, boxShadow: 'var(--shadow-sm)', cursor: 'pointer' },
  dayCardMobile: { minHeight: 0 },
  dayCardDragOver: { outline: '2px dashed var(--blue)', outlineOffset: -2, background: 'rgba(60,126,195,0.12)' },
  dayCardPast: { opacity: 0.55 },
  dayLabel: { fontSize: rem(13), fontWeight: 700, letterSpacing: '0.07em', marginBottom: rem(8), display: 'flex', alignItems: 'center', gap: rem(6) },
  todayBadge: { fontSize: rem(10), padding: rem('2px 6px'), borderRadius: 20, fontWeight: 700 },
  mealContent: { display: 'flex', flexDirection: 'column', gap: rem(7) },
  // A day reads top to bottom in time order: one small heading per slot in use.
  slotGroup: { display: 'flex', flexDirection: 'column', gap: rem(4), borderRadius: 8 },
  slotGroupDrop: { background: 'rgba(60,126,195,0.10)', outline: '1px dashed var(--blue)', outlineOffset: 1 },
  slotLabel: {
    fontSize: rem(10), fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase',
    color: 'var(--text-3)', padding: '0 1px',
  },
  // Where the dragged pill would be dropped.
  dropLine: { height: 2, borderRadius: 2, background: 'var(--blue)', margin: '0 2px' },
  // An empty slot's landing strip, shown only while dragging.
  emptyDropZone: {
    height: rem(20), borderRadius: 5, border: '1px dashed var(--border-md)', background: 'var(--bg)',
  },
  mealPill: {
    fontSize: rem(13), padding: rem('4px 7px'), borderRadius: 5, fontWeight: 500, lineHeight: 1.3,
    display: 'flex', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between', gap: rem(4),
    cursor: 'pointer', touchAction: 'none',
    userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none',
    transition: 'transform 0.15s ease, box-shadow 0.15s ease, opacity 0.15s ease',
  },
  mealPillPressed: {
    transform: 'scale(1.06)', boxShadow: '0 6px 16px rgba(0,0,0,0.28)', cursor: 'grab', position: 'relative', zIndex: 2,
  },
  mealPillDragging: { opacity: 0.35, cursor: 'grabbing' },
  dragGhost: {
    position: 'fixed', zIndex: 2000, pointerEvents: 'none',
    transform: 'translate(-50%, -130%)', background: 'var(--surface)', color: 'var(--text-1)',
    padding: rem('6px 10px'), borderRadius: 8, fontSize: rem(13), fontWeight: 600,
    boxShadow: '0 8px 24px rgba(0,0,0,0.25)', border: '0.5px solid var(--border)',
    display: 'flex', alignItems: 'center', whiteSpace: 'nowrap',
  },
  dragGhostCopyTag: {
    marginLeft: rem(7), fontSize: rem(10), fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em',
    color: 'var(--blue)', border: '1px solid var(--blue)', borderRadius: 4, padding: rem('1px 4px'),
  },
  mealPillText: { flex: 1 },
  emptyMeal: { fontSize: rem(14), color: 'var(--text-3)', fontStyle: 'italic', paddingTop: rem(4), cursor: 'pointer' },
};
