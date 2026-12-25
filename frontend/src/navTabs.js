// The sidebar's tab registry. Kept out of Sidebar.jsx so screens that only need
// the tab list (App's routing, Manage's visibility toggles) don't import the
// rail component itself.
export const TABS = [
  { id: 'home',       icon: 'home',            label: 'Home' },
  { id: 'calendar',   icon: 'calendar',        label: 'Calendar' },
  { id: 'chores',     icon: 'check-square',    label: 'Chores' },
  { id: 'tasks',      icon: 'clipboard-list',  label: 'Tasks' },
  { id: 'meals',      icon: 'chef-hat',        label: 'Meals' },
  { id: 'pantry',     icon: 'package',         label: 'Pantry' },
  { id: 'shopping',   icon: 'shopping-cart',   label: 'Shopping' },
  { id: 'homeschool', icon: 'graduation-cap',  label: 'Homeschool' },
  { id: 'beach',      icon: 'waves',           label: 'Beach' },
  { id: 'workouts',   icon: 'dumbbell',        label: 'Workouts' },
  { id: 'achievements', icon: 'trophy',        label: 'Achievements' },
  { id: 'timer',      icon: 'timer',           label: 'Timer' },
  { id: 'edit',       icon: 'settings',        label: 'Manage' },
];

// Nav items the household can hide via Manage → General. Everything else
// (home, etc.) always shows so the dashboard can't be navigated into a corner.
export const TOGGLEABLE_TAB_IDS = ['chores', 'tasks', 'meals', 'pantry', 'shopping', 'homeschool', 'beach', 'workouts', 'achievements', 'timer'];
