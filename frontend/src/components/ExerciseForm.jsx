import { useState } from 'react';
import { rem } from '../ui/scale';
import { api } from '../api';
import Icon from './Icon';

const TYPES = ['strength', 'cardio'];

// Shared by the Manage → Workouts editor and the Workouts tab's picker, for
// creating and editing, so the two can't drift apart on fields or validation.
export default function ExerciseForm({ exercise, onSaved, onCancel }) {
  const editing = Boolean(exercise);
  const [draft, setDraft] = useState({
    name: exercise?.name || '',
    equipment: exercise?.equipment || '',
    type: exercise?.type || 'strength',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const canSubmit = Boolean(draft.name.trim() && draft.equipment.trim()) && !saving;

  async function submit(e) {
    e.preventDefault();
    if (!canSubmit) return;
    setSaving(true);
    setError('');
    try {
      const fields = { name: draft.name.trim(), equipment: draft.equipment.trim(), type: draft.type };
      const res = editing
        ? await api.updateExercise(exercise.id, fields)
        : await api.addExercise(fields.name, fields.equipment, fields.type);
      // Keep the equipment and type: adding a batch to one group is the common case.
      if (!editing) setDraft(prev => ({ name: '', equipment: prev.equipment, type: prev.type }));
      onSaved(res.exercise);
    } catch (err) {
      console.error(err);
      setError(editing ? 'Could not save that exercise.' : 'Could not add that exercise.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} style={s.form}>
      <div style={s.label}>
        <Icon name={editing ? 'pencil' : 'plus'} size={15} /> {editing ? 'Edit exercise' : 'New exercise'}
      </div>
      <label style={s.field}>
        Name
        <input
          style={s.input} type="text" placeholder="e.g. Bench press"
          value={draft.name} onChange={e => setDraft(prev => ({ ...prev, name: e.target.value }))}
        />
      </label>
      <label style={s.field}>
        Equipment
        <input
          style={s.input} type="text" placeholder="e.g. Dumbbells"
          value={draft.equipment} onChange={e => setDraft(prev => ({ ...prev, equipment: e.target.value }))}
        />
      </label>
      <label style={s.field}>
        Type
        <select
          style={{ ...s.input, fontFamily: 'inherit' }}
          value={draft.type} onChange={e => setDraft(prev => ({ ...prev, type: e.target.value }))}
        >
          {TYPES.map(t => <option key={t} value={t}>{t}</option>)}
        </select>
      </label>
      {error && <div style={s.error}>{error}</div>}
      <button type="submit" style={{ ...s.submit, ...(canSubmit ? {} : s.submitDisabled) }} disabled={!canSubmit}>
        {saving ? 'Saving…' : editing ? 'Save changes' : 'Create exercise'}
      </button>
      {editing && onCancel && (
        <button type="button" style={s.cancel} onClick={onCancel}>Cancel</button>
      )}
    </form>
  );
}

const s = {
  form: { display: 'flex', flexDirection: 'column', gap: rem(12), fontFamily: 'inherit' },
  label: {
    display: 'flex', alignItems: 'center', gap: rem(6), fontSize: rem(13), fontWeight: 700,
    color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: '0.04em',
    fontFamily: 'var(--font-heading)', fontStyle: 'italic',
  },
  field: { display: 'flex', flexDirection: 'column', gap: rem(5), fontSize: rem(13), fontWeight: 600, color: 'var(--text-2)' },
  input: {
    padding: rem('8px 10px'), borderRadius: 8, border: '1px solid var(--border-md)',
    fontSize: rem(15), background: 'var(--bg)', boxSizing: 'border-box',
  },
  error: { fontSize: rem(13), color: 'var(--red)' },
  submit: {
    width: '100%', padding: rem('11px'), borderRadius: 8, border: 'none',
    background: 'var(--blue-fill)', color: 'var(--on-blue)', fontSize: rem(15), fontWeight: 700,
    cursor: 'pointer', fontFamily: 'inherit',
  },
  submitDisabled: { opacity: 0.5, cursor: 'default' },
  // Same inset fill as the fields above it: a transparent Cancel with a hairline
  // border disappeared into the card and read as plain text, not a button.
  cancel: {
    width: '100%', padding: rem('10px'), borderRadius: 8, border: '1px solid var(--border-md)',
    background: 'var(--bg)', color: 'var(--text-2)', fontSize: rem(14), fontWeight: 600,
    cursor: 'pointer', fontFamily: 'inherit',
  },
};
