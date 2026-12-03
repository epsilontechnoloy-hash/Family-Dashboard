// A failed save arrives with a status and, usually, a message of its own. When
// the server has nothing to say the board still must: a card reading "POST
// /api/chores/redeem/deny failed: 500" says what the code did, not what the
// parent can do, so the request and status stay in the console and the copy
// here says what happened and what to do next.
export function failureMessage(status) {
  if (status === 401 || status === 403) return 'That needs the grown-up PIN.';
  if (status === 404) return 'That is no longer there.';
  if (status === 409) return 'That changed somewhere else. Try again.';
  if (status >= 500) return 'The family server had a problem. Try again in a moment.';
  return 'That did not go through. Try again.';
}
