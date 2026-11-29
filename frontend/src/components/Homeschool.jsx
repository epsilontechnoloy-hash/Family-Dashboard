import { useState, useEffect, useRef } from 'react';
import { api } from '../api';
import { useScreenSize } from '../hooks/useScreenSize';
import { addDays, toDateStr, parseDateStr, isSameDate, formatDateRange, getForwardThreeWeekRanges } from '../utils/weekDates';
import Icon from './Icon';
import Avatar from './Avatar';

const DAYS = [
  { key: 'Mon', name: 'Monday', offset: 1, color: 'var(--blue)' },
  { key: 'Tue', name: 'Tuesday', offset: 2, color: 'var(--purple)' },
  { key: 'Wed', name: 'Wednesday', offset: 3, color: 'var(--green)' },
  { key: 'Thu', name: 'Thursday', offset: 4, color: 'var(--amber)' },
  { key: 'Fri', name: 'Friday', offset: 5, color: 'var(--pink)' },
];

// Homeschool tabs are shown for every family member designated as a child.
function filterHomeschoolPeople(people) {
  return people.filter(p => (p.type || (p.id.startsWith('kid') ? 'child' : 'adult')) === 'child');
}

// Section groups rendered top-to-bottom within each day column. Only groups
// that actually have activities are shown.
const GROUPS = [
  { type: 'scheduled', label: 'Scheduled' },
  { type: 'morning', label: 'Morning' },
  { type: 'afternoon', label: 'Afternoon' },
  { type: 'evening', label: 'Evening' },
  { type: 'anytime', label: 'Anytime Today' },
];

const TYPE_OPTIONS = [
  { value: 'scheduled', label: 'At a specific time' },
  { value: 'morning', label: 'Morning' },
  { value: 'afternoon', label: 'Afternoon' },
  { value: 'evening', label: 'Evening' },
  { value: 'anytime', label: 'Anytime today' },
];

const EMOJI_QUICK = ['📖', '✏️', '🔬', '🎨', '🎵', '🧮', '🌍', '⚽', '📝', '🙏', '🍎', '🧪'];

function formatTime(t) {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  if (isNaN(h)) return t;
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
}

// Immutable update of a single person/date activity list within the store.
function setPersonDateList(prev, personId, dateKey, updater) {
  const schedules = { ...prev.schedules };
  const personSched = { ...(schedules[personId] || {}) };
  personSched[dateKey] = updater(personSched[dateKey] || []);
  schedules[personId] = personSched;
  return { ...prev, schedules };
}

