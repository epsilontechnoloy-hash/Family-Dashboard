// What the plan needs that the pantry doesn't already have.
//
// Ingredients reach us as free text from two different scrapers: `amount` is
// often null, `unit` is often blank, and the Mealie fallback sometimes puts a
// whole line in `name`. Two meals that ask for the same thing are added up only
// when both write a measure we can read; otherwise the first amount is carried
// as a hint and the pantry answers "do we have it?" by name.
//
// Matching ignores case, extra spaces and a plural ending. That covers
// "Onions" / "onion", "tomatoes" / "tomato" and "berries" / "berry", and
// deliberately does not know that a "yellow onion" is an onion: a miss here
// only means something gets bought that's already home.

// Mealie's fallback sometimes puts the whole line in `name` and leaves the
// amount empty — "2 tbsp olive oil" — so the needs list would ask for
// "2 tbsp olive oil" and never match the olive oil in the pantry. With no
// amount to show separately, the leading quantity and a unit we recognise are
// stripped so the row reads as the ingredient. A name that is nothing but a
// quantity is left alone rather than emptied, and so is one whose remainder
// isn't a word — "2% milk" is a product, not two of something.
const LEADING_QUANTITY = /^\s*\d+(?:[.,]\d+)?(?:\s*\/\s*\d+)?(?:\s*[-–]\s*\d+(?:[.,]\d+)?(?:\s*\/\s*\d+)?)?\s*/;
const MULTIPLIER = /^[x×]\s+/i;
const LEADING_UNIT = /^(?:tablespoons?|teaspoons?|tbsp|tsp|cups?|grams?|kg|ml|oz|lbs?|pounds?|ounces?|litres?|liters?|cans?|tins?|cloves?|pinch(?:es)?|slices?|sprigs?|stalks?|bunch(?:es)?|handfuls?|pieces?|bags?|jars?|bottles?|packets?|packs?|pkg|sticks?|dash(?:es)?|dozens?|heads?|g|l)\.?\s+/i;

// A package size and a recipe amount only compare when both read as a real
// measure in the same family: grams against ounces, litres against cups. Units
// are singular here; a trailing "s" comes off before lookup.
const MASS = {
  g: 1, gram: 1, kg: 1000, kilo: 1000,
  oz: 28.3495, ounce: 28.3495, lb: 453.592, pound: 453.592,
};
const VOLUME = {
  ml: 1, l: 1000, litre: 1000, liter: 1000,
  tsp: 4.92892, teaspoon: 4.92892,
  tbsp: 14.7868, tablespoon: 14.7868,
  cup: 236.588, pint: 473.176, quart: 946.353, gallon: 3785.41,
};

// "400 g", "1 L", "15 oz can" — the number and the first unit word. A bare
// number is a count ("2 onions"). "1 1/2" and "1-2" are left unread, and an
// unread measure leaves the old name-only answer.
function parseMeasure(text) {
  const value = String(text ?? '').trim().toLowerCase();
  const match = value.match(/^(\d+(?:[.,]\d+)?)\s*([a-z]*)/);
  if (!match) return null;
  const amount = Number(match[1].replace(',', '.'));
  if (!Number.isFinite(amount)) return null;
  if (/^[\d/-]/.test(value.slice(match[0].length).trim())) return null;
  const unit = match[2].replace(/s$/, '');
  if (!unit) return { family: 'count', total: amount, factor: 1 };
  const factor = MASS[unit] || VOLUME[unit];
  if (!factor) return null;
  return { family: MASS[unit] ? 'mass' : 'volume', total: amount * factor, factor };
}

function measureText(ingredient) {
  return `${ingredient.amount ?? ''} ${ingredient.unit || ''}`;
}

// Add a second meal's amount to the total, shown in the first meal's unit. If
// either side is not a measure we can read, the total is unknown and the
// pantry answers by name alone.
function addAmount(need, ingredient) {
  const next = parseMeasure(measureText(ingredient));
  if (!need.measure || !next || need.measure.family !== next.family) {
    need.measure = null;
    return;
  }
  need.measure.total += next.total;
  need.amount = Math.round((need.measure.total / need.measure.factor) * 10) / 10;
}

// Does what's on the shelf cover everything the plan asks for? Having the item
// is still enough whenever either side doesn't parse: a size is a hint, and a
// wrong "you have it" only means nothing extra gets bought.
function coversNeed(item, need) {
  const pack = parseMeasure(item.size);
  // "have it" is stock without a count, so there is nothing to multiply.
  if (!pack || !need.measure || pack.family !== need.measure.family || typeof item.quantity !== 'number') return true;
  return item.quantity * pack.total >= need.measure.total - 1e-9;
}

// Keep in step with pantryKey() in backend/server.js, which dedupes writes
// with the same rule.
export function normalizeName(name) {
  let key = String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (key.length > 3 && key.endsWith('oes')) key = key.slice(0, -2);                 // tomatoes → tomato
  else if (key.length > 4 && key.endsWith('ies')) key = `${key.slice(0, -3)}y`;     // berries → berry
  else if (key.length > 4 && /(?:ch|sh|x|z)es$/.test(key)) key = key.slice(0, -2);  // boxes, dishes
  else if (key.length > 3 && key.endsWith('s') && !/(?:ss|us)$/.test(key)) key = key.slice(0, -1);
  return key;
}

