import { useIsDarkTheme } from '../hooks/useIsDarkTheme';
import { accentText } from '../utils/accentColor';
import { rem } from '../ui/scale';
import { useState, useEffect } from 'react';
import { api } from '../api';
import { addDays, toDateStr } from '../utils/weekDates';
import Icon from './Icon';

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

// The typical-week editor: seed a template from a real week, then apply it to a
// future week for one child or all of them. Lives in its own file so the
// Homeschool grid stays a plain view of the scheduled week.
export default function HomeschoolTemplateModal({
  person, people, days, weeks, templates, onClose, onTemplatesChanged, onSchedulesApplied,
}) {
  const isDark = useIsDarkTheme();
  const mine = templates[person.id] || {};
  const multiChild = people.length > 1;
  const [scope, setScope] = useState(multiChild ? 'all' : 'one');
  const [targetKey, setTargetKey] = useState('next');
  const [replace, setReplace] = useState(false);
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const target = weeks.find(w => w.key === targetKey) || weeks[1];
  const filled = days.filter(d => (mine[d.key] || []).length > 0);
  const total = filled.reduce((n, d) => n + mine[d.key].length, 0);
  // Apply-all is usable as soon as any child has a week saved, so the button
  // never looks broken because the child you happen to be viewing is empty.
  const anyChildTemplate = Object.values(templates).some(t => Object.keys(t || {}).length > 0);
  const appliesToAll = multiChild && scope === 'all';
  const canApply = appliesToAll ? anyChildTemplate : total > 0;

  async function run(label, action) {
    setPending(label);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (err) {
      setError(err.message || 'Something went wrong.');
    } finally {
      setPending('');
    }
  }

  const saveDay = day => run(`Saving ${day.name}`, async () => {
    const res = await api.saveHomeschoolTemplateDay(person.id, toDateStr(addDays(weeks[0].start, day.offset)));
    onTemplatesChanged(res.templates);
    setNotice(`${day.name}: ${plural(res.count, 'activity', 'activities')} saved.`);
  });

  const clearDay = day => run(`Clearing ${day.name}`, async () => {
    const res = await api.clearHomeschoolTemplateDay(person.id, day.key);
    onTemplatesChanged(res.templates);
    setNotice(`${day.name} removed from the template.`);
  });

  const saveWeek = () => run('Saving the week', async () => {
    const res = await api.saveHomeschoolTemplateWeek(person.id, toDateStr(weeks[0].start));
    onTemplatesChanged(res.templates);
    setNotice(`${person.name}'s typical week was rebuilt from this week.`);
  });

  const apply = () => run('Applying', async () => {
    const weekStart = toDateStr(target.start);
    const mode = replace ? 'replace' : 'fill-empty';
    const res = appliesToAll
      ? await api.applyHomeschoolTemplateAll(weekStart, mode)
      : await api.applyHomeschoolTemplate(person.id, weekStart, mode);
    onSchedulesApplied(res.schedules);
    const where = appliesToAll ? `across ${plural(res.children, 'child', 'children')}` : `to ${target.label.toLowerCase()}`;
    setNotice(
      `${plural(res.applied, 'activity', 'activities')} added ${where}` +
      (res.skipped ? `; ${plural(res.skipped, 'activity was', 'activities were')} already planned.` : '.')
    );
  });

  // One status slot: whatever happened most recently, or the action in flight.
  const status = error
    ? { text: error, style: m.error }
    : pending
      ? { text: `${pending}…`, style: m.hint }
      : notice
        ? { text: notice, style: m.notice }
        : null;

  return (
    <div className="hs-no-print" style={m.overlay} onClick={onClose}>
      <div style={m.card} onClick={e => e.stopPropagation()} role="dialog" aria-label={`${person.name}'s typical week`}>
        <div style={m.header}>
          <div style={m.title}>
            Typical week
            <span style={m.subtitle}>Save a real week once, then apply it to the weeks ahead</span>
          </div>
          <button style={m.close} onClick={onClose} aria-label="Close">
            <Icon name="x" size={18} />
          </button>
        </div>

        <div style={m.list}>
          {days.map(day => {
            const items = mine[day.key] || [];
            return (
              <div key={day.key} style={m.row}>
                <div style={m.rowHead}>
                  <span style={{ ...m.day, color: accentText(day.color, isDark) }}>{day.name}</span>
                  <span style={m.count}>{items.length ? plural(items.length, 'activity', 'activities') : 'No template'}</span>
                </div>
                {items.length > 0 && (
                  <div style={m.chipRow}>
                    {items.map((item, i) => (
                      <span key={`${item.title}-${i}`} style={m.chip}>{item.title}</span>
                    ))}
                  </div>
                )}
                <div style={m.rowActions}>
                  <button style={m.small} onClick={() => saveDay(day)} disabled={!!pending}>Save from this week</button>
                  {items.length > 0 && (
                    <button style={m.ghost} onClick={() => clearDay(day)} disabled={!!pending}>Clear</button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <div style={m.footerRow}>
          <span style={m.hint}>
            {total
              ? `${plural(total, 'activity', 'activities')} across ${plural(filled.length, 'day', 'days')}.`
              : 'Nothing saved yet — seed a day, or save the whole week.'}
          </span>
          <button style={m.small} onClick={saveWeek} disabled={!!pending}>Save whole week</button>
        </div>

        <div style={m.divider} />

        <div style={m.section}>
          <div style={m.label}>Apply to</div>
          <div style={m.options}>
            {weeks.map(week => (
              <button
                key={week.key}
                style={{ ...m.option, ...(targetKey === week.key ? m.optionOn : {}) }}
                onClick={() => setTargetKey(week.key)}
              >
                {week.label}
              </button>
            ))}
          </div>
          {multiChild && (
            <div style={m.options}>
              <button style={{ ...m.option, ...(scope === 'one' ? m.optionOn : {}) }} onClick={() => setScope('one')}>
                {person.name} only
              </button>
              <button style={{ ...m.option, ...(scope === 'all' ? m.optionOn : {}) }} onClick={() => setScope('all')}>
                All children
              </button>
            </div>
          )}
          {appliesToAll && <div style={m.hint}>Only children with a saved week are changed.</div>}
        </div>

        <div style={m.section}>
          <div style={m.label}>How</div>
          <div style={m.options}>
            <button style={{ ...m.option, ...(replace ? {} : m.optionOn) }} onClick={() => setReplace(false)}>
              Only fill empty days
            </button>
            <button style={{ ...m.option, ...(replace ? m.optionDanger : {}) }} onClick={() => setReplace(true)}>
              Replace the day's activities
            </button>
          </div>
          {replace && <div style={m.warn}>Replaces those days and clears their checkmarks.</div>}
        </div>

        {status && <div style={status.style}>{status.text}</div>}

        <div style={m.actions}>
          <button style={m.cancel} onClick={onClose}>Done</button>
          <button
            style={{ ...m.primary, ...(replace ? m.primaryDanger : {}), ...(canApply ? {} : m.primaryOff) }}
            onClick={apply}
            disabled={!canApply || !!pending}
            title={canApply ? undefined : 'Save a typical week first'}
          >
            {replace ? 'Replace & apply' : 'Apply'}
          </button>
        </div>
      </div>
    </div>
  );
}

const m = {
  overlay: {
    position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    zIndex: 1000, padding: rem(20),
  },
  card: {
    width: '100%', maxWidth: rem(560), maxHeight: '85vh', overflowY: 'auto',
    background: 'var(--surface)', borderRadius: 14, padding: rem(16),
    display: 'flex', flexDirection: 'column', gap: rem(9),
    boxShadow: '0 10px 40px rgba(0,0,0,0.25)',
    border: '0.5px solid var(--border)',
  },
  header: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: rem(10), marginBottom: rem(2) },
  title: {
    fontSize: rem(17), fontWeight: 700, color: 'var(--text-1)', fontFamily: 'var(--font-heading)',
    display: 'flex', flexDirection: 'column', gap: rem(2),
  },
  subtitle: { fontSize: rem(12), fontWeight: 600, color: 'var(--text-3)' },
  close: { lineHeight: 1, color: 'var(--text-3)', padding: rem(2) },
  list: { display: 'flex', flexDirection: 'column', gap: rem(6) },
  row: {
    display: 'flex', flexDirection: 'column', gap: rem(6), padding: rem('9px 11px'),
    background: 'var(--surface2)', borderRadius: 10, border: '0.5px solid var(--border)',
  },
  rowHead: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: rem(8) },
  day: { fontSize: rem(13), fontWeight: 700, fontFamily: 'var(--font-heading)' },
  count: { fontSize: rem(11), fontWeight: 600, color: 'var(--text-3)' },
  chipRow: { display: 'flex', flexWrap: 'wrap', gap: rem(4) },
  chip: {
    fontSize: rem(11), fontWeight: 600, color: 'var(--text-2)', background: 'var(--surface)',
    border: '0.5px solid var(--border)', borderRadius: 12, padding: rem('2px 8px'),
    maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  },
  rowActions: { display: 'flex', gap: rem(6), flexWrap: 'wrap' },
  small: {
    padding: rem('4px 10px'), borderRadius: 8, fontSize: rem(12), fontWeight: 600,
    color: 'var(--text-1)', background: 'var(--surface)', border: '1px solid var(--border-md)',
  },
  ghost: {
    padding: rem('4px 10px'), borderRadius: 8, fontSize: rem(12), fontWeight: 600,
    color: 'var(--text-3)', background: 'transparent', border: '1px solid var(--border)',
  },
  footerRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: rem(10), flexWrap: 'wrap' },
  hint: { fontSize: rem(11), color: 'var(--text-3)', flex: 1, minWidth: 120 },
  divider: { height: 1, background: 'var(--border)', margin: rem('2px 0') },
  section: { display: 'flex', flexDirection: 'column', gap: rem(5) },
  label: {
    fontSize: rem(11), fontWeight: 700, color: 'var(--text-2)', letterSpacing: '0.08em',
    textTransform: 'uppercase', fontFamily: 'var(--font-heading)', fontStyle: 'italic',
  },
  options: { display: 'flex', gap: rem(5), flexWrap: 'wrap' },
  option: {
    padding: rem('5px 10px'), borderRadius: 8, fontSize: rem(12), fontWeight: 600,
    color: 'var(--text-2)', background: 'var(--surface2)', border: '1px solid var(--border)',
  },
  // The `border` shorthand (not borderColor) in every state: mixing the two
  // leaves a deselected option with currentColor borders when React diffs styles.
  optionOn: { background: 'var(--blue-fill)', color: 'var(--on-blue)', border: '1px solid var(--blue-fill)' },
  optionDanger: { background: 'var(--red)', color: 'white', border: '1px solid var(--red)' },
  warn: { fontSize: rem(11), fontWeight: 600, color: 'var(--red-text)' },
  notice: { fontSize: rem(12), fontWeight: 600, color: 'var(--green-text)' },
  error: { fontSize: rem(12), fontWeight: 600, color: 'var(--red-text)' },
  actions: { display: 'flex', gap: rem(6), justifyContent: 'flex-end', alignItems: 'center' },
  cancel: {
    padding: rem('6px 12px'), borderRadius: 8, background: 'var(--surface2)',
    color: 'var(--text-2)', fontSize: rem(13), fontWeight: 600,
  },
  primary: {
    padding: rem('6px 14px'), borderRadius: 8, background: 'var(--blue-fill)',
    color: 'var(--on-blue)', fontSize: rem(13), fontWeight: 600,
  },
  primaryDanger: { background: 'var(--red)' },
  primaryOff: { opacity: 0.5, cursor: 'not-allowed' },
};
