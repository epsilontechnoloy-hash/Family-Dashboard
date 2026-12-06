// The times of day a meal can be planned for, in the order a day is read.
// "anytime" is where meals land that were saved before slots existed, or that
// nobody has placed yet — it always sorts last.
export const MEAL_SLOTS = [
  { id: 'breakfast', label: 'Breakfast' },
  { id: 'lunch', label: 'Lunch' },
  { id: 'dinner', label: 'Dinner' },
  { id: 'snack', label: 'Snack' },
  { id: 'anytime', label: 'Any time' },
];

export const MEAL_SLOT_IDS = MEAL_SLOTS.filter(slot => slot.id !== 'anytime').map(slot => slot.id);

// A day's meals, grouped by slot and kept in the day's own order inside each
// group. Empty groups are kept so a meal can be moved into one.
export function mealGroups(day) {
  const slots = (day && day.mealSlots) || {};
  const groups = MEAL_SLOTS.map(slot => ({ ...slot, meals: [] }));
  const byId = new Map(groups.map(group => [group.id, group]));
  for (const name of (day && day.meals) || []) {
    const id = byId.has(slots[name]) ? slots[name] : 'anytime';
    byId.get(id).meals.push(name);
  }
  return groups;
}

export function groupsWithMeals(day) {
  return mealGroups(day).filter(group => group.meals.length > 0);
}

// Back to the shape the API stores: one ordered list plus the name → slot map.
export function flattenGroups(groups) {
  const meals = [];
  const mealSlots = {};
  for (const group of groups) {
    for (const name of group.meals) {
      meals.push(name);
      if (group.id !== 'anytime') mealSlots[name] = group.id;
    }
  }
  return { meals, mealSlots };
}
