import { rem } from '../ui/scale';
import { onActivateKey } from '../ui/keyboard';
import { useState, useEffect, useCallback } from 'react';
import { api } from '../api';
import { useScreenSize } from '../hooks/useScreenSize';
import { DOW_SHORT, toDateStr, addDays, formatDateRange, isSameDate, getThreeWeekRanges } from '../utils/weekDates';
import { useIsDarkTheme } from '../hooks/useIsDarkTheme';
import { accentText, onAccent } from '../utils/accentColor';
import { workoutBadgeChip, workoutBadgeCardLine, workoutNextLabel } from '../utils/achievementText.mjs';
import { workoutCheer } from '../utils/celebration.mjs';
import { attemptSave } from '../utils/saveRollback.mjs';
import Avatar from './Avatar';
import CelebrationShell from './CelebrationShell';
import Icon from './Icon';
import SaveError from './SaveError';
import ExerciseForm from './ExerciseForm';
import RemoveButton from './RemoveButton';
import ScreenHeader from './ScreenHeader';

const DAY_COLORS = ['#ef4444','#f59e0b','#10b981','#3b82f6','#8b5cf6','#ec4899','#06b6d4'];
const EQUIPMENT_ICONS = { 'Treadmill': 'footprints', 'Air Bike': 'activity', 'Dumbbells': 'dumbbell' };

function equipmentIcon(name) {
  return EQUIPMENT_ICONS[name] || 'dumbbell';
}

function groupByEquipment(exercises) {
  const map = {};
  for (const ex of exercises) {
    if (!map[ex.equipment]) map[ex.equipment] = [];
    map[ex.equipment].push(ex);
  }
  return map;
}

function formatEntryDetail(entry) {
  if (entry.type === 'strength') {
    const parts = [];
    if (entry.sets) parts.push(`${entry.sets} sets`);
    if (entry.reps) parts.push(`× ${entry.reps} reps`);
    if (entry.weight) parts.push(`@ ${entry.weight} lbs`);
    return parts.join(' ') || 'Strength';
  }
  const parts = [];
  if (entry.duration) parts.push(`${entry.duration} min`);
  if (entry.distance) parts.push(`${entry.distance} mi`);
  return parts.join(' · ') || 'Cardio';
}

