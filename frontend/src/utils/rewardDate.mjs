// "Dec 2" for the redemption history — the year is noise for this year's
// treats, but a record from an earlier year needs it to make sense. Kept as a
// plain module so the server tests can check the cutoff without a DOM.
export function redeemedOn(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  const thisYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, thisYear
    ? { month: 'short', day: 'numeric' }
    : { month: 'short', day: 'numeric', year: 'numeric' });
}
