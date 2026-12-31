// A tick that stays on the wall after a failed save is worse than no tick: the
// chore is not done, and the next reload shows it undone with nobody knowing
// which state was true. Run a save through here so a failure puts the widget
// back before the error is shown.
export async function attemptSave(save, rollback) {
  try {
    return { ok: true, value: await save() };
  } catch (err) {
    if (rollback) rollback();
    const message = err && err.message ? String(err.message).trim() : '';
    return { ok: false, error: message || 'That change was not saved. Try again.' };
  }
}
