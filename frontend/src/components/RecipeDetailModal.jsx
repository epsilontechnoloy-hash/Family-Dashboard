import { rem } from '../ui/scale';
import { useState, useEffect } from 'react';
import { api } from '../api';
import { ingredientName } from '../utils/pantryNeeds.mjs';
import Icon, { StarIcon } from './Icon';
import Avatar from './Avatar';

function formatNoteDate(dateStr) {
  if (!dateStr) return '';
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

// Shared by the Meals Planner (opened from a specific planned day) and the
// Library (opened from a meal's own card, with no specific day in context —
// callers pass `date` as the meal's own last-planned date, or today).
// `moveDays` / `onMove` / `onRemove` are only passed by the Planner, where the
// meal belongs to a specific day. The Library opens the same modal without a
// day in context, so those actions stay hidden there — as do `onCooked` and
// `onToggleNoPantry`, which change this dinner's pantry rather than a recipe.
export default function RecipeDetailModal({ date, mealName, onClose, onRated, startExpanded = false, hideSourceLink = false, moveDays, onMove, onRemove, noPantry, onToggleNoPantry, onCooked }) {
  const [full, setFull] = useState(undefined); // undefined = loading, null = not found
  const [stars, setStars] = useState(0);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [previousNotes, setPreviousNotes] = useState(null);
  // Collapsed by default — rating is what people open this for most of the
  // time; the recipe itself is a click away when they actually need it.
  const [recipeExpanded, setRecipeExpanded] = useState(startExpanded);
  const [people, setPeople] = useState([]);
  // Same "claim" flow as Up for Grabs: submitting doesn't post right away —
  // it reveals a row of avatars, and picking one is the action that submits.
  const [pickingPerson, setPickingPerson] = useState(false);
  const [pickingDay, setPickingDay] = useState(false);
  // The pantry actions describe this night, so the Planner hands them over and
  // keeps the switch here in step until the modal closes.
  const [needsNoShopping, setNeedsNoShopping] = useState(!!noPantry);
  const [cooking, setCooking] = useState(false);
  const [actionError, setActionError] = useState('');

  useEffect(() => {
    api.getFullMeal(mealName).then(setFull).catch(() => setFull(null));
  }, [mealName]);

  useEffect(() => {
    api.getMealNotes(mealName).then(res => setPreviousNotes(res.notes || [])).catch(() => setPreviousNotes([]));
  }, [mealName]);

  useEffect(() => {
    api.people().then(res => setPeople(res.people || [])).catch(() => setPeople([]));
  }, []);

  async function submitRating(personId) {
    setSaving(true);
    try {
      await api.rateWeeklyMeal(date, mealName, stars, note.trim(), personId);
      onRated?.(date, mealName, stars);
      onClose();
    } catch (err) {
      console.error(err);
      setSaving(false);
      setPickingPerson(false);
    }
  }

  // Cooking changes something outside this meal: one of each counted
  // ingredient comes off the pantry. The planner reports what moved, with
  // Undo, once this modal closes.
  async function markCooked() {
    if (cooking) return;
    // The same cleanup the needs list uses: a Mealie line with no amount
    // ("2 tbsp olive oil") has to become "olive oil" to match a pantry row.
    const names = ingredients.map(ingredientName).filter(Boolean);
    if (!names.length) return;
    setCooking(true);
    setActionError('');
    try {
      onCooked(await api.consumePantry(names));
    } catch (err) {
      setActionError(err.message || 'The pantry did not update.');
      setCooking(false);
    }
  }

  async function toggleNoShopping() {
    const next = !needsNoShopping;
    setNeedsNoShopping(next);
    setActionError('');
    try {
      await onToggleNoPantry(next);
    } catch (err) {
      setNeedsNoShopping(!next);
      setActionError(err.message || 'That did not save.');
    }
  }

  const ingredients = full?.ingredients || [];
  const instructions = full?.instructions || [];
  const hasRecipe = ingredients.length > 0 || instructions.length > 0;
  const peopleById = Object.fromEntries(people.map(p => [p.id, p]));

  return (
    <div style={s.overlay} onClick={onClose}>
      <div style={s.detailModal} onClick={e => e.stopPropagation()}>
        <div style={s.modalHead}>
          <div style={s.modalTitle}>{full?.name || mealName}</div>
          <button style={s.closeBtn} onClick={onClose} aria-label="Close"><Icon name="x" size={18} /></button>
        </div>

        <div style={s.detailModalBody}>
        {(onMove || onRemove || onToggleNoPantry || onCooked) && (
          <div style={s.planActions}>
            {onMove && (pickingDay ? (
              <div style={s.dayPicker}>
                {(moveDays || []).map(d => (
                  <button key={d.dateKey} style={s.dayPickerBtn} onClick={() => onMove(d.dateKey)}>{d.label}</button>
                ))}
                <button style={s.dayPickerCancel} onClick={() => setPickingDay(false)} aria-label="Cancel">
                  <Icon name="x" size={15} />
                </button>
              </div>
            ) : (
              <button style={s.planActionBtn} onClick={() => setPickingDay(true)}>
                <Icon name="calendar" size={15} /> Move to day…
              </button>
            ))}
            {onRemove && (
              <button style={{ ...s.planActionBtn, ...s.planRemoveBtn }} onClick={onRemove}>
                <Icon name="trash" size={15} /> Remove from day
              </button>
            )}
            {onCooked && ingredients.length > 0 && (
              <button style={s.planActionBtn} onClick={markCooked} disabled={cooking}>
                <Icon name="chef-hat" size={15} /> {cooking ? 'Taking off…' : 'Cooked'}
              </button>
            )}
            {onToggleNoPantry && (
              <button
                style={{ ...s.planActionBtn, ...(needsNoShopping ? s.planActionOn : {}) }}
                onClick={toggleNoShopping}
                aria-pressed={needsNoShopping}
              >
                <Icon name={needsNoShopping ? 'check' : 'shopping-cart'} size={15} /> Doesn't need shopping
              </button>
            )}
          </div>
        )}
        {actionError && <div role="alert" style={s.actionError}>{actionError}</div>}

        {full?.sourceUrl && !hideSourceLink && (
          <a href={full.sourceUrl} target="_blank" rel="noreferrer" style={s.sourceLinkRow}>
            <Icon name="link" size={15} /> {full.sourceName || 'View source'}
          </a>
        )}

        {hasRecipe && (
          <>
            <button style={s.recipeToggle} onClick={() => setRecipeExpanded(e => !e)}>
              <span>Recipe</span>
              <span style={{ ...s.recipeToggleChevron, transform: recipeExpanded ? 'rotate(90deg)' : 'rotate(0deg)' }}>
                <Icon name="chevron-right" size={16} />
              </span>
            </button>
            <div style={{ ...s.recipeBodyOuter, maxHeight: recipeExpanded ? 2000 : 0 }}>
              <div style={s.detailSection}>
                <div style={s.label}>Ingredients</div>
                <div style={s.ingredientsRow}>
                  {ingredients.length > 0 ? (
                    <ul style={s.ingredientList}>
                      {ingredients.map((ing, i) => (
                        <li key={i} style={s.ingredientItem}>
                          {[ing.amount, ing.unit, ing.name].filter(Boolean).join(' ')}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <div style={s.notAvailable}>Not available</div>
                  )}
                  {full?.image && <img src={full.image} alt="" style={s.recipeImage} />}
                </div>
              </div>

              <div style={s.detailSection}>
                <div style={s.label}>Instructions</div>
                {instructions.length > 0 ? (
                  <div style={s.instructionsList}>
                    {instructions.map(step => (
                      <div key={step.number} style={s.instructionRow}>
                        <div style={s.instructionNumber}>{step.number}</div>
                        <div style={s.instructionText}>{step.step}</div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={s.notAvailable}>Not available</div>
                )}
              </div>
            </div>
          </>
        )}

        <div style={{ ...s.ratingSection, ...(hasRecipe ? s.ratingSectionDivider : {}) }}>
          <div style={s.label}>Rate this meal</div>
          <div style={s.rateStarsRow}>
            {[1, 2, 3, 4, 5].map(n => (
              <span
                key={n}
                style={s.rateStarIcon}
                onClick={() => setStars(prev => (prev === n ? 0 : n))}
                role="button"
                aria-label={`Rate ${n} star${n > 1 ? 's' : ''}`}
              >
                <StarIcon filled={n <= stars} size={30} style={{ color: n <= stars ? '#f59e0b' : 'var(--text-faint)' }} />
              </span>
            ))}
          </div>

          <textarea
            style={s.noteTextarea}
            rows={3}
            placeholder="How did it go? Any changes for next time?"
            value={note}
            onChange={e => setNote(e.target.value)}
          />
          <div style={s.noteHelperText}>Notes help you remember what worked and what to adjust</div>

          {previousNotes && previousNotes.length > 0 && (
            <div style={s.previousNotesBlock}>
              <div style={s.previousNotesHeading}>Previous notes:</div>
              {previousNotes.slice(0, 3).map((n, i) => {
                const person = n.personId ? peopleById[n.personId] : null;
                return (
                  <div key={i} style={s.previousNoteItem}>
                    <Avatar person={person} size={18} style={s.previousNoteAvatar} />
                    <div style={s.previousNoteBody}>
                      <span style={s.previousNoteMeta}>
                        {person ? person.name : 'Someone'} · {formatNoteDate(n.date)} ·{' '}
                        {Array.from({ length: n.stars || 0 }).map((_, k) => (
                          <StarIcon key={k} filled size={11} style={{ color: '#f59e0b', display: 'inline-block', verticalAlign: '-1px' }} />
                        ))}
                      </span>
                      {' '}{n.note}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {pickingPerson ? (
            <div style={s.ratePickerRow}>
              {people.map(person => (
                <button
                  key={person.id}
                  style={s.ratePickerAvatarBtn}
                  onClick={() => submitRating(person.id)}
                  disabled={saving}
                  title={`Rate as ${person.name}`}
                >
                  <Avatar person={person} size={34} />
                </button>
              ))}
              <button style={s.ratePickerCancel} onClick={() => setPickingPerson(false)} disabled={saving} aria-label="Cancel">
                <Icon name="x" size={14} />
              </button>
            </div>
          ) : (
            <button style={s.rateSubmitBtn} onClick={() => setPickingPerson(true)} disabled={saving}>
              {saving ? 'Saving…' : 'Submit rating'}
            </button>
          )}
        </div>
        </div>
      </div>
    </div>
  );
}

const s = {
  overlay: {
    position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)',
    display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000,
  },
  // Header (title + close) is a fixed, non-scrolling sibling of the body —
  // simpler and more robust than position:sticky (no scroll-container/padding
  // edge cases, no need to paint over content scrolling underneath).
  detailModal: {
    background: 'var(--surface)', borderRadius: 16,
    width: rem(520), maxWidth: '92vw', maxHeight: '86vh',
    display: 'flex', flexDirection: 'column',
    boxShadow: '0 12px 40px rgba(0,0,0,0.25)',
  },
  detailModalBody: { overflowY: 'auto', padding: rem('14px 20px 20px') },

  modalHead: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0,
    padding: rem('20px 20px 12px'), borderBottom: '0.5px solid var(--border)',
  },
  modalTitle: { fontSize: rem(18), fontWeight: 700, color: 'var(--text-1)' },
  closeBtn: { border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--text-3)', display: 'flex', alignItems: 'center' },

  planActions: { display: 'flex', gap: rem(8), flexWrap: 'wrap', marginBottom: rem(14) },
  planActionBtn: {
    display: 'inline-flex', alignItems: 'center', gap: rem(6),
    padding: rem('8px 12px'), borderRadius: 8, background: 'var(--bg)',
    border: '0.5px solid var(--border)', color: 'var(--text-2)',
    fontSize: rem(14), fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
  },
  planRemoveBtn: { color: 'var(--red-text)' },
  // "Doesn't need shopping" switched on: the meal stays, its ingredients stop
  // being asked for.
  planActionOn: { background: 'var(--blue-fill)', borderColor: 'var(--blue-fill)', color: 'var(--on-blue)' },
  actionError: { fontSize: rem(14), color: 'var(--red-text)', marginBottom: rem(12) },
  // One chip per day, wrapping — the same picker the Library uses to add a
  // meal to a day, so "move" and "add" look like the same gesture.
  dayPicker: { display: 'flex', gap: rem(6), flexWrap: 'wrap', alignItems: 'center', width: '100%' },
  dayPickerBtn: {
    padding: rem('6px 10px'), borderRadius: 8, background: 'var(--surface)',
    border: '1px solid var(--border-md)', color: 'var(--text-1)',
    fontSize: rem(13), fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
  },
  dayPickerCancel: {
    width: 28, height: 28, borderRadius: '50%', display: 'flex', alignItems: 'center',
    justifyContent: 'center', color: 'var(--text-3)', background: 'var(--surface)',
    border: '0.5px solid var(--border)', cursor: 'pointer', flexShrink: 0,
  },

  sourceLinkRow: {
    display: 'inline-flex', alignItems: 'center', gap: rem(6), fontSize: rem(14), color: 'var(--blue)', textDecoration: 'none', marginBottom: rem(14),
  },

  // Recipe (ingredients/instructions) is collapsed by default so rating is
  // the first thing visible — same chevron-rotate pattern used elsewhere.
  recipeToggle: {
    width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
    padding: rem('10px 14px'), borderRadius: 10, fontSize: rem(14), fontWeight: 700,
    color: 'var(--text-2)', background: 'var(--bg)', border: '0.5px solid var(--border)',
    cursor: 'pointer', fontFamily: 'inherit', marginBottom: rem(14),
  },
  recipeToggleChevron: {
    color: 'var(--text-3)', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
    transition: 'transform 0.2s ease',
  },
  recipeBodyOuter: { overflow: 'hidden', transition: 'max-height 0.25s ease' },

  detailSection: { marginBottom: rem(18) },
  label: {
    display: 'block', fontSize: rem(13), fontWeight: 700, color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: rem(8),
    fontFamily: 'var(--font-heading)', fontStyle: 'italic',
  },
  ingredientsRow: { display: 'flex', gap: rem(16), alignItems: 'flex-start' },
  ingredientList: { flex: 1, minWidth: 0, margin: 0, paddingLeft: rem(20), display: 'flex', flexDirection: 'column', gap: rem(6) },
  ingredientItem: { fontSize: rem(15), color: 'var(--text-1)', lineHeight: 1.4 },
  recipeImage: { width: 120, height: 120, borderRadius: 10, objectFit: 'cover', flexShrink: 0 },

  instructionsList: { display: 'flex', flexDirection: 'column', gap: rem(14) },
  instructionRow: { display: 'flex', gap: rem(12), alignItems: 'flex-start' },
  instructionNumber: {
    width: 28, height: 28, borderRadius: '50%', background: 'var(--blue-fill)', color: 'var(--on-blue)',
    fontSize: rem(14), fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
  },
  instructionText: { fontSize: rem(15), color: 'var(--text-1)', lineHeight: 1.6, paddingTop: rem(2) },

  notAvailable: { fontSize: rem(15), color: 'var(--text-3)', fontStyle: 'italic' },

  ratingSection: { marginTop: rem(8) },
  // Only shown when there's a Recipe block above to separate from.
  ratingSectionDivider: { paddingTop: rem(16), borderTop: '0.5px solid var(--border)' },
  rateStarsRow: { display: 'flex', gap: rem(8), marginBottom: rem(14), justifyContent: 'center' },
  rateStarIcon: { cursor: 'pointer', display: 'flex', transition: 'transform 0.15s' },
  noteTextarea: {
    width: '100%', padding: rem('8px 10px'), borderRadius: 8, border: '1px solid var(--border-md)',
    fontSize: rem(15), background: 'var(--bg)', resize: 'none', fontFamily: 'inherit', boxSizing: 'border-box',
  },
  noteHelperText: { fontSize: rem(13), color: 'var(--text-3)', marginTop: rem(5) },
  previousNotesBlock: {
    marginTop: rem(14), paddingTop: rem(12), borderTop: '0.5px solid var(--border)',
  },
  previousNotesHeading: {
    fontSize: rem(13), fontWeight: 700, color: 'var(--text-3)', textTransform: 'uppercase',
    letterSpacing: '0.04em', marginBottom: rem(6), fontFamily: 'var(--font-heading)', fontStyle: 'italic',
  },
  previousNoteItem: {
    display: 'flex', alignItems: 'flex-start', gap: rem(8), marginBottom: rem(8),
    fontSize: rem(13), color: 'var(--text-3)', lineHeight: 1.5,
  },
  previousNoteAvatar: { marginTop: rem(1) },
  previousNoteBody: { flex: 1 },
  previousNoteMeta: { fontWeight: 700, color: 'var(--text-2)' },
  rateSubmitBtn: {
    width: '100%', marginTop: rem(12), padding: rem('9px'), borderRadius: 8, border: 'none',
    background: 'var(--blue-fill)', color: 'var(--on-blue)', fontSize: rem(15), fontWeight: 700, cursor: 'pointer',
  },
  // Same "claim" picker used by the Up for Grabs chores — picking a person
  // is the action itself, rather than a separate confirm step.
  ratePickerRow: {
    display: 'flex', gap: rem(6), alignItems: 'center', flexWrap: 'wrap',
    justifyContent: 'center', marginTop: rem(12),
  },
  ratePickerAvatarBtn: { background: 'none', border: 'none', padding: 0, cursor: 'pointer', flexShrink: 0 },
  ratePickerCancel: {
    width: 28, height: 28, borderRadius: '50%', display: 'flex', alignItems: 'center',
    justifyContent: 'center', color: 'var(--text-3)', background: 'var(--surface)',
    border: '0.5px solid var(--border)', cursor: 'pointer', flexShrink: 0,
  },
};
