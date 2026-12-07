import { rem } from '../ui/scale';
import { useState, useEffect } from 'react';
import { api } from '../api';
import { useIsDarkTheme } from '../hooks/useIsDarkTheme';
import { accentText } from '../utils/accentColor';

export default function ShoppingList() {
  const isDark = useIsDarkTheme();
  const [data, setData] = useState(null);
  const [people, setPeople] = useState([]);
  const [newItemName, setNewItemName] = useState('');
  const [newItemAmount, setNewItemAmount] = useState('');
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => { refresh(); }, []);
  useEffect(() => {
    api.people().then(res => setPeople(res.people || [])).catch(console.error);
  }, []);

  function refresh() {
    api.getShoppingList().then(setData).catch(console.error);
  }

  function personColorFor(mealSource) {
    const match = people.find(p => p.name.toLowerCase() === (mealSource || '').toLowerCase());
    return match?.color;
  }

  async function toggle(id) {
    await api.toggleShoppingItem(id);
    setData(prev => ({
      items: prev.items.map(i => i.id !== id ? i : { ...i, checked: !i.checked })
    }));
  }

  async function clearChecked() {
    await api.clearCheckedItems();
    setData(prev => ({ items: prev.items.filter(i => !i.checked) }));
  }

  // What you bought is remembered, so the pantry stops suggesting it — but
  // only when asked, because checked-off foil and dish soap aren't food.
  async function moveCheckedToPantry() {
    setNotice('');
    try {
      const res = await api.moveCheckedToPantry();
      setData(prev => ({ items: prev.items.filter(i => !i.checked) }));
      const moved = res.moved.length;
      const had = res.alreadyHad.length;
      setNotice(
        `${moved} moved to the pantry`
        + (had ? ` · ${had} already there` : '')
        + '.'
      );
    } catch (err) {
      setNotice(err.message || 'That could not be moved.');
    }
  }

  async function addManualItem() {
    if (!newItemName.trim()) return;
    setAdding(true);
    try {
      await api.addToShoppingList(
        [{ name: newItemName.trim(), amount: newItemAmount.trim() || '', unit: '' }],
        'General'
      );
      setNewItemName('');
      setNewItemAmount('');
      refresh();
    } finally {
      setAdding(false);
    }
  }

  if (!data) return <div style={s.empty}>Loading shopping list…</div>;

  const groups = groupByMeal(data.items);
  const checkedCount = data.items.filter(i => i.checked).length;

  return (
    <div style={s.wrap}>
      <div style={s.header}>
        <div style={s.headerLeft}>
          <div style={s.title}>Shopping List</div>
          <div style={s.countBadge}>{data.items.length} item{data.items.length === 1 ? '' : 's'}</div>
        </div>
        <div style={s.headerActions}>
          <button style={s.clearBtn} onClick={moveCheckedToPantry} disabled={checkedCount === 0}>
            → Pantry {checkedCount > 0 ? `(${checkedCount})` : ''}
          </button>
          <button style={s.clearBtn} onClick={clearChecked} disabled={checkedCount === 0}>
            Clear checked {checkedCount > 0 ? `(${checkedCount})` : ''}
          </button>
        </div>
      </div>

      {notice && <div style={s.notice}>{notice}</div>}

      <div style={s.addRow}>
        <input
          style={s.addNameInput}
          type="text"
          placeholder="Add an item…"
          value={newItemName}
          onChange={e => setNewItemName(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') addManualItem(); }}
        />
        <input
          style={s.addAmountInput}
          type="text"
          placeholder="Qty (optional)"
          value={newItemAmount}
          onChange={e => setNewItemAmount(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') addManualItem(); }}
        />
        <button style={s.addBtn} onClick={addManualItem} disabled={adding || !newItemName.trim()}>
          {adding ? 'Adding…' : 'Add'}
        </button>
      </div>

      {data.items.length === 0 && <div style={s.empty}>Your shopping list is empty.</div>}

      <div style={s.groups}>
        {groups.map(([mealSource, items]) => {
          const personColor = personColorFor(mealSource);
          return (
            <div
              key={mealSource}
              style={{ ...s.group, ...(personColor ? { borderLeft: `4px solid ${personColor}` } : {}) }}
            >
              <div style={{ ...s.groupTitle, ...(personColor ? { color: accentText(personColor, isDark) } : {}) }}>
                {mealSource || 'Other'}
              </div>
              <div style={s.itemList}>
                {items.map(item => (
                  <label key={item.id} style={s.item}>
                    <input
                      type="checkbox"
                      checked={item.checked}
                      onChange={() => toggle(item.id)}
                      style={{ ...s.checkbox, ...(personColor ? { accentColor: personColor } : {}) }}
                    />
                    <span style={{ ...s.itemName, ...(item.checked ? s.itemChecked : {}) }}>
                      {item.name}
                      {(item.amount || item.unit) && (
                        <span style={s.itemQty}>
                          {' '}— {item.amount ?? ''} {item.unit || ''}
                        </span>
                      )}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function groupByMeal(items) {
  const map = new Map();
  for (const item of items) {
    const key = item.mealSource || '';
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  return Array.from(map.entries());
}

const s = {
  wrap: { padding: rem(20), overflowY: 'auto', height: '100%' },
  empty: { padding: rem(20), color: 'var(--text-3)' },
  header: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: rem(8), flexWrap: 'wrap', marginBottom: rem(18) },
  headerLeft: { display: 'flex', alignItems: 'center', gap: rem(10) },
  title: { fontSize: rem(21), fontWeight: 700, color: 'var(--text-1)', fontFamily: 'var(--font-heading)', whiteSpace: 'nowrap' },
  countBadge: {
    fontSize: rem(13), fontWeight: 700, padding: rem('3px 9px'), borderRadius: 20,
    background: 'var(--bg)', border: '0.5px solid var(--border)', color: 'var(--text-2)',
  },
  headerActions: { display: 'flex', alignItems: 'center', gap: rem(8), flexWrap: 'wrap' },
  notice: { fontSize: rem(14), color: 'var(--text-2)', marginBottom: rem(14), maxWidth: 640 },
  clearBtn: {
    padding: rem('8px 14px'), borderRadius: 8, border: '0.5px solid var(--border)',
    background: 'var(--bg)', color: 'var(--text-1)', fontSize: rem(15), fontWeight: 600,
    cursor: 'pointer',
  },
  addRow: { display: 'flex', gap: rem(8), flexWrap: 'wrap', marginBottom: rem(18), maxWidth: 640 },
  addNameInput: {
    flex: '1 1 140px', padding: rem('9px 12px'), borderRadius: 8, border: '1px solid var(--border-md)',
    fontSize: rem(15), background: 'var(--bg)', color: 'var(--text-1)', minWidth: 0,
  },
  addAmountInput: {
    width: 130, padding: rem('9px 12px'), borderRadius: 8, border: '1px solid var(--border-md)',
    fontSize: rem(15), background: 'var(--bg)', color: 'var(--text-1)', minWidth: 0,
  },
  addBtn: {
    padding: rem('9px 16px'), borderRadius: 8, border: 'none',
    background: 'var(--blue-fill)', color: 'var(--on-blue)', fontSize: rem(15), fontWeight: 600,
    cursor: 'pointer', flexShrink: 0,
  },
  groups: { display: 'flex', flexDirection: 'column', gap: rem(16), maxWidth: 640 },
  group: {
    background: 'var(--surface)', borderRadius: 16, padding: rem(14),
    border: '0.5px solid var(--border)', boxShadow: 'var(--shadow-sm)',
  },
  groupTitle: {
    fontSize: rem(14), fontWeight: 700, color: 'var(--text-3)', textTransform: 'uppercase',
    letterSpacing: '0.05em', marginBottom: rem(10), fontFamily: 'var(--font-heading)', fontStyle: 'italic',
  },
  itemList: { display: 'flex', flexDirection: 'column', gap: rem(4) },
  item: {
    display: 'flex', alignItems: 'center', gap: rem(10), padding: rem('7px 4px'),
    cursor: 'pointer', borderRadius: 6,
  },
  checkbox: { width: 19, height: 19, flexShrink: 0, cursor: 'pointer' },
  itemName: { fontSize: rem(15), color: 'var(--text-1)' },
  itemChecked: { textDecoration: 'line-through', color: 'var(--text-3)' },
  itemQty: { fontSize: rem(14), color: 'var(--text-3)' },
};
