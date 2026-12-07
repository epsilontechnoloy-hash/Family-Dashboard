import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeName, needsFromPlan, ingredientName } from '../src/utils/pantryNeeds.mjs';

const tacos = {
  name: 'Tacos',
  ingredients: [
    { name: 'Onions', amount: 2, unit: '' },
    { name: 'Beef', amount: 1, unit: 'lb' },
  ],
};

const chili = {
  name: 'Chili',
  ingredients: [
    { name: 'onions', amount: 3, unit: '' },
    { name: 'Beans', amount: null, unit: '' },
  ],
};

test('ingredients dedupe across meals, add their amounts up and name both nights', () => {
  const { needs, skipped } = needsFromPlan({
    days: {
      '2026-12-07': { meals: ['Tacos'] },
      '2026-12-09': { meals: ['Chili'] },
    },
    library: [tacos, chili],
    pantry: [],
    fromDate: '2026-12-07',
    toDate: '2026-12-13',
  });

  assert.deepEqual(needs.map(need => need.name), ['Beans', 'Beef', 'Onions']);

  const onions = needs.find(need => normalizeName(need.name) === 'onion');
  assert.equal(onions.amount, 5, '2 + 3 onions across the two meals');
  assert.deepEqual(onions.meals, [
    { date: '2026-12-07', mealName: 'Tacos' },
    { date: '2026-12-09', mealName: 'Chili' },
  ]);

  const beans = needs.find(need => need.name === 'Beans');
  assert.equal(beans.amount, null, 'a missing amount stays missing');
  assert.equal(beans.unit, '');
  assert.deepEqual(skipped, []);
});

test('what the pantry already has is not asked for, ignoring case and plurals', () => {
  const { needs } = needsFromPlan({
    days: { '2026-12-07': { meals: ['Tacos', 'Chili'] } },
    library: [tacos, chili],
    pantry: [{ name: 'onion' }, { name: 'BEANS' }, { name: ' Beef ' }],
    fromDate: '2026-12-07',
    toDate: '2026-12-07',
  });

  assert.deepEqual(needs, []);
});

test('an ingredient already on the shopping list is flagged, not added twice', () => {
  const { needs } = needsFromPlan({
    days: {
      '2026-12-07': { meals: ['Tacos'] },
      '2026-12-09': { meals: ['Chili'] },
    },
    library: [tacos, chili],
    pantry: [],
    // One unchecked (still to buy) and one already ticked off, which also
    // stays on the list until it's cleared.
    shopping: [{ name: 'onions' }, { name: 'BEAN', checked: true }],
    fromDate: '2026-12-07',
    toDate: '2026-12-13',
  });

  const byName = Object.fromEntries(needs.map(need => [need.name, need.onList]));
  assert.deepEqual(byName, { Beans: true, Beef: false, Onions: true });
});

test('a counted row with none left is asked for again', () => {
  const { needs } = needsFromPlan({
    days: { '2026-12-07': { meals: ['Tacos'] } },
    library: [tacos],
    pantry: [{ name: 'Onions', quantity: 0 }, { name: 'Beef', quantity: 1, unit: 'lb' }],
    fromDate: '2026-12-07',
    toDate: '2026-12-07',
  });

  assert.deepEqual(needs.map(need => need.name), ['Onions']);
});

test('a pack size is weighed against the amount the recipe asks for', () => {
  const pasta = { name: 'Pasta', ingredients: [{ name: 'Spaghetti', amount: '300', unit: 'g' }] };
  const needsFor = pantry => needsFromPlan({
    days: { '2026-12-07': { meals: ['Pasta'] } },
    library: [pasta],
    pantry,
    fromDate: '2026-12-07',
    toDate: '2026-12-07',
  }).needs;

  // Two 200 g boxes hold enough; one does not.
  assert.deepEqual(needsFor([{ name: 'Spaghetti', quantity: 2, unit: 'boxes', size: '200 g' }]), []);
  assert.deepEqual(
    needsFor([{ name: 'Spaghetti', quantity: 1, unit: 'box', size: '200 g' }]).map(need => need.name),
    ['Spaghetti']
  );
  // A size in another unit of the same family converts.
  assert.deepEqual(needsFor([{ name: 'Spaghetti', quantity: 1, unit: 'box', size: '0.5 kg' }]), []);
  // An unreadable size keeps the old name-only answer.
  assert.deepEqual(needsFor([{ name: 'Spaghetti', quantity: 1, unit: 'box', size: '1 box' }]), []);
});

