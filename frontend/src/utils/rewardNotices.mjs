// The answers a grown-up leaves on a kid's board, newest first, each with the
// person it is for. Home's Chores panel and the full board show the same list,
// so the order lives here rather than in either view.
export function rewardNoticeItems(people = []) {
  return (people || [])
    .flatMap(person => (person.rewardNotices || []).map(notice => ({ person, notice })))
    .sort((a, b) => String(b.notice.at).localeCompare(String(a.notice.at)));
}

// What a notice says happened: a yes records the treat, while a no or an
// expiration puts the stars it was holding back in the jar. The popper that
// decorates a yes stays out of this text, so it can be hidden from screen
// readers instead of being read out on every approved answer.
export function rewardNoticeText(notice = {}) {
  if (notice.status === 'approved') return 'Approved — enjoy it!';
  if (notice.status === 'denied') return `Not approved — ${notice.stars} ⭐ back in the jar.`;
  if (notice.status === 'expired') return `No answer — ${notice.stars} ⭐ back in the jar.`;
  return '';
}