export default function Workouts() {
  const [people, setPeople] = useState(null);
  const [personId, setPersonId] = useState(null);
  const [library, setLibrary] = useState(null);
  const [data, setData] = useState(null);
  const [addTarget, setAddTarget] = useState(null); // dateKey
  // An exercise that failed to save keeps its old tick, and this says why.
  const [saveError, setSaveError] = useState('');
  // Workout badge items per person, in the same shape the Achievements tab
  // lists: earned chips plus the first locked badge to aim for.
  const [badges, setBadges] = useState({});
  // The card for a badge just earned; null when nothing is on screen.
  const [celebration, setCelebration] = useState(null);
  const dismissCelebration = useCallback(() => setCelebration(null), []);
  const { isMobile, isLarge } = useScreenSize();
  // A whole week is seven cards, but seven across only works with room for a
  // readable exercise entry in each; below that the week folds to two rows.
  const columns = isMobile ? 1 : isLarge ? 7 : 4;

  const today = new Date();
  const todayMidnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const weeks = getThreeWeekRanges(today);

  useEffect(() => {
    api.people().then(res => {
      // Anyone in the household can have a plan — kids included. "Family" is a
      // group used for shared chores, so it isn't a person who trains.
      const list = (res.people || []).filter(p => p.type !== 'group');
      setPeople(list);
      setPersonId(list[0]?.id ?? null);
    }).catch(console.error);
  }, []);

  useEffect(() => {
    api.getExerciseLibrary().then(setLibrary).catch(console.error);
  }, []);

  function loadWorkouts() {
    api.getWorkouts(toDateStr(weeks[0].start), toDateStr(weeks[2].end)).then(res => {
      setData(res);
      setBadges(res.badges || {});
    }).catch(console.error);
  }

  useEffect(() => {
    loadWorkouts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function toggleEntry(dateKey, entryId) {
    // The tick only moves once the save lands, so a failed one stays unticked.
    const saved = await attemptSave(() => api.toggleWorkoutExercise(dateKey, personId, entryId));
    if (!saved.ok) {
      setSaveError(saved.error);
      return;
    }
    setSaveError('');
    const res = saved.value;
    setData(prev => ({
      days: {
        ...prev.days,
        [dateKey]: {
          ...prev.days[dateKey],
          [personId]: (prev.days[dateKey]?.[personId] || []).map(e =>
            e.id !== entryId ? e : { ...e, done: !e.done, doneAt: !e.done ? new Date().toISOString() : null }
          ),
        },
      },
    }));
    if (res.badges) setBadges(prev => ({ ...prev, [personId]: res.badges }));
    if (res.newBadge) {
      const person = people.find(p => p.id === personId);
      if (person) setCelebration({ person, badge: res.newBadge });
    }
  }

  async function deleteEntry(dateKey, entryId) {
    await api.deleteWorkoutExercise(dateKey, personId, entryId);
    setData(prev => ({
      days: {
        ...prev.days,
        [dateKey]: {
          ...prev.days[dateKey],
          [personId]: (prev.days[dateKey]?.[personId] || []).filter(e => e.id !== entryId),
        },
      },
    }));
  }

  async function addEntry(dateKey, exerciseId, fields) {
    const res = await api.addWorkoutExercise(dateKey, personId, exerciseId, fields);
    setData(prev => {
      const day = prev.days[dateKey] || {};
      const personEntries = day[personId] || [];
      return { days: { ...prev.days, [dateKey]: { ...day, [personId]: [...personEntries, res.entry] } } };
    });
  }

  if (!people || !data || !library) return <div style={{ padding: rem(20), color: 'var(--text-3)' }}>Loading workouts…</div>;
  if (!people.length) return <div style={{ padding: rem(20), color: 'var(--text-3)' }}>Add family members in Manage → Family to plan workouts.</div>;

  return (
    <div style={s.tabWrap}>
      <div style={s.headerPad}>
        <ScreenHeader title="Workouts" subtitle="Each person's plan for the next three weeks." />
      </div>
      <div style={s.subNav}>
        {people.map(p => (
          <button
            key={p.id}
            style={{ ...s.subNavTab, ...(personId === p.id ? s.subNavActive : {}) }}
            onClick={() => setPersonId(p.id)}
          >
            {p.name}'s Plan
          </button>
        ))}
      </div>

      <div style={s.wrap}>
        <WorkoutBadges items={badges[personId] || []} />
        <SaveError message={saveError} />
        {weeks.map(week => (
          <WeekSection
            key={week.key}
            week={week}
            todayMidnight={todayMidnight}
            days={data.days}
            personId={personId}
            library={library}
            isMobile={isMobile}
            columns={columns}
            onToggle={toggleEntry}
            onDelete={deleteEntry}
            onAddClick={dateKey => setAddTarget(dateKey)}
          />
        ))}
      </div>

      {addTarget && (
        <ExercisePickerModal
          library={library}
          date={addTarget}
          onClose={() => setAddTarget(null)}
          onAdd={addEntry}
          onExerciseAdded={exercise => setLibrary(prev => ({ exercises: [...prev.exercises, exercise] }))}
          onExerciseRemoved={id => setLibrary(prev => ({ exercises: prev.exercises.filter(e => e.id !== id) }))}
          onExerciseUpdated={updated => {
            setLibrary(prev => ({ exercises: prev.exercises.map(e => (e.id === updated.id ? updated : e)) }));
            // An edit rewrites the planned entries' copy of the name, so re-read them.
            loadWorkouts();
          }}
        />
      )}

      {celebration && <WorkoutCelebration celebration={celebration} onDismiss={dismissCelebration} />}
    </div>
  );
}

// Earned workout badges and the next locked one, in the same chip style as the
// chore badges on the Chores board.
function WorkoutBadges({ items }) {
  const earned = items.filter(a => a.earned);
  const next = items.find(a => !a.earned);
  if (earned.length === 0 && !next) return null;
  return (
    <div style={s.badgeRow}>
      {earned.map(a => (
        <span key={a.id} style={s.badgeChip}>{workoutBadgeChip(a)}</span>
      ))}
      {next && <span style={s.nextBadgeChip}>{workoutNextLabel(next)}</span>}
    </div>
  );
}

// The card for a workout badge just earned, with the same frame, confetti and
// auto-dismiss as the chore celebrations.
function WorkoutCelebration({ celebration, onDismiss }) {
  const isDark = useIsDarkTheme();
  const { person, badge } = celebration;
  const nameColor = accentText(person.color, isDark, 4.5, 0.08);
  return (
    <CelebrationShell
      accentColor={person.color}
      buttonTextColor={onAccent(person.color)}
      particleCount={44}
      labelledBy="workout-done-title"
      describedBy="workout-done-desc"
      onDismiss={onDismiss}
    >
      <div className="all-done-avatar" style={{ '--accent': person.color }}>
        <Avatar person={person} size={76} />
      </div>
      <div id="workout-done-title" style={{ ...s.celebrationTitle, color: nameColor }}>
        {person.name} finished a workout!
      </div>
      <div id="workout-done-desc" style={s.celebrationDesc}>
        <div style={s.celebrationCheer}>{workoutCheer(person.name, toDateStr(new Date()))}</div>
        <div style={s.celebrationBadge}>{workoutBadgeCardLine(badge)}</div>
      </div>
    </CelebrationShell>
  );
}

function WeekSection({ week, todayMidnight, days, personId, library, isMobile, columns, onToggle, onDelete, onAddClick }) {
  const isDark = useIsDarkTheme();
  const dayDates = Array.from({ length: 7 }, (_, i) => addDays(week.start, i));
  // One line answers for the whole week; seven identical cell labels don't.
  const weekEmpty = dayDates.every(date => ((days[toDateStr(date)] || {})[personId] || []).length === 0);
  const equipmentById = {};
  library.exercises.forEach(ex => { equipmentById[ex.id] = ex.equipment; });

  return (
    <div style={s.weekSection}>
      <div style={s.weekHeading}>{week.label} · {formatDateRange(week.start, week.end)}</div>
      {weekEmpty && <div style={s.emptyWeek}>Nothing planned this week.</div>}
      <div style={{ ...s.grid, gridTemplateColumns: `repeat(${columns}, 1fr)` }}>
        {dayDates.map((date, i) => {
          const dateKey = toDateStr(date);
          const entries = days[dateKey]?.[personId] || [];
          const isToday = isSameDate(date, todayMidnight);
          const color = DAY_COLORS[i];
          const accent = accentText(color, isDark, 4.5, 0.05);
          return (
            <div
              key={dateKey}
              style={{
                ...s.dayCard,
                ...(isMobile ? s.dayCardMobile : {}),
                ...(isToday ? { border: `2px solid ${color}`, background: color + '0d' } : {}),
              }}
            >
              <div style={{ ...s.dayLabel, color: accent }}>
                {DOW_SHORT[i]} {date.getDate()}
                {isToday && <span style={{ ...s.todayBadge, background: color, color: onAccent(color) }}>Today</span>}
              </div>
              <div style={s.exerciseList}>
                {entries.length ? (
                  entries.map(entry => (
                    <div
                      key={entry.id}
                      role="checkbox"
                      tabIndex={0}
                      aria-checked={!!entry.done}
                      aria-label={entry.exerciseName}
                      style={{ ...s.exerciseCard, ...(entry.done ? s.exerciseCardDone : {}) }}
                      onClick={() => onToggle(dateKey, entry.id)}
                      onKeyDown={e => {
                        // The remove button inside is its own control — a key press
                        // on it must not also tick the entry off (and vice versa).
                        if (e.target !== e.currentTarget) return;
                        onActivateKey(e, () => onToggle(dateKey, entry.id));
                      }}
                    >
                      <span style={s.exerciseIcon}><Icon name={equipmentIcon(equipmentById[entry.exerciseId])} size={14} /></span>
                      <div style={s.exerciseInfo}>
                        <div style={{ ...s.exerciseName, ...(entry.done ? s.doneText : {}) }}>{entry.exerciseName}</div>
                        <div style={s.exerciseDetail}>{formatEntryDetail(entry)}</div>
                      </div>
                      <RemoveButton
                        onConfirm={() => onDelete(dateKey, entry.id)}
                        title={`Remove ${entry.exerciseName} from ${DOW_SHORT[i]}`}
                        icon="x"
                        size={15}
                        style={s.exerciseDeleteBtn}
                        stopPropagation
                        confirmIcon="check"
                      />
                      <div style={{ ...s.check, ...(entry.done ? s.checkDone : {}) }}>
                        {entry.done && <Icon name="check" size={14} style={{ color: 'white' }} />}
                      </div>
                    </div>
                  ))
                ) : null}
              </div>
              <button style={s.addExerciseBtn} onClick={() => onAddClick(dateKey)}>+ Add exercise</button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ExercisePickerModal({ library, date, onClose, onAdd, onExerciseAdded, onExerciseRemoved, onExerciseUpdated }) {
  const [selected, setSelected] = useState(null);
  const [fields, setFields] = useState({ sets: 3, reps: 10, weight: '', duration: 20, distance: '' });
  const [saving, setSaving] = useState(false);
  const [showNewForm, setShowNewForm] = useState(false);
  const [editing, setEditing] = useState(null);
  const hasLibrary = library.exercises.length > 0;

  function selectExercise(ex) {
    setSelected(ex);
    setFields(ex.type === 'strength'
      ? { sets: 3, reps: 10, weight: '' }
      : { duration: 20, distance: '' });
  }

  async function removeExercise(ex) {
    await api.deleteExercise(ex.id);
    onExerciseRemoved(ex.id);
  }

  function handleExerciseAdded(exercise) {
    onExerciseAdded(exercise);
    setShowNewForm(false);
    // Straight into the entry fields — creating one from here means using it.
    selectExercise(exercise);
  }

  async function handleAdd() {
    if (!selected) return;
    setSaving(true);
    try {
      const payload = selected.type === 'strength'
        ? { sets: Number(fields.sets) || 0, reps: Number(fields.reps) || 0, weight: Number(fields.weight) || 0 }
        : { duration: Number(fields.duration) || 0, distance: fields.distance !== '' ? Number(fields.distance) : undefined };
      await onAdd(date, selected.id, payload);
      onClose();
    } catch (err) {
      console.error(err);
    } finally {
      setSaving(false);
    }
  }

  const grouped = groupByEquipment(library.exercises);

  return (
    <div style={s.overlay} onClick={onClose}>
      <div style={s.detailModal} onClick={e => e.stopPropagation()}>
        <div style={s.modalHead}>
          <div style={s.modalTitle}>{editing ? 'Edit Exercise' : selected ? selected.name : 'Add Exercise'}</div>
          <div style={s.headActions}>
            {/* Only worth collapsing once there is a library to pick from. */}
            {!selected && !editing && hasLibrary && (
              <button style={s.newExerciseBtn} onClick={() => setShowNewForm(v => !v)}>
                {!showNewForm && <Icon name="plus" size={13} />}
                {showNewForm ? 'Cancel' : 'New exercise'}
              </button>
            )}
            <button style={s.closeBtn} onClick={onClose} aria-label="Close"><Icon name="x" size={18} /></button>
          </div>
        </div>

        {editing ? (
          <div>
            <button style={s.backBtn} onClick={() => setEditing(null)}><Icon name="chevron-left" size={16} /> Back to exercises</button>
            <ExerciseForm
              key={editing.id}
              exercise={editing}
              onSaved={updated => { onExerciseUpdated(updated); setEditing(null); }}
              onCancel={() => setEditing(null)}
            />
          </div>
        ) : !selected ? (
          <div>
            {!hasLibrary && (
              <div style={s.emptySmall}>No exercises in your library yet. Create one below and it shows up here.</div>
            )}
            {(showNewForm || !hasLibrary) && (
              <div style={s.detailSection}>
                <ExerciseForm onSaved={handleExerciseAdded} />
              </div>
            )}
            {Object.entries(grouped).map(([equipment, exercises]) => (
              <div key={equipment} style={s.detailSection}>
                <div style={s.label}><Icon name={equipmentIcon(equipment)} size={15} /> {equipment}</div>
                <div style={s.exercisePickList}>
                  {exercises.map(ex => (
                    <div key={ex.id} style={s.exercisePickItem}>
                      <button style={s.exercisePickName} onClick={() => selectExercise(ex)}>{ex.name}</button>
                      <button
                        style={s.editExBtn}
                        onClick={() => setEditing(ex)}
                        title={`Edit ${ex.name}`}
                        aria-label={`Edit ${ex.name}`}
                      >
                        <Icon name="pencil" size={12} />
                      </button>
                      <RemoveButton
                        onConfirm={() => removeExercise(ex)}
                        title={`Remove ${ex.name} from the library`}
                        icon="x"
                        size={12}
                        style={s.removeExBtn}
                      />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div>
            <button style={s.backBtn} onClick={() => setSelected(null)}><Icon name="chevron-left" size={16} /> Back to exercises</button>
            {selected.type === 'strength' ? (
              <div style={s.fieldsGrid}>
                <label style={s.fieldLabel}>
                  Sets
                  <input style={s.fieldInput} type="number" value={fields.sets} onChange={e => setFields(f => ({ ...f, sets: e.target.value }))} />
                </label>
                <label style={s.fieldLabel}>
                  Reps
                  <input style={s.fieldInput} type="number" value={fields.reps} onChange={e => setFields(f => ({ ...f, reps: e.target.value }))} />
                </label>
                <label style={s.fieldLabel}>
                  Weight (lbs)
                  <input style={s.fieldInput} type="number" value={fields.weight} onChange={e => setFields(f => ({ ...f, weight: e.target.value }))} />
                </label>
              </div>
            ) : (
              <div style={s.fieldsGrid}>
                <label style={s.fieldLabel}>
                  Duration (min)
                  <input style={s.fieldInput} type="number" value={fields.duration} onChange={e => setFields(f => ({ ...f, duration: e.target.value }))} />
                </label>
                <label style={s.fieldLabel}>
                  Distance (mi, optional)
                  <input style={s.fieldInput} type="number" value={fields.distance} onChange={e => setFields(f => ({ ...f, distance: e.target.value }))} />
                </label>
              </div>
            )}
            <button style={s.rateSubmitBtn} onClick={handleAdd} disabled={saving}>
              {saving ? 'Adding…' : 'Add to day'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

const s = {
  tabWrap: { display: 'flex', flexDirection: 'column', height: '100%' },
  headerPad: { padding: rem('20px 20px 0') },
  // Wraps because every family member gets a tab, not just the two adults.
  subNav: { display: 'flex', flexWrap: 'wrap', gap: rem(4), padding: rem('10px 16px 0 16px'), flexShrink: 0 },
  subNavTab: {
    padding: rem('9px 18px'), fontSize: rem(15), fontWeight: 500,
    color: 'var(--text-2)', background: 'var(--surface)',
    border: '0.5px solid var(--border)', borderBottom: 'none',
    borderRadius: '10px 10px 0 0', cursor: 'pointer', fontFamily: 'inherit',
  },
  subNavActive: { color: 'var(--blue)', background: 'var(--bg)' },

  wrap: { padding: rem(20), overflowY: 'auto', height: '100%', display: 'flex', flexDirection: 'column', gap: rem(22) },
  // flexShrink: 0 matters once a week wraps to two rows — without it the
  // sections shrink below their content and overlap the next week's heading.
  weekSection: { display: 'flex', flexDirection: 'column', minHeight: 0, flexShrink: 0 },
  weekHeading: {
    fontWeight: 600, color: 'var(--text-2)', marginBottom: rem(14), letterSpacing: '0.04em', textTransform: 'uppercase', fontSize: rem(13),
    fontFamily: 'var(--font-heading)', fontStyle: 'italic',
  },
  emptyWeek: { fontSize: rem(13), color: 'var(--text-3)', fontStyle: 'italic', marginBottom: rem(8) },
  grid: { display: 'grid', gap: rem(8) },
  dayCard: { background: 'var(--surface)', borderRadius: 16, padding: rem(14), border: '0.5px solid var(--border)', minHeight: 130, boxShadow: 'var(--shadow-sm)', display: 'flex', flexDirection: 'column' },
  dayCardMobile: { minHeight: 0 },
  dayLabel: { fontSize: rem(13), fontWeight: 700, letterSpacing: '0.07em', marginBottom: rem(8), display: 'flex', alignItems: 'center', gap: rem(6) },
  todayBadge: { fontSize: rem(10), padding: rem('2px 6px'), borderRadius: 20, fontWeight: 700 },

  exerciseList: { display: 'flex', flexDirection: 'column', gap: rem(6), flex: 1 },
  exerciseCard: {
    display: 'flex', alignItems: 'center', gap: rem(5), padding: rem('5px 6px'), borderRadius: 8,
    background: 'var(--bg)', border: '0.5px solid var(--border)', cursor: 'pointer',
  },
  exerciseCardDone: { background: 'var(--surface2)' },
  exerciseIcon: { fontSize: rem(14), flexShrink: 0 },
  exerciseInfo: { flex: 1, minWidth: 0 },
  exerciseName: { fontSize: rem(12), fontWeight: 600, color: 'var(--text-1)', lineHeight: 1.3 },
  exerciseDetail: { fontSize: rem(11), color: 'var(--text-3)', lineHeight: 1.3 },
  doneText: { textDecoration: 'line-through', color: 'var(--text-3)' },
  exerciseDeleteBtn: {
    border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--text-3)',
    padding: rem(2), lineHeight: 1, flexShrink: 0, display: 'flex', alignItems: 'center',
  },
  check: { width: 18, height: 18, borderRadius: 5, border: '2px solid var(--border-md)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, transition: 'all 0.15s' },
  checkDone: { background: '#22c55e', borderColor: '#22c55e' },


  addExerciseBtn: {
    marginTop: rem(8), padding: rem('6px 8px'), borderRadius: 8, border: '1px dashed var(--border-md)',
    background: 'transparent', color: 'var(--text-2)', fontSize: rem(12), fontWeight: 600, cursor: 'pointer',
  },

  badgeRow: { display: 'flex', gap: rem(4), flexWrap: 'wrap' },
  badgeChip: {
    fontSize: rem(11), fontWeight: 700, color: 'var(--text-2)',
    background: 'var(--surface)', border: '0.5px solid var(--border)',
    borderRadius: 99, padding: rem('2px 7px'),
  },
  // The next badge still to earn stays quieter than the ones already held.
  nextBadgeChip: {
    fontSize: rem(11), fontWeight: 600, color: 'var(--text-3)',
    background: 'transparent', border: '1px dashed var(--border-md)',
    borderRadius: 99, padding: rem('2px 7px'),
  },
  celebrationTitle: {
    position: 'relative',
    fontSize: rem(22), fontWeight: 800, textAlign: 'center',
    fontFamily: 'var(--font-heading)',
    maxWidth: '100%', overflowWrap: 'break-word',
  },
  celebrationDesc: {
    position: 'relative',
    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: rem(6),
    color: 'var(--text-2)', textAlign: 'center', maxWidth: 320,
  },
  celebrationCheer: { fontSize: rem(15), fontWeight: 700, color: 'var(--text-1)' },
  celebrationBadge: {
    fontSize: rem(13), fontWeight: 700, color: 'var(--text-1)',
    background: 'var(--surface2)', borderRadius: 99, padding: rem('3px 10px'),
  },

  overlay: {
    position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)',
    display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000,
  },
  detailModal: {
    background: 'var(--surface)', borderRadius: 16, padding: rem(20),
    width: rem(460), maxWidth: '92vw', maxHeight: '86vh', overflowY: 'auto',
    boxShadow: '0 12px 40px rgba(0,0,0,0.25)',
  },
  // Wraps so a narrow phone drops the actions to their own row instead of
  // squeezing the title and the pill into two lines each.
  modalHead: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: rem(8), marginBottom: rem(8) },
  headActions: { display: 'flex', alignItems: 'center', gap: rem(10), flexShrink: 0, marginLeft: 'auto' },
  newExerciseBtn: {
    display: 'flex', alignItems: 'center', gap: rem(5),
    padding: rem('5px 11px'), borderRadius: 20, border: '0.5px solid var(--border)', background: 'var(--surface2)',
    color: 'var(--text-2)', fontSize: rem(13), fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap',
  },
  modalTitle: { fontSize: rem(18), fontWeight: 700, color: 'var(--text-1)', minWidth: 0 },
  closeBtn: { border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--text-3)', display: 'flex', alignItems: 'center' },

  detailSection: { marginBottom: rem(18) },
  label: {
    display: 'flex', alignItems: 'center', gap: rem(6), fontSize: rem(13), fontWeight: 700, color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: rem(8),
    fontFamily: 'var(--font-heading)', fontStyle: 'italic',
  },
  exercisePickList: { display: 'flex', flexWrap: 'wrap', gap: rem(6) },
  exercisePickItem: {
    display: 'flex', alignItems: 'center', borderRadius: 20,
    border: '0.5px solid var(--border)', background: 'var(--bg)',
  },
  exercisePickName: {
    padding: rem('9px 4px 9px 12px'), border: 'none', background: 'transparent',
    color: 'var(--text-1)', fontSize: rem(14), cursor: 'pointer', fontFamily: 'inherit',
  },
  // Square 32px targets: at 25px these two icons sat flush together and a thumb
  // could not tell them apart.
  removeExBtn: {
    width: rem(32), height: rem(32), padding: 0, border: 'none', background: 'transparent',
    cursor: 'pointer', color: 'var(--text-3)', display: 'flex', alignItems: 'center', justifyContent: 'center',
  },
  editExBtn: {
    width: rem(32), height: rem(32), padding: 0, border: 'none', background: 'transparent',
    cursor: 'pointer', color: 'var(--text-3)', display: 'flex', alignItems: 'center', justifyContent: 'center',
  },
  emptySmall: { fontSize: rem(14), color: 'var(--text-3)', fontStyle: 'italic', padding: rem('4px 0'), marginBottom: rem(14) },

  backBtn: {
    display: 'flex', alignItems: 'center', gap: rem(4),
    border: 'none', background: 'transparent', color: 'var(--blue)', fontSize: rem(14),
    cursor: 'pointer', padding: 0, marginBottom: rem(16), fontFamily: 'inherit', fontWeight: 600,
  },
  fieldsGrid: { display: 'flex', flexDirection: 'column', gap: rem(12), marginBottom: rem(16) },
  fieldLabel: { display: 'flex', flexDirection: 'column', gap: rem(5), fontSize: rem(13), fontWeight: 600, color: 'var(--text-2)' },
  fieldInput: {
    padding: rem('8px 10px'), borderRadius: 8, border: '1px solid var(--border-md)',
    fontSize: rem(15), background: 'var(--bg)', boxSizing: 'border-box',
  },
  rateSubmitBtn: {
    width: '100%', marginTop: rem(4), padding: rem('9px'), borderRadius: 8, border: 'none',
    background: 'var(--blue-fill)', color: 'var(--on-blue)', fontSize: rem(15), fontWeight: 700, cursor: 'pointer',
  },
};
