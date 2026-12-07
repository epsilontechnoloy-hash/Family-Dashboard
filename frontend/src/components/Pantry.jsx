import { rem } from '../ui/scale';
import { useState, useEffect, useRef } from 'react';
import { api } from '../api';
import { needsFromPlan } from '../utils/pantryNeeds.mjs';
import amountText from '../utils/amountText';
import useEscapeToClear from '../hooks/useEscapeToClear';
import { toDateStr, getThreeWeekRanges, parseDateStr } from '../utils/weekDates';
import Icon from './Icon';

const EMPTY_DRAFT = { name: '', count: '', unit: '', size: '' };
// Same window as the planner's toast: long enough to notice after looking back
// at the row you just changed.
const UNDO_WINDOW_MS = 8000;

// "Sun 7" — the same shorthand the planner uses for a night.
function nightLabel(date) {
  return `${parseDateStr(date).toLocaleDateString([], { weekday: 'short' })} ${parseDateStr(date).getDate()}`;
}

// "boxes" → "box": the pack line reads "0.2 kg each box", not "each boxes".
function singularUnit(unit) {
  const word = String(unit || '').trim();
  if (!word) return '';
  if (/ies$/i.test(word)) return `${word.slice(0, -3)}y`;
  if (/(?:ch|sh|x|z)es$/i.test(word)) return word.slice(0, -2);
  if (/s$/i.test(word) && !/(?:ss|us)$/i.test(word)) return word.slice(0, -1);
  return word;
}

// "0.2 kg each box" — what one of the counted things holds. Rows without a
// size keep just their unit, so "tins" still says what the count counts.
function packLine(item) {
  const size = String(item.size || '').trim();
  if (size) {
    const unit = singularUnit(item.unit);
    return unit ? `${size} each ${unit}` : size;
  }
  return String(item.unit || '').trim();
}

// One short line for the meals the pantry can't cover, so the page never
// promises a complete list it can't deliver.
function notCoveredText(skipped) {
  if (!skipped.length) return '';
  const reasons = new Map();
  for (const item of skipped) reasons.set(item.mealName, item.reason);
  const parts = [...reasons].map(([name, reason]) =>
    `${name} (${reason === 'no-recipe' ? 'no recipe' : 'no ingredients'})`
  );
  return `Not covered: ${parts.join(', ')}`;
}