test('amounts for the same ingredient add up before the pantry is compared', () => {
  const pasta = { name: 'Pasta', ingredients: [{ name: 'Spaghetti', amount: '300', unit: 'g' }] };
  const bolognese = { name: 'Bolognese', ingredients: [{ name: 'Spaghetti', amount: '200', unit: 'g' }] };
  const plan = (library, pantry) => needsFromPlan({
    days: {
      '2026-12-07': { meals: ['Pasta'] },
      '2026-12-09': { meals: ['Bolognese'] },
    },
    library,
    pantry,
    fromDate: '2026-12-07',
    toDate: '2026-12-13',
  });

  // One 400 g box covers either meal alone but not their 500 g total.
  const short = plan([pasta, bolognese], [{ name: 'Spaghetti', quantity: 1, unit: 'box', size: '400 g' }]).needs;
  assert.equal(short.length, 1);
  assert.equal(short[0].amount, 500);
  assert.deepEqual(short[0].meals.map(meal => meal.mealName), ['Pasta', 'Bolognese']);
  // One more 400 g pack covers the 100 g the pantry is short.
  assert.deepEqual([short[0].packs, short[0].packSize], [1, '400 g']);
  assert.deepEqual(plan([pasta, bolognese], [{ name: 'Spaghetti', quantity: 2, unit: 'box', size: '400 g' }]).needs, []);

  // A pack size in another unit still counts: 200 g stocked of 600 g.
  const kilos = plan([pasta, bolognese], [{ name: 'Spaghetti', quantity: 1, unit: 'box', size: '0.2 kg' }]).needs;
  assert.deepEqual([kilos[0].packs, kilos[0].packSize], [2, '0.2 kg']);
  assert.equal(plan([pasta, bolognese], []).needs[0].packs, undefined);

  // Grams and kilograms in the same family add up in the first meal's unit.
  const mixed = plan([
    pasta,
    { name: 'Bolognese', ingredients: [{ name: 'Spaghetti', amount: '0.2', unit: 'kg' }] },
  ], []).needs;
  assert.equal(mixed[0].amount, 500);
});

// "Have it" is stock without a count: a size on it must not be spent as if it
// were one package.
test('a "have it" row with a size still covers the ingredient', () => {
  const pasta = { name: 'Pasta', ingredients: [{ name: 'Spaghetti', amount: '300', unit: 'g' }] };
  const { needs } = needsFromPlan({
    days: { '2026-12-07': { meals: ['Pasta'] } },
    library: [pasta],
    pantry: [{ name: 'Spaghetti', quantity: null, size: '200 g' }],
    fromDate: '2026-12-07',
    toDate: '2026-12-07',
  });
  assert.deepEqual(needs, []);
});

test('a night marked as needing no shopping is left out without complaint', () => {
  const { needs, skipped } = needsFromPlan({
    days: {
      '2026-12-07': {
        meals: ['Leftover pizza'],
        mealData: { 'Leftover pizza': { noPantry: true } },
      },
    },
    library: [],
    pantry: [],
    fromDate: '2026-12-07',
    toDate: '2026-12-07',
  });

  assert.deepEqual(needs, []);
  assert.deepEqual(skipped, [], 'a choice is not a gap in the data');
});

test('meals that cannot be covered are reported by reason, not dropped', () => {
  const { needs, skipped, planned, checked } = needsFromPlan({
    days: { '2026-12-07': { meals: ['Pizza Night', 'Soup'] } },
    library: [{ name: 'Soup', ingredients: [] }],
    pantry: [],
    fromDate: '2026-12-07',
    toDate: '2026-12-07',
  });

  assert.deepEqual(needs, []);
  assert.deepEqual(skipped, [
    { date: '2026-12-07', mealName: 'Pizza Night', reason: 'no-recipe' },
    { date: '2026-12-07', mealName: 'Soup', reason: 'no-ingredients' },
  ]);
  // Both nights were looked at, neither had a recipe to compare, so the page
  // must not report "nothing to buy" as if the cupboard had been checked.
  assert.equal(planned, 2);
  assert.equal(checked, 0);
});