export function ingredientName(ingredient) {
  const name = String(ingredient?.name ?? '').trim();
  const amount = ingredient?.amount;
  // A real amount is shown beside the name, so the name is left as written.
  if (amount !== null && amount !== undefined && String(amount).trim() !== '') return name;
  // One line can carry more than one count: "1 1/2 cups flour", "2 x 400 g".
  let rest = name;
  for (let pass = 0; pass < 3; pass += 1) {
    const next = rest.replace(LEADING_QUANTITY, '').replace(MULTIPLIER, '');
    if (next === rest) break;
    rest = next;
  }
  if (rest === name || !/^[a-z]/i.test(rest)) return name;
  return rest.replace(LEADING_UNIT, '').trim() || name;
}

// days      — the plan as the API returns it: { 'YYYY-MM-DD': { meals, mealData } }
// library   — meal-library records, each with `ingredients: [{ name, amount, unit }]`
// pantry    — pantry records, each with a `name`
// shopping  — shopping-list items; anything already on the list is flagged so
//             "Add all" can skip it instead of adding a second copy
// fromDate  — first night to include, 'YYYY-MM-DD' (past nights are already cooked)
// toDate    — last night to include
//
// Returns the ingredients still to buy, each naming the nights that want it,
// plus the meals that couldn't be covered at all so the page can say so
// instead of quietly promising a complete list. `planned` and `checked` count
// the meals on the plan and the ones that had a recipe to compare, so an empty
// list can say why it's empty rather than "nothing to buy".
export function needsFromPlan({ days, library = [], pantry = [], shopping = [], fromDate, toDate }) {
  const recipes = new Map(
    (library || []).map(meal => [String(meal.name || '').trim().toLowerCase(), meal])
  );
  // A row at zero ("none left") still shows on the pantry page, but it must not
  // hide the ingredient from the things to buy. Rows with a readable size are
  // asked how much they hold; everything else still answers by name alone.
  const stock = new Map();
  for (const item of pantry || []) {
    if (typeof item.quantity === 'number' && item.quantity <= 0) continue;
    const key = normalizeName(item.name);
    if (key) stock.set(key, item);
  }
  // Matched whether or not the item is checked: a checked row still sits on
  // the list until it's cleared, and adding a second copy would double it.
  const listed = new Set(
    (shopping || []).map(item => normalizeName(item.name)).filter(Boolean)
  );
  const wanted = new Map();
  const skipped = [];
  let planned = 0;
  let checked = 0;

  const dates = Object.keys(days || {})
    .filter(date => (!fromDate || date >= fromDate) && (!toDate || date <= toDate))
    .sort();

  for (const date of dates) {
    const day = days[date] || {};
    for (const mealName of day.meals || []) {
      planned += 1;
      // Leftovers or takeaway: nothing was cooked from a recipe, so nothing
      // is asked for — and it isn't "uncovered" either, it was a choice.
      if (day.mealData && day.mealData[mealName] && day.mealData[mealName].noPantry) continue;

      const recipe = recipes.get(String(mealName || '').trim().toLowerCase());
      if (!recipe) {
        skipped.push({ date, mealName, reason: 'no-recipe' });
        continue;
      }
      const ingredients = recipe.ingredients || [];
      if (ingredients.length === 0) {
        skipped.push({ date, mealName, reason: 'no-ingredients' });
        continue;
      }
      checked += 1;

      for (const ingredient of ingredients) {
        const name = ingredientName(ingredient);
        const key = normalizeName(name);
        if (!key) continue;

        const existing = wanted.get(key);
        if (existing) {
          existing.meals.push({ date, mealName });
          addAmount(existing, ingredient);
        } else {
          wanted.set(key, {
            name,
            amount: ingredient.amount ?? null,
            unit: ingredient.unit || '',
            measure: parseMeasure(measureText(ingredient)),
            onList: listed.has(key),
            meals: [{ date, mealName }],
          });
        }
      }
    }
  }

  // Sizes only decide once every meal has been counted: 300 g + 200 g is one
  // 500 g question, not two smaller ones.
  const needs = [...wanted.values()]
    .filter(need => {
      const pantryItem = stock.get(normalizeName(need.name));
      return !(pantryItem && coversNeed(pantryItem, need));
    })
    .map(({ name, amount, unit, measure, onList, meals }) => {
      const need = { name, amount, unit, onList, meals };
      // The shop's pack is what is still short: say how many of them to buy.
      const item = stock.get(normalizeName(name));
      const pack = parseMeasure(item?.size);
      if (measure && pack && pack.family === measure.family) {
        const short = measure.total - item.quantity * pack.total;
        need.packs = Math.ceil((short - 1e-9) / pack.total);
        need.packSize = String(item.size).trim();
      }
      return need;
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  return { needs, skipped, planned, checked };
}