export default function Pantry() {
  const [items, setItems] = useState(null);
  const [days, setDays] = useState({});
  const [library, setLibrary] = useState([]);
  const [shopping, setShopping] = useState([]);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(null); // { id, name, count, unit }
  const [savingEdit, setSavingEdit] = useState(false);
  const [addingToShopping, setAddingToShopping] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  // The two one-tap actions here (removing a row, "Add all") both change
  // something outside this page, so each leaves one Undo behind — the newest
  // replaces the one before, as in the planner.
  const [undo, setUndo] = useState(null); // { label, run }
  const undoTimer = useRef(null);
  const focusAfterClose = useRef(null);
  const rowRefs = useRef(new Map());

  useEffect(() => () => clearTimeout(undoTimer.current), []);

  // Save and Escape both take focus off the row; put it back on the name so
  // another edit can start without tabbing from the top of the page.
  useEffect(() => {
    if (editing || !focusAfterClose.current) return;
    rowRefs.current.get(focusAfterClose.current)?.focus();
    focusAfterClose.current = null;
  }, [editing]);

  useEscapeToClear(editing, () => closeEditor(editing?.id));

  function rememberUndo(label, run) {
    clearTimeout(undoTimer.current);
    setUndo({ label, run });
    undoTimer.current = setTimeout(() => setUndo(null), UNDO_WINDOW_MS);
  }

  async function undoLast() {
    if (!undo) return;
    clearTimeout(undoTimer.current);
    const { run } = undo;
    setUndo(null);
    setError('');
    try {
      await run();
    } catch (err) {
      report(err);
    }
  }

  const today = new Date();
  const weeks = getThreeWeekRanges(today, 4);
  const fromDate = toDateStr(today);
  const toDate = toDateStr(weeks[weeks.length - 1].end);

  useEffect(() => {
    Promise.all([
      api.getPantry(),
      api.meals(fromDate, toDate),
      api.getMealLibrary(),
      api.getShoppingList(),
    ]).then(([pantryRes, mealsRes, libraryRes, shoppingRes]) => {
      setItems(pantryRes.items || []);
      setDays(mealsRes.days || {});
      setLibrary(libraryRes.meals || []);
      setShopping(shoppingRes.items || []);
    }).catch(err => setError(err.message));
    // The window is fixed when the page opens; opening it again re-derives it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function report(err) {
    setError(err.message || 'That did not save.');
    setNotice('');
  }

  async function refreshPantry() {
    const res = await api.getPantry();
    setItems(res.items || []);
  }

  async function addItem() {
    const name = draft.name.trim();
    if (!name || saving) return;
    setSaving(true);
    setError('');
    try {
      const res = await api.addToPantry({
        name,
        quantity: draft.count === '' ? null : draft.count,
        unit: draft.unit.trim(),
        size: draft.size.trim(),
      });
      await refreshPantry();
      setDraft(EMPTY_DRAFT);
      if (res.added.length) {
        setNotice(`${res.added[0].name} added.`);
      } else if (res.updated.length) {
        const item = res.updated[0];
        setNotice(item.quantity === null ? `${item.name} updated.` : `${item.name} set to ${item.quantity}.`);
      } else {
        setNotice(`${name} is already in the pantry.`);
      }
    } catch (err) {
      report(err);
    } finally {
      setSaving(false);
    }
  }

  function closeEditor(id) {
    focusAfterClose.current = id;
    setEditing(null);
  }

  // The row's name opens the editor. A blank count means "some in the cupboard"
  // rather than zero, the same rule the add form uses.
  function startEdit(item) {
    setEditing({
      id: item.id,
      name: item.name,
      count: typeof item.quantity === 'number' ? String(item.quantity) : '',
      unit: item.unit || '',
      size: item.size || '',
    });
    setError('');
    setNotice('');
  }

  async function saveEdit() {
    if (!editing || savingEdit) return;
    const name = editing.name.trim();
    if (!name) return;
    setSavingEdit(true);
    setError('');
    try {
      await api.updatePantryItem({
        id: editing.id,
        name,
        quantity: editing.count === '' ? null : editing.count,
        unit: editing.unit.trim(),
        size: editing.size.trim(),
      });
      await refreshPantry();
      closeEditor(editing.id);
      setNotice(`${name} updated.`);
    } catch (err) {
      report(err);
    } finally {
      setSavingEdit(false);
    }
  }

  // Enter in a field saves; on the buttons it is their own click, not a second
  // save.
  function editKey(e) {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') saveEdit();
  }

  // A count is a shelf level, so stepping it is the whole edit: the row moves
  // at once and the save follows.
  async function stepCount(item, delta) {
    const next = Math.max(0, (item.quantity ?? 0) + delta);
    if (next === item.quantity) return;
    setItems(prev => prev.map(i => i.id === item.id ? { ...i, quantity: next } : i));
    setError('');
    try {
      await api.addToPantry({ name: item.name, quantity: next, unit: item.unit });
    } catch (err) {
      report(err);
      await refreshPantry().catch(() => {});
    }
  }

  async function removeItem(item) {
    setItems(prev => prev.filter(i => i.id !== item.id));
    setError('');
    // Put back exactly what was there: the name, its count (or none) and unit.
    rememberUndo(`Removed ${item.name}.`, async () => {
      await api.addToPantry({ name: item.name, quantity: item.quantity, unit: item.unit });
      await refreshPantry();
    });
    try {
      await api.removePantryItem(item.id);
    } catch (err) {
      report(err);
      await refreshPantry().catch(() => {});
    }
  }

  async function addToShopping(toAdd) {
    if (!toAdd.length || addingToShopping) return;
    setAddingToShopping(true);
    setError('');
    try {
      // A known shop pack sets both the quantity and the size; otherwise the
      // recipe amount is a first guess at the pack.
      const res = await api.addToShoppingList(
        toAdd.map(need => need.packs
          ? { name: need.name, amount: need.packs, unit: '', size: need.packSize }
          : { name: need.name, amount: need.amount, unit: need.unit, size: amountText(need) }),
        'Meal plan'
      );
      const addedIds = (res.items || []).map(item => item.id);
      const list = await api.getShoppingList();
      setShopping(list.items || []);
      rememberUndo(`Added ${addedIds.length} item${addedIds.length === 1 ? '' : 's'} to the shopping list.`, async () => {
        await api.removeShoppingItems(addedIds);
        const back = await api.getShoppingList();
        setShopping(back.items || []);
      });
    } catch (err) {
      report(err);
    } finally {
      setAddingToShopping(false);
    }
  }

  if (!items) {
    return <div style={s.empty} role={error ? 'alert' : undefined}>
      {error || 'Loading the pantry…'}
    </div>;
  }

  const { needs, skipped, planned, checked } = needsFromPlan({ days, library, pantry: items, shopping, fromDate, toDate });
  const toBuy = needs.filter(need => !need.onList);
  const pantryItems = [...items].sort((a, b) => a.name.localeCompare(b.name));
  const notCovered = notCoveredText(skipped);

  return (
    <div style={s.wrap}>
      <div style={s.header}>
        <div style={s.headerLeft}>
          <div style={s.title}>Pantry</div>
          <div style={s.countBadge}>{items.length} item{items.length === 1 ? '' : 's'}</div>
        </div>
      </div>

      <div style={s.addRow}>
        <input
          style={s.addNameInput}
          type="text"
          placeholder="Add what's in the cupboard…"
          value={draft.name}
          onChange={e => setDraft(prev => ({ ...prev, name: e.target.value }))}
          onKeyDown={e => { if (e.key === 'Enter') addItem(); }}
        />
        <input
          style={s.addSmallInput}
          type="number"
          min="0"
          step="1"
          placeholder="Count"
          value={draft.count}
          onChange={e => setDraft(prev => ({ ...prev, count: e.target.value }))}
          onKeyDown={e => { if (e.key === 'Enter') addItem(); }}
        />
        <input
          style={s.addSmallInput}
          type="text"
          placeholder="Unit"
          value={draft.unit}
          onChange={e => setDraft(prev => ({ ...prev, unit: e.target.value }))}
          onKeyDown={e => { if (e.key === 'Enter') addItem(); }}
        />
        <input
          style={s.addSmallInput}
          type="text"
          placeholder="Size per pack (12 oz)"
          value={draft.size}
          onChange={e => setDraft(prev => ({ ...prev, size: e.target.value }))}
          onKeyDown={e => { if (e.key === 'Enter') addItem(); }}
        />
        <button style={s.addBtn} onClick={addItem} disabled={saving || !draft.name.trim()}>
          {saving ? 'Adding…' : 'Add'}
        </button>
      </div>
      <div style={s.hint}>Leave the count blank for spices, oils and anything you can't count.</div>

      {error && <div role="alert" style={s.error}>{error}</div>}
      {notice && <div style={s.notice}>{notice}</div>}

      <div style={s.section}>In the pantry</div>
      {pantryItems.length === 0 ? (
        <div style={s.empty}>
          Nothing tracked yet — add what's in the cupboard and the meal plan stops suggesting it.
        </div>
      ) : (
        <div style={s.card}>
          {pantryItems.map(item => {
            const counted = typeof item.quantity === 'number';
            if (editing && editing.id === item.id) {
              return (
                <div key={item.id} style={s.editRow} role="group" aria-label={`Edit ${item.name}`} onKeyDown={editKey}>
                  <input
                    style={s.addNameInput}
                    type="text"
                    aria-label="Item name"
                    value={editing.name}
                    autoFocus
                    onChange={e => setEditing(prev => ({ ...prev, name: e.target.value }))}
                  />
                  <input
                    style={s.addSmallInput}
                    type="number"
                    min="0"
                    step="1"
                    placeholder="Count"
                    aria-label="Count"
                    value={editing.count}
                    onChange={e => setEditing(prev => ({ ...prev, count: e.target.value }))}
                  />
                  <input
                    style={s.addSmallInput}
                    type="text"
                    placeholder="Unit"
                    aria-label="Unit"
                    value={editing.unit}
                    onChange={e => setEditing(prev => ({ ...prev, unit: e.target.value }))}
                  />
                  <input
                    style={s.addSmallInput}
                    type="text"
                    placeholder="Size per pack (12 oz)"
                    aria-label="Size per pack"
                    value={editing.size}
                    onChange={e => setEditing(prev => ({ ...prev, size: e.target.value }))}
                  />
                  <button style={s.addBtn} onClick={saveEdit} disabled={savingEdit || !editing.name.trim()}>
                    {savingEdit ? 'Saving…' : 'Save'}
                  </button>
                  <button style={s.addAllBtn} onClick={() => closeEditor(editing.id)} disabled={savingEdit}>
                    Cancel
                  </button>
                </div>
              );
            }
            const pack = packLine(item);
            return (
              <div key={item.id} style={s.row}>
                <div style={s.itemMain}>
                  <button
                    style={s.nameBtn}
                    ref={el => {
                      if (el) rowRefs.current.set(item.id, el);
                      else rowRefs.current.delete(item.id);
                    }}
                    onClick={() => startEdit(item)}
                    title={`Edit ${item.name}`}
                  >
                    {item.name}
                  </button>
                  {pack && <span style={s.packMeta}>{pack}</span>}
                </div>
                {counted ? (
                  <div style={s.stepper}>
                    <button
                      style={s.stepBtn}
                      onClick={() => stepCount(item, -1)}
                      disabled={item.quantity <= 0}
                      aria-label={`One fewer ${item.name}`}
                    >
                      <Icon name="minus" size={14} />
                    </button>
                    <span style={s.countText}>
                      {item.quantity <= 0 ? 'none left' : item.quantity}
                    </span>
                    <button
                      style={s.stepBtn}
                      onClick={() => stepCount(item, 1)}
                      aria-label={`One more ${item.name}`}
                    >
                      <Icon name="plus" size={14} />
                    </button>
                  </div>
                ) : (
                  <span style={s.haveText}>have it</span>
                )}
                <button
                  style={s.stepBtn}
                  onClick={() => removeItem(item)}
                  title={`Remove ${item.name} from the pantry`}
                  aria-label={`Remove ${item.name} from the pantry`}
                >
                  <Icon name="trash" size={14} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div style={s.sectionHeader}>
        <div style={s.section}>Needs buying</div>
        <button
          style={s.addAllBtn}
          onClick={() => addToShopping(toBuy)}
          disabled={addingToShopping || toBuy.length === 0}
        >
          {addingToShopping ? 'Adding…' : `Add all to shopping${toBuy.length ? ` (${toBuy.length})` : ''}`}
        </button>
      </div>

      {needs.length === 0 ? (
        <div style={s.empty}>
          {planned === 0
            ? 'No meals planned for the next few weeks.'
            : checked === 0
              ? 'Nothing to buy yet — no planned meal needs checking against the pantry.'
              : 'Nothing to buy for the next few weeks.'}
        </div>
      ) : (
        <div style={s.card}>
          {needs.map(need => {
            const nights = [...new Set(need.meals.map(meal => meal.date))];
            const amount = [need.amount ?? '', need.unit || ''].filter(Boolean).join(' ');
            const when = nights.length ? `for ${nights.map(nightLabel).join(', ')}` : '';
            return (
              <div key={need.name} style={s.row}>
                <div style={s.needMain}>
                  <span style={s.needName}>{need.name}</span>
                  <span style={s.needMeta}>{[amount, when].filter(Boolean).join(' ')}</span>
                </div>
                <div style={s.rowEnd}>
                  {need.packs ? (
                    <div style={s.buyTag}>
                      <span style={s.buyCap}>to buy</span>
                      <span style={s.buyChip}>
                        <span style={s.buyCount}>{need.packs}</span>
                        <span style={s.buySize}>× {need.packSize}</span>
                      </span>
                    </div>
                  ) : null}
                  {need.onList ? (
                    <span style={s.onList}>On list</span>
                  ) : (
                    <button
                      style={s.addOneBtn}
                      onClick={() => addToShopping([need])}
                      disabled={addingToShopping}
                    >
                      + Shopping
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {notCovered && <div style={s.skipped}>{notCovered}</div>}

      {undo && (
        <div style={s.toast} role="status">
          <span style={s.toastText}>{undo.label}</span>
          <button style={s.toastBtn} onClick={undoLast} aria-label={`Undo: ${undo.label}`}>
            <Icon name="rotate-ccw" size={14} style={{ display: 'inline-block', verticalAlign: '-2px', marginRight: rem(4) }} />
            Undo
          </button>
        </div>
      )}
    </div>
  );
}

const s = {
  wrap: { padding: rem(20), overflowY: 'auto', height: '100%' },
  empty: { padding: rem(20), color: 'var(--text-3)', maxWidth: 640 },
  header: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: rem(8), flexWrap: 'wrap', marginBottom: rem(18) },
  headerLeft: { display: 'flex', alignItems: 'center', gap: rem(10) },
  title: { fontSize: rem(21), fontWeight: 700, color: 'var(--text-1)', fontFamily: 'var(--font-heading)', whiteSpace: 'nowrap' },
  countBadge: {
    fontSize: rem(13), fontWeight: 700, padding: rem('3px 9px'), borderRadius: 20,
    background: 'var(--bg)', border: '0.5px solid var(--border)', color: 'var(--text-2)',
  },
  addRow: { display: 'flex', gap: rem(8), flexWrap: 'wrap', maxWidth: 640 },
  addNameInput: {
    flex: '1 1 180px', padding: rem('9px 12px'), borderRadius: 8, border: '1px solid var(--border-md)',
    fontSize: rem(15), background: 'var(--bg)', color: 'var(--text-1)', minWidth: 0,
  },
  addSmallInput: {
    width: 100, padding: rem('9px 12px'), borderRadius: 8, border: '1px solid var(--border-md)',
    fontSize: rem(15), background: 'var(--bg)', color: 'var(--text-1)', minWidth: 0,
  },
  addBtn: {
    padding: rem('9px 16px'), borderRadius: 8, border: 'none',
    background: 'var(--blue-fill)', color: 'var(--on-blue)', fontSize: rem(15), fontWeight: 600,
    cursor: 'pointer', flexShrink: 0,
  },
  hint: { fontSize: rem(13), color: 'var(--text-3)', margin: rem('7px 0 0'), maxWidth: 640 },
  editRow: {
    display: 'flex', gap: rem(8), flexWrap: 'wrap', alignItems: 'center',
    padding: rem('8px 6px'), borderBottom: '0.5px solid var(--border)',
  },
  error: { marginTop: rem(12), fontSize: rem(14), color: 'var(--red-text, #b91c1c)', maxWidth: 640 },
  notice: { marginTop: rem(12), fontSize: rem(14), color: 'var(--text-2)', maxWidth: 640 },
  section: {
    fontSize: rem(14), fontWeight: 700, color: 'var(--text-3)', textTransform: 'uppercase',
    letterSpacing: '0.05em', margin: rem('22px 0 10px'), fontFamily: 'var(--font-heading)', fontStyle: 'italic',
  },
  sectionHeader: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: rem(8), flexWrap: 'wrap', maxWidth: 640 },
  addAllBtn: {
    padding: rem('7px 12px'), borderRadius: 8, border: '0.5px solid var(--border)',
    background: 'var(--bg)', color: 'var(--text-1)', fontSize: rem(14), fontWeight: 600,
    cursor: 'pointer', flexShrink: 0,
  },
  card: {
    background: 'var(--surface)', borderRadius: 16, padding: rem(8),
    border: '0.5px solid var(--border)', boxShadow: 'var(--shadow-sm)', maxWidth: 640,
  },
  row: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: rem(10),
    padding: rem('8px 6px'), borderBottom: '0.5px solid var(--border)', minHeight: rem(36),
    flexWrap: 'wrap', rowGap: rem(4),
  },
  itemMain: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: rem(1) },
  packMeta: { fontSize: rem(12), color: 'var(--text-3)' },
  // Wraps rather than truncates: a counted row leaves a narrow column beside
  // the stepper on a phone, and "Chopped to…" hides which tomatoes they are.
  nameBtn: {
    flex: 1, minWidth: 0, textAlign: 'left', background: 'transparent', border: 'none',
    padding: 0, fontSize: rem(15), color: 'var(--text-1)', cursor: 'pointer',
    fontFamily: 'inherit', overflowWrap: 'break-word',
  },
  stepper: { display: 'flex', alignItems: 'center', gap: rem(6), flexShrink: 0 },
  stepBtn: {
    width: rem(26), height: rem(26), display: 'flex', alignItems: 'center', justifyContent: 'center',
    borderRadius: 7, border: '0.5px solid var(--border)', background: 'var(--bg)',
    color: 'var(--text-1)', cursor: 'pointer', padding: 0, flexShrink: 0,
  },
  countText: { fontSize: rem(15), fontWeight: 600, color: 'var(--text-1)', minWidth: rem(24), textAlign: 'center' },
  haveText: { fontSize: rem(13), color: 'var(--text-3)', fontStyle: 'italic', flexShrink: 0 },
  // A long ingredient name keeps the row: the chip and button wrap under it
  // instead of squeezing the name into three letters per line.
  needMain: { flex: '1 1 200px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: rem(2) },
  rowEnd: { display: 'flex', alignItems: 'center', gap: rem(12), flexShrink: 0, marginLeft: 'auto' },
  needName: { fontSize: rem(15), color: 'var(--text-1)', overflowWrap: 'break-word' },
  needMeta: { fontSize: rem(13), color: 'var(--text-3)' },
  onList: { fontSize: rem(13), color: 'var(--text-3)', flexShrink: 0 },
  buyTag: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: rem(2), flexShrink: 0 },
  buyCap: { fontSize: rem(10), color: 'var(--text-3)' },
  buyChip: {
    display: 'inline-flex', alignItems: 'baseline', gap: rem(4),
    padding: rem('3px 8px'), borderRadius: 6, background: 'var(--surface2)',
    border: '0.5px solid var(--border)',
  },
  buyCount: { fontSize: rem(14), fontWeight: 700, color: 'var(--text-1)' },
  buySize: { fontSize: rem(13), color: 'var(--text-2)' },
  addOneBtn: {
    padding: rem('5px 10px'), borderRadius: 7, border: '0.5px solid var(--border)',
    background: 'var(--bg)', color: 'var(--text-1)', fontSize: rem(13), fontWeight: 600,
    cursor: 'pointer', flexShrink: 0,
  },
  skipped: { fontSize: rem(13), color: 'var(--text-3)', marginTop: rem(10), maxWidth: 640 },
  // Fixed to the viewport, like the planner's, so Undo stays reachable
  // wherever the page was scrolled to when the row disappeared.
  toast: {
    position: 'fixed', left: '50%', bottom: rem(20), transform: 'translateX(-50%)', zIndex: 1100,
    display: 'flex', alignItems: 'center', gap: rem(12), maxWidth: 'calc(100vw - 32px)',
    padding: rem('9px 10px 9px 14px'), borderRadius: 12, background: 'var(--surface)',
    border: '0.5px solid var(--border)', boxShadow: '0 10px 30px rgba(0,0,0,0.18)',
  },
  toastText: { fontSize: rem(14), fontWeight: 600, color: 'var(--text-1)', minWidth: 0 },
  toastBtn: {
    flexShrink: 0, display: 'inline-flex', alignItems: 'center', padding: rem('7px 12px'),
    borderRadius: 8, border: 'none', background: 'var(--blue-fill)', color: 'var(--on-blue)',
    fontSize: rem(14), fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
  },
};
