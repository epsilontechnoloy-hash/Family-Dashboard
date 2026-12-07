// What the plan needs that the pantry doesn't already have.
//
// Ingredients reach us as free text from two different scrapers: `amount` is
// often null, `unit` is often blank, and the Mealie fallback sometimes puts a
// whole line in `name`. So nothing here adds amounts up — the pantry answers
// "do we have it?", and one recipe's amount is carried along only as a hint.
//
// Matching ignores case, extra spaces and a plural ending. That covers
// "Onions" / "onion", "tomatoes" / "tomato" and "berries" / "berry", and
// deliberately does not know that a "yellow onion" is an onion: a miss here
// only means something gets bought that's already home.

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
// the nights that were looked at and the nights that had a recipe to compare,
// so an empty list can say why it's empty rather than "nothing to buy".
export function needsFromPlan({ days, library = [], pantry = [], shopping = [], fromDate, toDate }) {
  const recipes = new Map(
    (library || []).map(meal => [String(meal.name || '').trim().toLowerCase(), meal])
  );
  // A row at zero ("none left") still shows on the pantry page, but it must not
  // hide the ingredient from the things to buy.
  const have = new Set(
    (pantry || [])
      .filter(item => !(typeof item.quantity === 'number' && item.quantity <= 0))
      .map(item => normalizeName(item.name))
  );
  // Matched whether or not the item is checked: a checked row still sits on
  // the list until it's cleared, and adding a second copy would double it.
  const listed = new Set(
    (shopping || []).map(item => normalizeName(item.name)).filter(Boolean)
  );
  const needs = new Map();
  const skipped = [];
  let planned = 0;
  let checked = 0;

  const dates = Object.keys(days || {})
    .filter(date => (!fromDate || date >= fromDate) && (!toDate || date <= toDate))
    .sort();

  for (const date of dates) {
    const day = days[date] || {};
    for (const mealName of day.meals || []) {
      // Leftovers or takeaway: nothing was cooked from a recipe, so nothing
      // is asked for — and it isn't "uncovered" either, it was a choice.
      if (day.mealData && day.mealData[mealName] && day.mealData[mealName].noPantry) continue;
      planned += 1;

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
        const name = String(ingredient.name || '').trim();
        const key = normalizeName(name);
        if (!key || have.has(key)) continue;

        const existing = needs.get(key);
        if (existing) {
          existing.meals.push({ date, mealName });
        } else {
          needs.set(key, {
            name,
            amount: ingredient.amount ?? null,
            unit: ingredient.unit || '',
            onList: listed.has(key),
            meals: [{ date, mealName }],
          });
        }
      }
    }
  }

  return {
    needs: [...needs.values()].sort((a, b) => a.name.localeCompare(b.name)),
    skipped,
    planned,
    checked,
  };
}
