// A tick that stays on the wall after a failed save is worse than no tick: the
// chore is not done, and the next reload shows it undone with nobody knowing
// which state was true. Checkbox saves go through here so a failure puts the
// widget back before the error is shown.
export function saveFailureText(err) {
  const message = err && typeof err.message === 'string' ? err.message.trim() : '';
  return message || 'That change was not saved. Try again.';
}

export async function attemptSave(save, rollback) {
  try {
    return { ok: true, value: await save() };
  } catch (err) {
    // A rollback that throws must not hide the reason the save failed.
    try { if (rollback) rollback(); } catch { /* keep the save error */ }
    return { ok: false, error: saveFailureText(err) };
  }
}
