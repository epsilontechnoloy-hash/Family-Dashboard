import { rem } from '../ui/scale';
import { onActivateKey } from '../ui/keyboard';
import { Fragment, useState, useEffect, useRef } from 'react';
import { api } from '../api';
import { attemptSave } from '../utils/saveRollback.mjs';
import { useScreenSize } from '../hooks/useScreenSize';
import SaveError from './SaveError';
import MealLibrary from './MealLibrary';
import Icon from './Icon';
import RecipeDetailModal from './RecipeDetailModal';
import AddMealModal from './AddMealModal';
import ScreenHeader from './ScreenHeader';
import { DOW_SHORT, toDateStr, addDays, formatDateRange, isSameDate, getThreeWeekRanges, formatLongDateOrdinal } from '../utils/weekDates';
import { useIsDarkTheme } from '../hooks/useIsDarkTheme';
import { accentText, onAccent } from '../utils/accentColor';
import { mealGroups, flattenGroups, MEAL_SLOT_IDS, MEAL_SLOTS } from '../utils/mealSlots';
import { normalizeName } from '../utils/pantryNeeds.mjs';

const MEAL_COLORS = ['#ef4444','#f59e0b','#10b981','#3b82f6','#8b5cf6','#ec4899','#06b6d4'];
const SLOT_LABELS = Object.fromEntries(MEAL_SLOTS.map(slot => [slot.id, slot.label]));

// "Mon 14" — short enough to sit inside an undo message.
function shortDayLabel(dateKey) {
  const d = new Date(`${dateKey}T00:00:00`);
  return `${DOW_SHORT[d.getDay()]} ${d.getDate()}`;
}

function describeMove(from, target) {
  const slot = target.slot || from.groupId;
  if (target.date !== from.date) return `Moved ${from.mealName} to ${shortDayLabel(target.date)}`;
  if (slot !== from.groupId) return `Moved ${from.mealName} to ${SLOT_LABELS[slot] || slot}`;
  return `Reordered ${from.mealName}`;
}

const MEALS_SUB_TABS = [
  { id: 'week',    label: 'Planner' },
  { id: 'library', label: 'Library' },
];

export default function Meals({ hideRecipeSourceLinks }) {
  const [subTab, setSubTab] = useState('week');

  return (
    <div style={s.tabWrap}>
      <div style={s.headerPad}>
        <ScreenHeader title="Meals" subtitle="Three weeks of dinners, planned." />
      </div>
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
  dragMeal, dragOver, pressedMeal, onMealPointerDown, onDragPointerMove, onDragPointerUp, onDragCancel, onMealClick,
  onMealReorder, onMealShiftSlot,
}) {
  const isDark = useIsDarkTheme();
  const dayDates = Array.from({ length: 7 }, (_, i) => addDays(week.start, i));
  // One line answers for the whole week; seven identical cell labels don't.
  const weekEmpty = dayDates.every(date => !((days[toDateStr(date)] || {}).meals || []).length);

  return (
    <div style={s.weekSection} data-week-key={week.key}>
      <div style={s.weekHeading}>{week.label} · {formatDateRange(week.start, week.end)}</div>
      {weekEmpty && <div style={s.emptyWeek}>Nothing planned this week.</div>}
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
                            onPointerCancel={() => onDragCancel()}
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
                )) : null}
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
// Long enough to notice the toast after looking back at the card you just
// changed, short enough that it doesn't sit on the planner all afternoon.
const UNDO_WINDOW_MS = 8000;

