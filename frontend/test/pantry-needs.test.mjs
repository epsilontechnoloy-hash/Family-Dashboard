import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeName, needsFromPlan } from '../src/utils/pantryNeeds.mjs';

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

test('ingredients dedupe across meals, keeping one amount and naming both nights', () => {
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
  assert.equal(onions.amount, 2, 'the first amount is a hint, never a sum');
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
