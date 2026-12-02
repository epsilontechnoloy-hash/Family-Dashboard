// The waiting badge has to sit on a page that can actually answer requests.
// Home only shows the queue while its Chores panel is there; otherwise the
// Chores board gets the count, unless the household hid that too.
export function pendingBadgeTarget({ hiddenHomePanels = [], hiddenNavItems = [], count = 0 }) {
  if (count <= 0) return null;
  if (!hiddenHomePanels.includes('chores')) return 'home';
  if (!hiddenNavItems.includes('chores')) return 'chores';
  return null;
}
