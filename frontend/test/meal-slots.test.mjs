import test from 'node:test';
import assert from 'node:assert/strict';
import { mealGroups, groupsWithMeals, flattenGroups } from '../src/utils/mealSlots.mjs';

test('meals group by slot, in the day order inside each group', () => {
  const groups = mealGroups({
    meals: ['Cereal', 'Tacos', 'Toast', 'Leftovers'],
    mealSlots: { Cereal: 'breakfast', Toast: 'breakfast', Tacos: 'dinner' },
  });
  const byId = Object.fromEntries(groups.map(group => [group.id, group.meals]));

  assert.deepEqual(byId.breakfast, ['Cereal', 'Toast']);
  assert.deepEqual(byId.dinner, ['Tacos']);
  // Meals saved before slots existed, or never placed, sit under "Any time".
  assert.deepEqual(byId.anytime, ['Leftovers']);
  assert.deepEqual(groupsWithMeals({ meals: [], mealSlots: {} }), []);
});

test('flattening puts the meals back in slot order with their slots', () => {
  const groups = mealGroups({
    meals: ['Leftovers', 'Tacos', 'Cereal'],
    mealSlots: { Cereal: 'breakfast', Tacos: 'dinner' },
  });
  const { meals, mealSlots } = flattenGroups(groups);

  assert.deepEqual(meals, ['Cereal', 'Tacos', 'Leftovers']);
  assert.deepEqual(mealSlots, { Cereal: 'breakfast', Tacos: 'dinner' }, 'unplaced meals carry no slot');
});

test('an unknown slot is treated as unplaced rather than dropped', () => {
  const groups = mealGroups({ meals: ['Soup'], mealSlots: { Soup: 'brunch' } });
  assert.deepEqual(groups.find(group => group.id === 'anytime').meals, ['Soup']);
  assert.deepEqual(flattenGroups(groups), { meals: ['Soup'], mealSlots: {} });
});
