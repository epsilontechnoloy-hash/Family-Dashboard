import { rem } from '../ui/scale';
import { onActivateKey } from '../ui/keyboard';
import { useIsDarkTheme } from '../hooks/useIsDarkTheme';
import { accentText } from '../utils/accentColor';
import { useState, useEffect } from 'react';
import { api } from '../api';
import { attemptSave } from '../utils/saveRollback.mjs';
import Icon from './Icon';
import ScreenHeader from './ScreenHeader';

const LIST_COLORS = ['#2563eb', '#059669', '#db2777', '#d97706', '#7c3aed', '#0891b2'];

export default function Tasks({ compact = false }) {
  const isDark = useIsDarkTheme();
  const [data, setData] = useState(null);
  const [newListName, setNewListName] = useState('');
  const [draft, setDraft] = useState({});
  // A task that failed to save keeps its old tick, and this says why.
  const [saveError, setSaveError] = useState('');

  useEffect(() => { refresh(); }, []);

  function refresh() {
    api.tasks().then(setData).catch(console.error);
  }

  async function addList() {
    const name = newListName.trim();
    if (!name) return;
    const color = LIST_COLORS[(data?.lists.length || 0) % LIST_COLORS.length];
    await api.addTaskList(name, color);
    setNewListName('');
    refresh();
  }

  async function deleteList(listId) {
    await api.deleteTaskList(listId);
    setData(prev => ({ lists: prev.lists.filter(l => l.id !== listId) }));
  }

  async function addTask(listId) {
    const text = (draft[listId] || '').trim();
    if (!text) return;
    const res = await api.addTask(listId, text);
    setDraft(prev => ({ ...prev, [listId]: '' }));
    setData(prev => ({
      lists: prev.lists.map(l => l.id !== listId ? l : { ...l, tasks: [...l.tasks, res.task] })
    }));
  }

  async function toggleTask(listId, taskId) {
    // The tick only moves once the save lands, so a failed one stays unticked.
    const saved = await attemptSave(() => api.toggleTask(listId, taskId));
    if (!saved.ok) {
      setSaveError(saved.error);
      return;
    }
    setSaveError('');
    setData(prev => ({
      lists: prev.lists.map(l => l.id !== listId ? l : {
        ...l, tasks: l.tasks.map(t => t.id !== taskId ? t : { ...t, done: !t.done })
      })
    }));
  }

  async function deleteTask(listId, taskId) {
    await api.deleteTask(listId, taskId);
    setData(prev => ({
      lists: prev.lists.map(l => l.id !== listId ? l : { ...l, tasks: l.tasks.filter(t => t.id !== taskId) })
    }));
  }

  if (!data) return <div style={s.empty}>Loading tasks…</div>;

  if (compact) {
    return (
      <div style={s.compactWrap}>
        {saveError && <div role="alert" style={s.saveError}>{saveError}</div>}
        {data.lists.length === 0 && <div style={s.empty}>No task lists yet.</div>}
        {data.lists.map(list => {
          const active = list.tasks.filter(t => !t.done);
          return (
            <div key={list.id} style={{ ...s.compactList, borderLeft: `3px solid ${list.color}` }}>
              <div style={{ ...s.compactTitle, color: accentText(list.color, isDark) }}>
                {list.name} <span style={s.compactCount}>{active.length}</span>
              </div>
              {active.length === 0 ? (
                <div style={s.compactDone}>All done 🎉</div>
              ) : (
                active.slice(0, 4).map(t => (
                  <div
                    key={t.id}
                    role="checkbox"
                    tabIndex={0}
                    aria-checked={t.done}
                    aria-label={t.text}
                    style={s.compactItem}
                    onClick={() => toggleTask(list.id, t.id)}
                    onKeyDown={e => onActivateKey(e, () => toggleTask(list.id, t.id))}
                  >
                    <span style={s.compactDot} />
                    {t.text}
                  </div>
                ))
              )}
              {active.length > 4 && <div style={s.compactMore}>+{active.length - 4} more</div>}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div style={s.wrap}>
      <ScreenHeader title="Tasks" subtitle="Lists for the household." />
      {saveError && <div role="alert" style={s.saveError}>{saveError}</div>}
      <div style={s.addListRow}>
        <input
          style={s.addListInput}
          placeholder="New list name…"
          value={newListName}
          onChange={e => setNewListName(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && addList()}
        />
        <button style={s.addListBtn} onClick={addList}>+ Add List</button>
      </div>

      {data.lists.length === 0 && <div style={s.empty}>No task lists yet. Create one above.</div>}

      <div style={s.lists}>
        {data.lists.map(list => {
          const done = list.tasks.filter(t => t.done).length;
          return (
            <div key={list.id} style={{ ...s.list, borderTop: `4px solid ${list.color}` }}>
              <div style={s.listHead}>
                <div style={{ ...s.listTitle, color: accentText(list.color, isDark) }}>{list.name}</div>
                <div style={s.listCount}>{done}/{list.tasks.length}</div>
                <button style={s.deleteListBtn} onClick={() => deleteList(list.id)} aria-label="Delete list"><Icon name="x" size={16} /></button>
              </div>

              <div style={s.taskList}>
                {list.tasks.map(t => (
                  <div key={t.id} style={s.taskRow}>
                    <label style={s.taskLabel}>
                      <input
                        type="checkbox"
                        checked={t.done}
                        onChange={() => toggleTask(list.id, t.id)}
                        style={{ accentColor: list.color }}
                      />
                      <span style={{ ...s.taskText, ...(t.done ? s.taskDone : {}) }}>{t.text}</span>
                    </label>
                    <button style={s.deleteTaskBtn} onClick={() => deleteTask(list.id, t.id)} aria-label="Delete task"><Icon name="x" size={14} /></button>
                  </div>
                ))}
              </div>

              <div style={s.addTaskRow}>
                <input
                  style={s.addTaskInput}
                  placeholder="Add a task…"
                  value={draft[list.id] || ''}
                  onChange={e => setDraft(prev => ({ ...prev, [list.id]: e.target.value }))}
                  onKeyDown={e => e.key === 'Enter' && addTask(list.id)}
                />
                <button style={s.addTaskBtn} onClick={() => addTask(list.id)}>+</button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const s = {
  // Capped so a task list on a wall display stays a readable column instead of
  // a 2300px-wide input stretched across the screen.
  wrap: { display: 'flex', flexDirection: 'column', gap: rem(16), padding: rem(16), overflowY: 'auto', height: '100%', maxWidth: rem(1000) },
  empty: { padding: rem(20), color: 'var(--text-3)' },
  saveError: {
    fontSize: rem(13), fontWeight: 600, color: 'var(--red-text)',
    background: 'color-mix(in srgb, var(--red) 14%, var(--surface))',
    border: '1px solid color-mix(in srgb, var(--red) 30%, transparent)',
    borderRadius: 'var(--radius-md)', padding: rem('8px 12px'),
  },
  addListRow: { display: 'flex', gap: rem(8), flexWrap: 'wrap' },
  addListInput: {
    // minWidth 0 lets the input give up room instead of pushing the button
    // past the pane's right edge on a phone.
    flex: 1, minWidth: 0, padding: rem('10px 12px'), borderRadius: 10, border: '0.5px solid var(--border-md)',
    background: 'var(--surface)', fontSize: rem(15),
  },
  addListBtn: {
    padding: rem('10px 16px'), borderRadius: 10, background: 'var(--blue-fill)', color: 'var(--on-blue)',
    fontSize: rem(15), fontWeight: 600, whiteSpace: 'nowrap',
  },
  lists: { display: 'flex', flexDirection: 'column', gap: rem(14) },
  list: {
    background: 'var(--surface)', borderRadius: 16, padding: rem(16),
    boxShadow: 'var(--shadow-sm)', border: '0.5px solid var(--border)',
  },
  listHead: { display: 'flex', alignItems: 'center', gap: rem(10), marginBottom: rem(10) },
  listTitle: { fontSize: rem(17), fontWeight: 700, flex: 1 },
  listCount: { fontSize: rem(14), color: 'var(--text-3)', fontWeight: 600 },
  deleteListBtn: { color: 'var(--text-3)', padding: rem(4), display: 'flex', alignItems: 'center' },
  taskList: { display: 'flex', flexDirection: 'column', gap: rem(6) },
  taskRow: {
    display: 'flex', alignItems: 'center', gap: rem(8), padding: rem('6px 8px'),
    borderRadius: 8, background: 'var(--bg)',
  },
  taskLabel: { display: 'flex', alignItems: 'center', gap: rem(8), flex: 1, cursor: 'pointer' },
  taskText: { fontSize: rem(15), color: 'var(--text-1)' },
  taskDone: { textDecoration: 'line-through', color: 'var(--text-3)' },
  deleteTaskBtn: { color: 'var(--text-3)', padding: rem(4), display: 'flex', alignItems: 'center' },
  addTaskRow: { display: 'flex', gap: rem(6), marginTop: rem(10) },
  addTaskInput: {
    flex: 1, padding: rem('7px 10px'), borderRadius: 8, border: '0.5px solid var(--border-md)',
    background: 'var(--bg)', fontSize: rem(14),
  },
  addTaskBtn: {
    width: 30, borderRadius: 8, background: 'var(--bg)', border: '0.5px solid var(--border-md)',
    fontSize: rem(17), fontWeight: 600, color: 'var(--text-2)',
  },

  compactWrap: { display: 'flex', flexDirection: 'column', gap: rem(10), padding: rem(14), overflowY: 'auto', height: '100%' },
  compactList: { background: 'var(--bg)', borderRadius: 10, padding: rem('10px 12px') },
  compactTitle: { fontSize: rem(14), fontWeight: 700, marginBottom: rem(6) },
  compactCount: { fontSize: rem(12), fontWeight: 600, opacity: 0.7 },
  compactItem: {
    fontSize: rem(14), color: 'var(--text-1)', padding: rem('3px 0'), display: 'flex',
    alignItems: 'center', gap: rem(6), cursor: 'pointer',
  },
  compactDot: { width: 5, height: 5, borderRadius: '50%', background: 'var(--text-faint)', flexShrink: 0 },
  compactDone: { fontSize: rem(14), color: 'var(--text-3)' },
  compactMore: { fontSize: rem(13), color: 'var(--text-3)', marginTop: rem(2) },
};
