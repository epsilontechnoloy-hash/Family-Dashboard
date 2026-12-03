// The waiting badge has to sit on a page that can actually answer requests.
// Home only shows the queue while its Chores panel is there; otherwise the
// Chores board gets the count, unless the household hid that too.
export function pendingBadgeTarget({ hiddenHomePanels = [], hiddenNavItems = [], count = 0 }) {
  if (count <= 0) return null;
  if (!hiddenHomePanels.includes('chores')) return 'home';
  if (!hiddenNavItems.includes('chores')) return 'chores';
  return null;
}

// How many reward requests the household is waiting on. The app owns this
// number; Home's Chores panel and the board only hand over the queue they
// already fetched, so the count can't be reported from two places at once.
export function countWaiting(people = []) {
  return (people || []).reduce(
    (total, person) => total + (person.pendingRedemptions || []).length,
    0,
  );
}