function WeekPlanner({ hideRecipeSourceLinks }) {
  const [data, setData] = useState(null);
  const [saveError, setSaveError] = useState('');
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

  // Planner edits are all one gesture away from being wrong — a drag that
  // lands on the neighbouring day, a slot nudged by the wrong arrow key, a
  // meal removed from a day — so the days a gesture touched are kept as they
  // were and one Undo puts them back. Only the newest gesture is kept.
  const [undo, setUndo] = useState(null); // { label, before: { date: { meals, mealSlots } }, restore, missing }
  const undoTimerRef = useRef(null);
  const [addingMissing, setAddingMissing] = useState(false);

  useEffect(() => () => {
    if (autoScrollRef.current.raf) cancelAnimationFrame(autoScrollRef.current.raf);
    clearTimeout(undoTimerRef.current);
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

  function daySnapshot(date) {
    const day = data.days[date];
    return { meals: [...(day?.meals || [])], mealSlots: { ...(day?.mealSlots || {}) } };
  }

  // Called before an edit with the days it will touch, so the snapshot is the
  // state the user is about to change (mealGroups hands back fresh arrays, so
  // the later splice and save can't reach into it). `restore` is for edits
  // that live outside a day — "Cooked" changes the pantry, not the plan.
  function rememberUndo(label, dates, restore = null, missing = []) {
    const before = {};
    for (const date of dates) before[date] = daySnapshot(date);
    setUndo({ label, before, restore, missing, missingAdded: false });
    clearTimeout(undoTimerRef.current);
    undoTimerRef.current = setTimeout(() => setUndo(null), UNDO_WINDOW_MS);
  }

  function putDays(snapshots) {
    setData(prev => {
      const days = { ...prev.days };
      for (const { date, meals, mealSlots } of snapshots) {
        days[date] = {
          ...(prev.days[date] || { meals: [], mealData: {} }),
          meals,
          mealSlots,
        };
      }
      return { days };
    });
  }

  // Show whole-day changes at once, save them in one request, and put the old
  // days back if the save fails.
  async function commitDayChange(next, previous) {
    putDays(next);
    const saved = await attemptSave(
      () => api.updateMeals(next),
      () => putDays(previous),
    );
    setSaveError(saved.ok ? '' : saved.error);
    return saved.ok;
  }

  async function undoLast() {
    if (!undo) return;
    clearTimeout(undoTimerRef.current);
    const { before, restore } = undo;
    setUndo(null);
    const dates = Object.keys(before);
    const next = dates.map(date => ({ date, ...before[date] }));
    const previous = dates.map(date => ({ date, ...daySnapshot(date) }));
    if (next.length && !(await commitDayChange(next, previous))) {
      // The undo did not stick, so keep the offer on screen to try again.
      setUndo(undo);
      return;
    }
    // Putting the pantry counts back is a server-side edit, not a snapshot.
    if (restore) {
      const restored = await attemptSave(() => restore());
      setSaveError(restored.ok ? '' : restored.error);
      return;
    }
    setSaveError('');
  }

  function handleRated(date, mealName, stars) {
    setData(prev => ({
      days: {
        ...prev.days,
        [date]: {
          ...(prev.days[date] || { meals: [] }),
          // Merge, so rating a night that's already marked "Doesn't need
          // shopping" doesn't drop the flag.
          mealData: { ...(prev.days[date]?.mealData || {}), [mealName]: { ...(prev.days[date]?.mealData?.[mealName] || {}), rated: true, stars } },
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

  // Escape (or the browser taking the pointer away) drops the meal where it
  // was rather than wherever the ghost happened to be. Escape is followed by
  // the click that ends the tap, so that one is swallowed or cancelling would
  // open the recipe modal; a cancelled pointer never produces a click, so it
  // must not leave a flag behind to eat the next real tap.
  function cancelDrag(swallowClick = false) {
    if (!dragInfoRef.current) return;
    clearTimeout(pressTimerRef.current);
    stopAutoScroll();
    dragInfoRef.current = null;
    dragStartRef.current = null;
    draggingRef.current = false;
    suppressClickRef.current = swallowClick;
    setDragMeal(null);
    setDragPos(null);
    setPressedMeal(null);
    setDropTarget(null);
  }

  useEffect(() => {
    if (!dragMeal && !pressedMeal) return;
    const onKey = e => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      cancelDrag(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dragMeal, pressedMeal]);

  // The ordered names plus which slot each is in, for every day the edit
  // touched. An edit shows at once, so a failed save must put every day back
  // before the error shows. One request and one server write keep a two-day
  // move from saving only one day.
  async function saveDays(entries) {
    const next = [];
    const previous = [];
    for (const { date, groups } of entries) {
      const { meals, mealSlots } = flattenGroups(groups);
      next.push({ date, meals, mealSlots });
      previous.push({ date, ...daySnapshot(date) });
    }
    if (!(await commitDayChange(next, previous))) setUndo(null);
  }

  function saveGroups(date, groups) {
    return saveDays([{ date, groups }]);
  }

  // Move between positions and slots in one go. The target index was measured
  // while the pill was still in its old place, so pulling it out of the same
  // group shifts that index down by one.
  function moveMeal(from, target) {
    const fromGroups = mealGroups(data.days[from.date]);
    const toGroups = target.date === from.date ? fromGroups : mealGroups(data.days[target.date]);

    const fromGroup = fromGroups.find(group => group.id === from.groupId);
    if (!fromGroup || fromGroup.meals[from.index] !== from.mealName) return;
    // Dropping a meal back on the spot it already occupies changes nothing, so
    // it gets no undo offer either.
    if (target.date === from.date && (target.slot || from.groupId) === from.groupId) {
      const atEnd = target.index === null || target.index === undefined;
      if (atEnd
        ? from.index === fromGroup.meals.length - 1
        : (target.index === from.index || target.index === from.index + 1)) return;
    }
    rememberUndo(describeMove(from, target), target.date === from.date ? [from.date] : [from.date, target.date]);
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
      saveDays([
        { date: from.date, groups: fromGroups },
        { date: target.date, groups: toGroups },
      ]);
    }
  }

  function copyMeal(toDate, mealName, slot, index) {
    const groups = mealGroups(data.days[toDate]);
    const group = groups.find(g => g.id === (slot || 'anytime')) || groups[groups.length - 1];
    const at = index === null || index === undefined ? group.meals.length : Math.min(index, group.meals.length);
    rememberUndo(`Added ${mealName} to ${shortDayLabel(toDate)}`, [toDate]);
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
    rememberUndo(`Reordered ${group.meals[index]}`, [date]);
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
    const mealName = from.meals[index];
    if (!mealName) return;
    rememberUndo(`Moved ${mealName} to ${SLOT_LABELS[nextId]}`, [date]);
    from.meals.splice(index, 1);
    groups.find(g => g.id === nextId).meals.push(mealName);
    saveGroups(date, groups);
  }

  // The non-drag ways to take a meal off a day or put it on another one — the
  // only path for keyboard and screen-reader users, and a one-handed option on
  // a phone. Both land in the same Undo as a drag does.
  function removeFromDay(date, mealName) {
    const groups = mealGroups(data.days[date]);
    const group = groups.find(g => g.meals.includes(mealName));
    if (!group) return;
    rememberUndo(`Removed ${mealName} from ${shortDayLabel(date)}`, [date]);
    group.meals.splice(group.meals.indexOf(mealName), 1);
    saveGroups(date, groups);
    setDetailTarget(null);
  }

  // Cooking takes one of each counted ingredient off the pantry and reports
  // what moved; the day itself doesn't change. Undo sends the old counts back
  // to add, and a supplied count wins, so the shelf ends up exactly as it was.
  function handleCooked(res) {
    const taken = res.taken || [];
    const kept = res.kept || [];
    // What the dish needed and the pantry didn't have — the toast offers to buy
    // it, because this is the moment someone noticed it was missing.
    const missing = res.missing || [];
    setDetailTarget(null);
    rememberUndo(
      taken.length
        ? `Took ${taken.length} off the pantry${kept.length ? ' · left the spices alone' : ''}`
        : 'Nothing counted came off the pantry',
      [],
      taken.length
        ? () => Promise.all(taken.map(item =>
            api.addToPantry({ name: item.name, quantity: item.quantity, unit: item.unit })))
        : null,
      missing
    );
  }

  // Skipping what is already on the list keeps the same rule the pantry page
  // uses, so cooking the same dinner twice doesn't double the row. The add
  // route appends, so a double tap would otherwise add everything twice.
  async function addMissingToList() {
    if (!undo || !undo.missing || !undo.missing.length || addingMissing) return;
    setAddingMissing(true);
    try {
      const list = await api.getShoppingList();
      const listed = new Set((list.items || []).map(item => normalizeName(item.name)));
      const toAdd = undo.missing.filter(name => !listed.has(normalizeName(name)));
      if (toAdd.length) {
        const saved = await attemptSave(() => api.addToShoppingList(
          toAdd.map(name => ({ name, amount: null, unit: '' })),
          'Meal plan'
        ));
        if (!saved.ok) {
          setSaveError(saved.error);
          return;
        }
      }
      setSaveError('');
      setUndo(prev => (prev ? { ...prev, missingAdded: true } : prev));
    } catch (err) {
      console.error(err);
      setSaveError(err && err.message ? err.message : 'That change was not saved. Try again.');
    } finally {
      setAddingMissing(false);
    }
  }

  // Per-night, not per-recipe: leftovers or a takeaway reuse a meal's name
  // without its ingredients being shopped for.
  function setNoPantry(date, mealName, noPantry) {
    const day = data.days[date] || { meals: [], mealData: {} };
    const mealData = { ...(day.mealData || {}) };
    const entry = { ...(mealData[mealName] || {}) };
    if (noPantry) entry.noPantry = true;
    else delete entry.noPantry;
    if (Object.keys(entry).length > 0) mealData[mealName] = entry;
    else delete mealData[mealName];
    setData(prev => ({ days: { ...prev.days, [date]: { ...day, mealData } } }));
    return api.setMealNoPantry(date, mealName, noPantry).catch(err => {
      // The switch in the modal is turned back by the caller; the planner's copy
      // has to follow, or the next open would show the flag as saved.
      setData(prev => ({ days: { ...prev.days, [date]: { ...day, mealData: day.mealData || {} } } }));
      throw err;
    });
  }

  function moveToDay(fromDate, mealName, toDate) {
    const fromGroups = mealGroups(data.days[fromDate]);
    const group = fromGroups.find(g => g.meals.includes(mealName));
    if (!group) return;
    setDetailTarget(null);
    if (toDate === fromDate) return;
    const slot = group.id;
    rememberUndo(`Moved ${mealName} to ${shortDayLabel(toDate)}`, [fromDate, toDate]);
    group.meals.splice(group.meals.indexOf(mealName), 1);
    const toGroups = mealGroups(data.days[toDate]);
    const target = toGroups.find(g => g.id === slot) || toGroups[toGroups.length - 1];
    target.meals.push(mealName);
    saveDays([
      { date: fromDate, groups: fromGroups },
      { date: toDate, groups: toGroups },
    ]);
  }

  if (!data) return <div style={{ padding: rem(20), color: 'var(--text-3)' }}>Loading meals…</div>;

  // What "Move to day…" offers: today onward, inside the range the planner has
  // loaded. Past days are history — the same reason a drag off one copies.
  const moveDays = [];
  for (let d = todayMidnight; d <= weeks[weeks.length - 1].end; d = addDays(d, 1)) {
    const dateKey = toDateStr(d);
    moveDays.push({ dateKey, label: shortDayLabel(dateKey) });
  }

  return (
    <div style={s.wrap} ref={wrapRef}>
      <SaveError message={saveError} style={{ marginBottom: rem(4), position: 'sticky', top: 0, zIndex: 3 }} />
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
          onDragCancel={cancelDrag}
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
          moveDays={detailTarget.isPast ? undefined : moveDays.filter(d => d.dateKey !== detailTarget.date)}
          onMove={detailTarget.isPast ? undefined : dateKey => moveToDay(detailTarget.date, detailTarget.mealName, dateKey)}
          onRemove={detailTarget.isPast ? undefined : () => removeFromDay(detailTarget.date, detailTarget.mealName)}
          noPantry={Boolean(data.days[detailTarget.date]?.mealData?.[detailTarget.mealName]?.noPantry)}
          onToggleNoPantry={detailTarget.isPast ? undefined : next => setNoPantry(detailTarget.date, detailTarget.mealName, next)}
          onCooked={detailTarget.isPast ? undefined : handleCooked}
        />
      )}

      {undo && (
        <div style={s.undoToast} role="status">
          <span style={s.undoToastText}>{undo.label}</span>
          {/* A "Cooked" that found nothing counted still reports, but there is
              nothing to put back, so it offers no Undo. */}
          {(undo.restore || Object.keys(undo.before).length > 0) && (
            <button style={s.undoBtn} onClick={undoLast} aria-label={`Undo: ${undo.label}`}>
              <Icon name="rotate-ccw" size={14} style={{ display: 'inline-block', verticalAlign: '-2px', marginRight: rem(4) }} />
              Undo
            </button>
          )}
          {undo.missing && undo.missing.length > 0 && (
            undo.missingAdded ? (
              <span style={s.undoToastDone}>On the shopping list</span>
            ) : (
              <button style={s.undoToastAlt} onClick={addMissingToList} disabled={addingMissing}>
                Add {undo.missing.length} to list
              </button>
            )
          )}
        </div>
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
  headerPad: { padding: rem('20px 20px 0') },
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
  emptyWeek: { fontSize: rem(13), color: 'var(--text-3)', fontStyle: 'italic', marginBottom: rem(8) },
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
  // Fixed to the viewport rather than the scrolling planner, so it stays put
  // while the list auto-scrolls and keeps its Undo reachable over a modal.
  undoToast: {
    position: 'fixed', left: '50%', bottom: rem(20), transform: 'translateX(-50%)', zIndex: 1100,
    display: 'flex', alignItems: 'center', gap: rem(12), maxWidth: 'calc(100vw - 32px)',
    padding: rem('9px 10px 9px 14px'), borderRadius: 12, background: 'var(--surface)',
    border: '0.5px solid var(--border)', boxShadow: '0 10px 30px rgba(0,0,0,0.18)',
  },
  undoToastText: { fontSize: rem(14), fontWeight: 600, color: 'var(--text-1)', minWidth: 0 },
  undoBtn: {
    flexShrink: 0, display: 'inline-flex', alignItems: 'center', padding: rem('7px 12px'),
    borderRadius: 8, border: 'none', background: 'var(--blue-fill)', color: 'var(--on-blue)',
    fontSize: rem(14), fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
  },
  undoToastAlt: {
    flexShrink: 0, padding: rem('7px 12px'), borderRadius: 8,
    border: '0.5px solid var(--border)', background: 'var(--bg)', color: 'var(--text-1)',
    fontSize: rem(14), fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
  },
  undoToastDone: { flexShrink: 0, fontSize: rem(13), color: 'var(--text-3)' },
  mealPillText: { flex: 1 },

};
