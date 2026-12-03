// A yes or no can arrive after the request left the queue: its week ran out
// (the stars are back and a note says so), or another screen answered it
// first. The server refuses with a 409, and the board has to be refetched so
// the stale row and the sidebar badge catch up — the expired note that comes
// back with it is what says the request is gone. A wrong PIN (403) must keep
// the row and show its error instead.
export function answerCameTooLate(error) {
  return Boolean(error && error.status === 409);
}
