// A yes, a no or a cancel can arrive after the request left the queue, and the
// refetch that would catch the board up can fail too. The row the board is
// still showing is then gone on the server, so it is dropped here by the person
// and request the answer was about — none of the other requests move.
export function withoutStaleRequest(people, asked) {
  return people.map(p => p.id !== asked.personId ? p : {
    ...p,
    pendingRedemptions: (p.pendingRedemptions || []).filter(r => r.id !== asked.requestId),
  });
}