test('only nights inside the window count', () => {
  const { needs, skipped } = needsFromPlan({
    days: {
      '2026-12-05': { meals: ['Tacos'] },
      '2026-12-08': { meals: ['Chili'] },
      '2026-12-20': { meals: ['Pizza Night'] },
    },
    library: [tacos, chili],
    pantry: [],
    fromDate: '2026-12-07',
    toDate: '2026-12-13',
  });

  // The name shown is the one the recipe uses — Chili writes it lowercase.
  assert.deepEqual(needs.map(need => need.name), ['Beans', 'onions']);
  assert.deepEqual(skipped, [], 'the night outside the window is not reported either');
});

test('a Mealie line with no amount becomes the ingredient it names', () => {
  const { needs } = needsFromPlan({
    days: { '2026-12-07': { meals: ['Pasta'] } },
    library: [{
      name: 'Pasta',
      ingredients: [
        { name: '2 tbsp olive oil', amount: null, unit: '' },
        { name: '1/2 cup grated parmesan', amount: null },
        { name: '400g chopped tomatoes', amount: '', unit: '' },
        { name: '2-3 cloves garlic', amount: null, unit: '' },
        { name: '1 onion', amount: 1, unit: '' },
        { name: 'Salt', amount: null, unit: '' },
      ],
    }],
    // The cleaned name is what gets matched, so a pantry jar of olive oil
    // stops "2 tbsp olive oil" from being asked for.
    pantry: [{ name: 'Olive oil' }],
    fromDate: '2026-12-07',
    toDate: '2026-12-07',
  });

  assert.deepEqual(needs.map(need => need.name), [
    '1 onion', // an amount was supplied: the name is left as written
    'chopped tomatoes',
    'garlic',
    'grated parmesan',
    'Salt',
  ]);
});

test('a name that is only a quantity is never emptied by the strip', () => {
  assert.equal(ingredientName({ name: '2', amount: null }), '2');
  // A product name that starts with a number keeps it; "% milk" would read as a
  // different ingredient and never match the pantry.
  assert.equal(ingredientName({ name: '2% milk', amount: null }), '2% milk');
  // One line can carry a compound count, and the unit still has to come off.
  assert.equal(ingredientName({ name: '1 1/2 cups flour', amount: null }), 'flour');
  assert.equal(ingredientName({ name: '2 liters milk', amount: null }), 'milk');
  assert.equal(ingredientName({ name: 'Olive oil' }), 'Olive oil');
  assert.equal(ingredientName({ name: '3 bean salad', amount: null }), 'bean salad');
  assert.equal(ingredientName({ name: '2 tbsp olive oil', amount: 2 }), '2 tbsp olive oil');
  assert.equal(ingredientName({ name: null, amount: null }), '');
});

test('names match on case, spacing and a plural ending', () => {
  assert.equal(normalizeName('Onions'), 'onion');
  assert.equal(normalizeName('  Green   beans '), 'green bean');
  assert.equal(normalizeName('Peas'), 'pea');
  assert.equal(normalizeName('Tomatoes'), 'tomato');
  assert.equal(normalizeName('boxes'), 'box');
  assert.equal(normalizeName('Dishes'), 'dish');
  assert.equal(normalizeName('berries'), 'berry');
  assert.equal(normalizeName('Cheeses'), 'cheese');
  assert.equal(normalizeName('hummus'), 'hummus', 'not every word ending in s is a plural');
  assert.equal(normalizeName('glass'), 'glass');
  assert.equal(normalizeName('As'), 'as', 'too short to strip a letter from');
  assert.equal(normalizeName(''), '');
  assert.equal(normalizeName(null), '');
});