export default function Homeschool() {
  const [data, setData] = useState(null);
  const [people, setPeople] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [editingTheme, setEditingTheme] = useState(null); // day key or null
  const [themeDraft, setThemeDraft] = useState('');
  const [addingDate, setAddingDate] = useState(null); // date key or null
  const [form, setForm] = useState({ title: '', url: '', type: 'anytime', time: '' });
  const [expandedWeeks, setExpandedWeeks] = useState({ this: true, next: false, after: false });
  const [showTemplate, setShowTemplate] = useState(false);
  const titleRef = useRef(null);
  const { isMobile } = useScreenSize();

  function toggleWeek(key) {
    setExpandedWeeks(prev => ({ ...prev, [key]: !prev[key] }));
  }

  const today = new Date();
  const todayMidnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const weeks = getForwardThreeWeekRanges(today);

  useEffect(() => {
    api.getHomeschool(toDateStr(weeks[0].start), toDateStr(weeks[2].end)).then(setData).catch(console.error);
    api.people()
      .then(res => {
        const list = filterHomeschoolPeople(res.people || []);
        setPeople(list);
        setSelectedId(prev => prev || (list[0] && list[0].id) || null);
      })
      .catch(console.error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function refresh() {
    api.getHomeschool(toDateStr(weeks[0].start), toDateStr(weeks[2].end)).then(setData).catch(console.error);
  }

  function getList(personId, dateKey) {
    return (data.schedules[personId] && data.schedules[personId][dateKey]) || [];
  }

  // ── Themes (generic per weekday, shared across all weeks) ──────────────────
  function startEditTheme(dayKey) {
    setThemeDraft(data.dayThemes[dayKey] || '');
    setEditingTheme(dayKey);
  }

  async function saveTheme(dayKey) {
    const theme = themeDraft.trim();
    setEditingTheme(null);
    if (!theme || theme === data.dayThemes[dayKey]) return;
    setData(prev => ({ ...prev, dayThemes: { ...prev.dayThemes, [dayKey]: theme } }));
    try {
      await api.updateHomeschoolTheme(dayKey, theme);
    } catch (err) {
      console.error(err);
      refresh();
    }
  }

  // ── Activities ──────────────────────────────────────────────────────────────
  function openAddForm(dateKey) {
    setForm({ title: '', url: '', type: 'anytime', time: '' });
    setAddingDate(dateKey);
  }

  function insertEmoji(emoji) {
    const el = titleRef.current;
    const base = el ? el.value : form.title;
    const start = el && el.selectionStart != null ? el.selectionStart : base.length;
    const end = el && el.selectionEnd != null ? el.selectionEnd : base.length;
    const newTitle = base.slice(0, start) + emoji + base.slice(end);
    setForm(f => ({ ...f, title: newTitle }));
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      const pos = start + emoji.length;
      el.setSelectionRange(pos, pos);
    });
  }

  async function submitActivity(dateKey) {
    const title = form.title.trim();
    if (!title) return;
    const type = form.type;
    const time = type === 'scheduled' ? form.time : '';
    const url = form.url.trim();
    try {
      const res = await api.addHomeschoolActivity(selectedId, dateKey, title, type, time, url);
      setData(prev => {
        const withList = setPersonDateList(prev, selectedId, dateKey, list => [...list, res.activity]);
        return { ...withList, recentActivities: res.recentActivities || prev.recentActivities };
      });
      setAddingDate(null);
    } catch (err) {
      console.error(err);
      refresh();
    }
  }

  async function toggleActivity(dateKey, activityId) {
    setData(prev => setPersonDateList(prev, selectedId, dateKey, list =>
      list.map(a => a.id === activityId ? { ...a, done: !a.done } : a)));
    try {
      await api.toggleHomeschoolActivity(selectedId, dateKey, activityId);
    } catch (err) {
      console.error(err);
      refresh();
    }
  }

  async function deleteActivity(dateKey, activityId) {
    setData(prev => setPersonDateList(prev, selectedId, dateKey, list =>
      list.filter(a => a.id !== activityId)));
    try {
      await api.deleteHomeschoolActivity(selectedId, dateKey, activityId);
    } catch (err) {
      console.error(err);
      refresh();
    }
  }

  // ── Weekly templates ────────────────────────────────────────────────────────
  function handleTemplatesChanged(templates) {
    setData(prev => ({ ...prev, templates: templates || {} }));
  }

  // Applying returns the touched week (plus the days it left alone), so merging
  // keeps the grid correct without a refetch — for one child or several.
  function handleSchedulesApplied(byPerson) {
    setData(prev => {
      const schedules = { ...prev.schedules };
      for (const [personId, dates] of Object.entries(byPerson || {})) {
        schedules[personId] = { ...(schedules[personId] || {}), ...dates };
      }
      return { ...prev, schedules };
    });
  }

  if (!data) return <div style={s.empty}>Loading homeschool…</div>;
  if (people.length === 0) return <div style={s.empty}>No people yet — add someone in the Edit tab</div>;

  const selectedPerson = people.find(p => p.id === selectedId) || people[0];

  return (
    <div style={s.wrap}>
      <div style={s.header}>
        <div style={s.title}><Icon name="graduation-cap" size={24} /> Homeschool</div>
        <button
          className="hs-no-print"
          style={s.templateBtn}
          onClick={() => setShowTemplate(true)}
          title={`Set up ${selectedPerson.name}'s typical week`}
        >
          <Icon name="clipboard-list" size={16} /> Typical week
        </button>
      </div>

      <div className="hs-no-print" style={s.tabs}>
        {people.map(p => {
          const active = p.id === selectedPerson.id;
          return (
            <button
              key={p.id}
              style={{
                ...s.tab,
                ...(active ? { background: p.color, color: 'white', borderColor: p.color } : {}),
              }}
              onClick={() => { setSelectedId(p.id); setAddingDate(null); }}
            >
              <Avatar
                person={p}
                size={28}
                ring={active ? 'white' : undefined}
                style={active ? { background: 'rgba(255,255,255,0.25)', color: 'white' } : undefined}
              />
              {p.name}
            </button>
          );
        })}
      </div>

      <div style={s.scrollArea}>
        {weeks.map(week => (
          <WeekSection
            key={week.key}
            week={week}
            data={data}
            selectedPersonId={selectedPerson.id}
            todayMidnight={todayMidnight}
            isMobile={isMobile}
            getList={getList}
            isExpanded={expandedWeeks[week.key]}
            onToggleExpanded={() => toggleWeek(week.key)}
            editingTheme={editingTheme}
            themeDraft={themeDraft}
            onStartEditTheme={startEditTheme}
            onThemeDraftChange={setThemeDraft}
            onSaveTheme={saveTheme}
            onOpenAddForm={openAddForm}
            onToggleActivity={toggleActivity}
            onDeleteActivity={deleteActivity}
          />
        ))}
      </div>

      {addingDate && (
        <AddActivityModal
          dateKey={addingDate}
          form={form}
          setForm={setForm}
          titleRef={titleRef}
          recentActivities={data.recentActivities}
          onCancel={() => setAddingDate(null)}
          onSubmit={() => submitActivity(addingDate)}
          onInsertEmoji={insertEmoji}
        />
      )}

      {showTemplate && (
        <TemplateModal
          person={selectedPerson}
          people={people}
          templates={data.templates || {}}
          weeks={weeks}
          isMobile={isMobile}
          onClose={() => setShowTemplate(false)}
          onTemplatesChanged={handleTemplatesChanged}
          onSchedulesApplied={handleSchedulesApplied}
        />
      )}
    </div>
  );
}

function WeekSection({
  week, data, selectedPersonId, todayMidnight, isMobile, getList,
  isExpanded, onToggleExpanded,
  editingTheme, themeDraft, onStartEditTheme, onThemeDraftChange, onSaveTheme,
  onOpenAddForm, onToggleActivity, onDeleteActivity,
}) {
  const weekdayStart = addDays(week.start, 1);
  const weekdayEnd = addDays(week.start, 5);

  return (
    <div style={s.weekSection}>
      <button className="hs-no-print" style={s.weekToggleBtn} onClick={onToggleExpanded}>
        <span>{week.label} · {formatDateRange(weekdayStart, weekdayEnd)}</span>
        <span>{isExpanded ? '▲' : '▼'}</span>
      </button>
      <div
        className="hs-week-grid"
        style={{
          ...s.week,
          ...(isMobile ? s.weekMobile : {}),
          ...(isExpanded ? {} : s.weekCollapsed),
        }}
      >
        {DAYS.map(day => {
          const date = addDays(week.start, day.offset);
          const dateKey = toDateStr(date);
          const isToday = isSameDate(date, todayMidnight);
          const list = getList(selectedPersonId, dateKey);
          const isEditing = editingTheme === day.key;
          return (
            <div
              key={dateKey}
              className="hs-day-col"
              style={{
                ...s.dayCol,
                borderTop: `3px solid ${day.color}`,
                ...(isMobile ? s.dayColMobile : {}),
                ...(isToday ? s.dayColToday : {}),
              }}
            >
              <div style={s.dayHeader}>
                {isEditing ? (
                  <input
                    autoFocus
                    value={themeDraft}
                    onChange={e => onThemeDraftChange(e.target.value)}
                    onBlur={() => onSaveTheme(day.key)}
                    onKeyDown={e => { if (e.key === 'Enter') onSaveTheme(day.key); }}
                    style={s.themeInput}
                  />
                ) : (
                  <div style={s.themeRow}>
                    <span style={s.themeName}>{data.dayThemes[day.key]}</span>
                    <button
                      className="hs-no-print"
                      style={s.editThemeBtn}
                      onClick={() => onStartEditTheme(day.key)}
                      title={`Rename day theme (applies to every ${day.name})`}
                      aria-label="Rename day theme"
                    >
                      <Icon name="pencil" size={13} />
                    </button>
                  </div>
                )}
                <div style={s.dayNameRow}>
                  <span style={s.dayName}>{day.name}</span>
                  <span style={{ ...s.dayDate, ...(isToday ? s.dayDateToday : {}) }}>
                    {date.toLocaleDateString([], { month: 'short', day: 'numeric' })}
                    {isToday && <span style={s.todayBadge}>Today</span>}
                  </span>
                </div>
              </div>

              <div className="hs-day-body" style={s.dayBody}>
                {list.length === 0 && (
                  <div style={s.nothing}>Nothing planned yet</div>
                )}

                {GROUPS.map(group => {
                  let items = list.filter(a => a.type === group.type);
                  if (items.length === 0) return null;
                  if (group.type === 'scheduled') {
                    items = [...items].sort((a, b) => (a.time || '').localeCompare(b.time || ''));
                  }
                  return (
                    <div key={group.type} style={s.group}>
                      <div style={s.groupLabel}>{group.label}</div>
                      {items.map(activity => (
                        <div key={activity.id} style={s.activityRow}>
                          <button
                            style={{ ...s.check, ...(activity.done ? s.checkDone : {}) }}
                            onClick={() => onToggleActivity(dateKey, activity.id)}
                          >
                            {activity.done && <Icon name="check" size={14} style={{ color: 'white' }} />}
                          </button>
                          {activity.type === 'scheduled' && activity.time && (
                            <span style={s.timeBadge}>{formatTime(activity.time)}</span>
                          )}
                          <div style={s.activityBody}>
                            <span style={{ ...s.activityTitle, ...(activity.done ? s.activityDone : {}) }}>
                              {activity.title}
                            </span>
                            {activity.url && (
                              <a
                                href={activity.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                style={s.linkIcon}
                                title="Open material"
                                aria-label="Open material"
                              >
                                <Icon name="link" size={15} />
                              </a>
                            )}
                            <button
                              className="hs-no-print"
                              style={s.deleteBtn}
                              onClick={() => onDeleteActivity(dateKey, activity.id)}
                              title="Delete"
                              aria-label="Delete activity"
                            >
                              <Icon name="x" size={15} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>

              <button
                className="hs-no-print"
                style={s.addActivityBtn}
                onClick={() => onOpenAddForm(dateKey)}
              >
                + Add Activity
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function AddActivityModal({ dateKey, form, setForm, titleRef, recentActivities, onCancel, onSubmit, onInsertEmoji }) {
  useEffect(() => {
    function onKeyDown(e) {
      if (e.key === 'Escape') onCancel();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onCancel]);

  const date = parseDateStr(dateKey);

  return (
    <div className="hs-no-print" style={s.modalOverlay} onClick={onCancel}>
      <div style={s.modalCard} onClick={e => e.stopPropagation()}>
        <div style={s.modalHeader}>
          <div style={s.modalTitle}>
            Add Activity
            <span style={s.modalSubtitle}>
              {date.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })}
            </span>
          </div>
          <button style={s.modalCloseBtn} onClick={onCancel} aria-label="Close">
            <Icon name="x" size={18} />
          </button>
        </div>

        {recentActivities.length > 0 && (
          <div style={s.chipRow}>
            {recentActivities.map((title, i) => (
              <button
                key={i}
                style={s.chip}
                onClick={() => setForm(f => ({ ...f, title }))}
                title="Reuse this activity"
              >
                {title}
              </button>
            ))}
          </div>
        )}

        <div style={s.emojiBar}>
          {EMOJI_QUICK.map(emoji => (
            <button key={emoji} style={s.emojiBtn} onClick={() => onInsertEmoji(emoji)}>
              {emoji}
            </button>
          ))}
        </div>

        <input
          ref={titleRef}
          value={form.title}
          onChange={e => setForm(f => ({ ...f, title: e.target.value }))}
          onKeyDown={e => { if (e.key === 'Enter') onSubmit(); }}
          placeholder="Activity title"
          style={s.input}
          autoFocus
        />

        <input
          value={form.url}
          onChange={e => setForm(f => ({ ...f, url: e.target.value }))}
          placeholder="Link (optional) — paste a URL to view material"
          style={s.input}
        />

        <select
          value={form.type}
          onChange={e => setForm(f => ({ ...f, type: e.target.value }))}
          style={s.input}
        >
          {TYPE_OPTIONS.map(o => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>

        {form.type === 'scheduled' && (
          <input
            type="time"
            value={form.time}
            onChange={e => setForm(f => ({ ...f, time: e.target.value }))}
            style={s.input}
          />
        )}

        <div style={s.formActions}>
          <button style={s.cancelBtn} onClick={onCancel}>Cancel</button>
          <button style={s.saveBtn} onClick={onSubmit}>Add</button>
        </div>
      </div>
    </div>
  );
}

// The typical-week editor. Kept in a modal so the grid itself stays a plain
// view of the scheduled week; every write here is an explicit button press.
function sumCounts(counts) {
  return Object.values(counts || {}).reduce((total, n) => total + (n || 0), 0);
}

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

const TEMPLATE_TARGETS = [
  { key: 'this', label: 'This week' },
  { key: 'next', label: 'Next week' },
  { key: 'after', label: 'Week after' },
];

function TemplateModal({ person, people, templates, weeks, isMobile, onClose, onTemplatesChanged, onSchedulesApplied }) {
  const mine = templates[person.id] || {};
  const multiChild = people.length > 1;
  const [scope, setScope] = useState(multiChild ? 'all' : 'one');
  const [targetKey, setTargetKey] = useState('next');
  const [mode, setMode] = useState('fill-empty');
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    function onKeyDown(e) { if (e.key === 'Escape') onClose(); }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const target = weeks.find(w => w.key === targetKey) || weeks[1] || weeks[0];
  const savedDays = DAYS.filter(d => Array.isArray(mine[d.key]));
  const filledDays = savedDays.filter(d => mine[d.key].length > 0);
  const totalInTemplate = filledDays.reduce((n, d) => n + mine[d.key].length, 0);
  const hasTemplate = totalInTemplate > 0;
  // Apply-all is usable as soon as *any* child has a template — otherwise the
  // button would look broken when the child you happen to be viewing is the
  // one still to be set up.
  const anyChildTemplate = Object.values(templates).some(
    days => days && DAYS.some(d => Array.isArray(days[d.key]) && days[d.key].length > 0)
  );
  const canApply = scope === 'all' && multiChild ? anyChildTemplate : hasTemplate;

  async function run(key, fn) {
    setBusy(key);
    setError('');
    setNotice('');
    try {
      await fn();
    } catch (err) {
      setError(err.message || 'Something went wrong.');
    } finally {
      setBusy(null);
    }
  }

  function saveDay(day) {
    run(`day-${day.key}`, async () => {
      const dateKey = toDateStr(addDays(weeks[0].start, day.offset));
      const res = await api.saveHomeschoolTemplateDay(person.id, dateKey);
      onTemplatesChanged(res.templates);
      setNotice(`${day.name} saved to ${person.name}'s typical week — ${plural(res.count, 'activity', 'activities')}.`);
    });
  }

  function clearDay(day) {
    run(`clear-${day.key}`, async () => {
      const res = await api.clearHomeschoolTemplateDay(person.id, day.key);
      onTemplatesChanged(res.templates);
      setNotice(`${day.name} cleared from the typical week.`);
    });
  }

  function saveWeek() {
    run('week', async () => {
      const res = await api.saveHomeschoolTemplateWeek(person.id, toDateStr(weeks[0].start));
      onTemplatesChanged(res.templates);
      setNotice(`${person.name}'s typical week was rebuilt from this week.`);
    });
  }

  function apply() {
    run('apply', async () => {
      const weekStart = toDateStr(target.start);
      if (scope === 'all' && multiChild) {
        const res = await api.applyHomeschoolTemplateAll(weekStart, mode);
        onSchedulesApplied(res.schedules);
        const applied = Object.values(res.results).reduce((n, r) => n + sumCounts(r.applied), 0);
        const skipped = Object.values(res.results).reduce((n, r) => n + sumCounts(r.skipped), 0);
        const kids = Object.keys(res.results).length;
        setNotice(
          `${plural(applied, 'activity', 'activities')} added across ${plural(kids, 'child', 'children')}` +
          (skipped ? `; ${plural(skipped, 'activity was', 'activities were')} already planned and left alone.` : '.')
        );
      } else {
        const res = await api.applyHomeschoolTemplate(person.id, weekStart, mode);
        onSchedulesApplied({ [person.id]: res.schedules });
        const applied = sumCounts(res.applied);
        const skipped = sumCounts(res.skipped);
        setNotice(
          `${plural(applied, 'activity', 'activities')} added to ${target.label.toLowerCase()}` +
          (skipped ? `; ${plural(skipped, 'activity was', 'activities were')} already planned and left alone.` : '.')
        );
      }
    });
  }

  return (
    <div className="hs-no-print" style={s.modalOverlay} onClick={onClose}>
      <div
        style={{ ...s.modalCard, maxWidth: 560 }}
        onClick={e => e.stopPropagation()}
        role="dialog"
        aria-label={`${person.name}'s typical week`}
      >
        <div style={s.modalHeader}>
          <div style={s.modalTitle}>
            Typical week
            <span style={s.modalSubtitle}>Save a real week once, then apply it to the weeks ahead</span>
          </div>
          <button style={s.modalCloseBtn} onClick={onClose} aria-label="Close">
            <Icon name="x" size={18} />
          </button>
        </div>

        {error && <div style={s.templateError}>{error}</div>}

        <div style={s.templateList}>
          {DAYS.map(day => {
            const items = Array.isArray(mine[day.key]) ? mine[day.key] : null;
            return (
              <div key={day.key} style={s.templateRow}>
                <div style={s.templateRowHead}>
                  <span style={{ ...s.templateDay, color: day.color }}>{day.name}</span>
                  <span style={s.templateCount}>
                    {items && items.length > 0 ? plural(items.length, 'activity', 'activities') : 'No template'}
                  </span>
                </div>
                {items && items.length > 0 && (
                  <div style={s.templateChipRow}>
                    {items.map((item, i) => (
                      <span key={`${item.title}-${i}`} style={s.templateChip}>{item.title}</span>
                    ))}
                  </div>
                )}
                <div style={s.templateActions}>
                  <button style={s.templateBtnSmall} onClick={() => saveDay(day)} disabled={!!busy}>
                    {busy === `day-${day.key}` ? 'Saving…' : 'Save from this week'}
                  </button>
                  {items && items.length > 0 && (
                    <button style={s.templateBtnGhost} onClick={() => clearDay(day)} disabled={!!busy}>
                      {busy === `clear-${day.key}` ? 'Clearing…' : 'Clear'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <div style={s.templateFooterRow}>
          <span style={s.templateHint}>
            {hasTemplate
              ? `${plural(totalInTemplate, 'activity', 'activities')} across ${plural(filledDays.length, 'day', 'days')}.`
              : 'Nothing saved yet — seed a day above, or save the whole week.'}
          </span>
          <button style={s.templateBtnSmall} onClick={saveWeek} disabled={!!busy}>
            {busy === 'week' ? 'Saving…' : 'Save whole week'}
          </button>
        </div>

        <div style={s.templateDivider} />

        <div style={s.templateSection}>
          <div style={s.templateLabel}>Apply to</div>
          <div style={s.modeRow}>
            {TEMPLATE_TARGETS.map(t => (
              <button
                key={t.key}
                style={{ ...s.modeOption, ...(targetKey === t.key ? s.modeOptionActive : {}) }}
                onClick={() => setTargetKey(t.key)}
              >
                {t.label}
              </button>
            ))}
          </div>
          {multiChild && (
            <div style={{ ...s.modeRow, marginTop: 5 }}>
              <button
                style={{ ...s.modeOption, ...(scope === 'one' ? s.modeOptionActive : {}) }}
                onClick={() => setScope('one')}
              >
                {person.name} only
              </button>
              <button
                style={{ ...s.modeOption, ...(scope === 'all' ? s.modeOptionActive : {}) }}
                onClick={() => setScope('all')}
              >
                All children
              </button>
            </div>
          )}
          {multiChild && scope === 'all' && (
            <div style={s.templateHint}>Applies to every child who has a typical week saved.</div>
          )}
        </div>

        <div style={s.templateSection}>
          <div style={s.templateLabel}>How</div>
          <div style={s.modeRow}>
            <button
              style={{ ...s.modeOption, ...(mode === 'fill-empty' ? s.modeOptionActive : {}) }}
              onClick={() => setMode('fill-empty')}
            >
              Only fill empty days
            </button>
            <button
              style={{ ...s.modeOption, ...(mode === 'replace' ? s.modeOptionDanger : {}) }}
              onClick={() => setMode('replace')}
            >
              Replace the day's activities
            </button>
          </div>
          {mode === 'replace' && (
            <div style={s.templateWarn}>
              Replaces what's already planned on those days and clears the checkmarks.
            </div>
          )}
        </div>

        {notice && <div style={s.templateNotice}>{notice}</div>}

        <div style={s.formActions}>
          <button style={s.cancelBtn} onClick={onClose}>Done</button>
          <button
            style={{ ...s.saveBtn, ...(mode === 'replace' ? s.saveBtnDanger : {}), ...(canApply && !busy ? {} : s.saveBtnDisabled) }}
            onClick={apply}
            disabled={!canApply || !!busy}
            title={canApply ? undefined : 'Save a typical week first'}
          >
            {busy === 'apply' ? 'Applying…' : mode === 'replace' ? 'Replace & apply' : 'Apply'}
          </button>
        </div>
      </div>
    </div>
  );
}

const s = {
  wrap: { display: 'flex', flexDirection: 'column', height: '100%', gap: 10 },
  templateBtn: {
    display: 'flex', alignItems: 'center', gap: 6, padding: '7px 13px', borderRadius: 10,
    fontSize: 13, fontWeight: 600, color: 'var(--text-1)', background: 'var(--surface2)',
    border: '1px solid var(--border)', flexShrink: 0,
  },
  templateList: { display: 'flex', flexDirection: 'column', gap: 6 },
  templateRow: {
    display: 'flex', flexDirection: 'column', gap: 6, padding: '9px 11px',
    background: 'var(--surface2)', borderRadius: 10, border: '0.5px solid var(--border)',
  },
  templateRowHead: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 },
  templateDay: { fontSize: 13, fontWeight: 700, fontFamily: 'var(--font-heading)' },
  templateCount: { fontSize: 11, fontWeight: 600, color: 'var(--text-3)' },
  templateChipRow: { display: 'flex', flexWrap: 'wrap', gap: 4 },
  templateChip: {
    fontSize: 11, fontWeight: 600, color: 'var(--text-2)', background: 'var(--surface)',
    border: '0.5px solid var(--border)', borderRadius: 12, padding: '2px 8px',
    maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  },
  templateActions: { display: 'flex', gap: 6, flexWrap: 'wrap' },
  templateBtnSmall: {
    padding: '4px 10px', borderRadius: 8, fontSize: 12, fontWeight: 600,
    color: 'var(--text-1)', background: 'var(--surface)', border: '1px solid var(--border-md)',
  },
  templateBtnGhost: {
    padding: '4px 10px', borderRadius: 8, fontSize: 12, fontWeight: 600,
    color: 'var(--text-3)', background: 'transparent', border: '1px solid var(--border)',
  },
  templateFooterRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' },
  templateHint: { fontSize: 11, color: 'var(--text-3)', flex: 1, minWidth: 120 },
  templateDivider: { height: 1, background: 'var(--border)', margin: '2px 0' },
  templateSection: { display: 'flex', flexDirection: 'column', gap: 5 },
  templateLabel: {
    fontSize: 11, fontWeight: 700, color: 'var(--text-2)', letterSpacing: '0.08em',
    textTransform: 'uppercase', fontFamily: 'var(--font-heading)', fontStyle: 'italic',
  },
  modeRow: { display: 'flex', gap: 5, flexWrap: 'wrap' },
  modeOption: {
    padding: '5px 10px', borderRadius: 8, fontSize: 12, fontWeight: 600,
    color: 'var(--text-2)', background: 'var(--surface2)', border: '1px solid var(--border)',
  },
  modeOptionActive: { background: 'var(--accent-blue)', color: 'white', borderColor: 'var(--accent-blue)' },
  modeOptionDanger: { background: 'var(--red)', color: 'white', borderColor: 'var(--red)' },
  templateWarn: { fontSize: 11, fontWeight: 600, color: 'var(--red)' },
  templateNotice: { fontSize: 12, fontWeight: 600, color: 'var(--green)' },
  templateError: { fontSize: 12, fontWeight: 600, color: 'var(--red)' },
  saveBtnDanger: { background: 'var(--red)' },
  saveBtnDisabled: { opacity: 0.5, cursor: 'not-allowed' },
  empty: { padding: 20, color: 'var(--text-3)', fontSize: 15 },

  header: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 },
  title: {
    fontSize: 22, fontWeight: 700, color: 'var(--text-1)',
    fontFamily: 'var(--font-heading)',
    display: 'flex', alignItems: 'center', gap: 9,
  },
  tabs: { display: 'flex', gap: 8, flexWrap: 'wrap', flexShrink: 0 },
  tab: {
    display: 'flex', alignItems: 'center', gap: 8, padding: '6px 14px 6px 6px',
    borderRadius: 22, fontSize: 14, fontWeight: 600, color: 'var(--text-1)',
    background: 'var(--surface)', border: '1px solid var(--border)',
    boxShadow: 'var(--shadow-sm)',
  },
  tabAvatar: {
    width: 28, height: 28, borderRadius: '50%', display: 'flex', alignItems: 'center',
    justifyContent: 'center', fontWeight: 700, fontSize: 13, flexShrink: 0,
  },

  scrollArea: {
    flex: 1, minHeight: 0, overflowY: 'auto',
    display: 'flex', flexDirection: 'column', gap: 20,
  },

  weekSection: { display: 'flex', flexDirection: 'column', flexShrink: 0 },
  weekToggleBtn: {
    width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
    padding: '9px 14px', borderRadius: 10, fontSize: 13, fontWeight: 700,
    color: 'var(--text-2)', background: 'var(--surface)', border: '0.5px solid var(--border)',
    cursor: 'pointer', letterSpacing: '0.04em', textTransform: 'uppercase',
    fontFamily: 'var(--font-heading)', fontStyle: 'italic', marginBottom: 10, flexShrink: 0,
  },

  week: {
    display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 10,
  },
  weekMobile: {
    display: 'flex', overflowX: 'auto', gap: 10,
  },
  weekCollapsed: {
    display: 'none',
  },

  dayCol: {
    display: 'flex', flexDirection: 'column', minWidth: 0,
    background: 'var(--bg)', borderRadius: 14, border: '0.5px solid var(--border)',
    overflow: 'hidden',
  },
  dayColMobile: { minWidth: 240, flexShrink: 0 },
  dayColToday: { border: '2px solid var(--blue)' },

  dayHeader: {
    padding: '12px 12px 10px', borderBottom: '0.5px solid var(--border)',
    background: 'var(--surface)', flexShrink: 0,
  },
  themeRow: { display: 'flex', alignItems: 'flex-start', gap: 6 },
  themeName: {
    flex: 1, fontSize: 15, fontWeight: 700, color: 'var(--text-1)',
    fontFamily: 'var(--font-heading)', lineHeight: 1.2,
  },
  editThemeBtn: {
    color: 'var(--text-3)', flexShrink: 0, padding: 2, lineHeight: 1, display: 'flex', alignItems: 'center',
  },
  themeInput: {
    width: '100%', fontSize: 15, fontWeight: 700, color: 'var(--text-1)',
    fontFamily: 'var(--font-heading)', padding: '2px 4px', borderRadius: 6,
    border: '1px solid var(--border-md)', background: 'var(--surface2)',
  },
  dayNameRow: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginTop: 3,
  },
  dayName: {
    fontSize: 11, fontWeight: 600, color: 'var(--text-2)',
    textTransform: 'uppercase', letterSpacing: '0.06em',
  },
  dayDate: {
    fontSize: 11, fontWeight: 600, color: 'var(--text-3)',
    display: 'flex', alignItems: 'center', gap: 5,
  },
  dayDateToday: { color: 'var(--blue)', fontWeight: 700 },
  todayBadge: {
    fontSize: 9, padding: '1px 6px', borderRadius: 20, fontWeight: 700,
    background: 'var(--blue)', color: 'white', textTransform: 'uppercase',
  },

  dayBody: { flex: 1, overflowY: 'visible', padding: 10, display: 'flex', flexDirection: 'column', gap: 10 },
  nothing: { fontSize: 13, color: 'var(--text-3)', fontStyle: 'italic', padding: '4px 0' },

  group: { display: 'flex', flexDirection: 'column', gap: 5 },
  groupLabel: {
    fontSize: 11, fontWeight: 700, color: 'var(--text-2)', letterSpacing: '0.08em',
    textTransform: 'uppercase', fontFamily: 'var(--font-heading)', fontStyle: 'italic',
  },

  activityRow: {
    display: 'flex', alignItems: 'center', gap: 7, padding: '6px 7px', flexWrap: 'wrap',
    background: 'var(--surface)', borderRadius: 9, border: '0.5px solid var(--border)',
  },
  check: {
    width: 22, height: 22, borderRadius: 6, border: '2px solid var(--border-md)',
    display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
    background: 'transparent', transition: 'all 0.15s',
  },
  checkDone: { background: 'var(--green)', borderColor: 'var(--green)' },
  checkMark: { color: 'white', fontSize: 13, lineHeight: 1 },
  timeBadge: {
    fontSize: 11, fontWeight: 700, color: 'var(--blue-text)', background: 'var(--blue-bg)',
    padding: '2px 7px', borderRadius: 20, flexShrink: 0, whiteSpace: 'nowrap',
  },
  // The title and its buttons travel together: below ~120px the whole group
  // wraps to its own line instead of squeezing the title to one letter per line.
  activityBody: { flex: '1 1 120px', minWidth: 120, display: 'flex', alignItems: 'center', gap: 6 },
  activityTitle: { flex: 1, fontSize: 14, color: 'var(--text-1)', minWidth: 0, wordBreak: 'break-word' },
  activityDone: { textDecoration: 'line-through', color: 'var(--text-3)' },
  linkIcon: { textDecoration: 'none', flexShrink: 0, color: 'var(--blue)', display: 'flex', alignItems: 'center' },
  deleteBtn: {
    lineHeight: 1, color: 'var(--text-3)', flexShrink: 0,
    width: 20, height: 20, display: 'flex', alignItems: 'center', justifyContent: 'center',
  },

  addActivityBtn: {
    margin: 10, marginTop: 0, padding: '8px', borderRadius: 9,
    background: 'var(--surface2)', color: 'var(--text-2)', fontSize: 13, fontWeight: 600,
    border: '1px dashed var(--border-md)', flexShrink: 0,
  },

  modalOverlay: {
    position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    zIndex: 1000, padding: 20,
  },
  modalCard: {
    width: '100%', maxWidth: 420, maxHeight: '85vh', overflowY: 'auto',
    background: 'var(--surface)', borderRadius: 14, padding: 16,
    display: 'flex', flexDirection: 'column', gap: 9,
    boxShadow: '0 10px 40px rgba(0,0,0,0.25)',
    border: '0.5px solid var(--border)',
  },
  modalHeader: {
    display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10, marginBottom: 2,
  },
  modalTitle: {
    fontSize: 17, fontWeight: 700, color: 'var(--text-1)', fontFamily: 'var(--font-heading)',
    display: 'flex', flexDirection: 'column', gap: 2,
  },
  modalSubtitle: { fontSize: 12, fontWeight: 600, color: 'var(--text-3)' },
  modalCloseBtn: {
    color: 'var(--text-3)', flexShrink: 0, padding: 4, lineHeight: 1, display: 'flex', alignItems: 'center',
  },
  chipRow: { display: 'flex', flexWrap: 'wrap', gap: 5 },
  chip: {
    fontSize: 11, fontWeight: 600, color: 'var(--text-2)', background: 'var(--surface2)',
    border: '0.5px solid var(--border)', borderRadius: 14, padding: '3px 9px',
    maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  },
  emojiBar: { display: 'flex', flexWrap: 'wrap', gap: 3 },
  emojiBtn: {
    fontSize: 17, width: 28, height: 28, borderRadius: 7, background: 'var(--surface2)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
  },
  input: {
    width: '100%', fontSize: 13, padding: '7px 9px', borderRadius: 8,
    border: '1px solid var(--border-md)', background: 'var(--surface)', color: 'var(--text-1)',
  },
  formActions: { display: 'flex', gap: 6, justifyContent: 'flex-end' },
  cancelBtn: {
    padding: '6px 12px', borderRadius: 8, background: 'var(--surface2)',
    color: 'var(--text-2)', fontSize: 13, fontWeight: 600,
  },
  saveBtn: {
    padding: '6px 14px', borderRadius: 8, background: 'var(--accent-blue)',
    color: 'white', fontSize: 13, fontWeight: 600,
  },
};
