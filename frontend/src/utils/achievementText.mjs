// Text for one achievement tile: an earned item says how many times it was
// earned; a locked one shows how far along it is.
export function achievementStatus({ earned, earnedTimes = 0, progress, target }) {
  if (earned) return `Earned ×${Math.max(1, earnedTimes)}`;
  return `${progress} of ${target} days`;
}

// An earned repeatable item also says how close the current run is to the next
// earning; other items have no next line.
export function achievementNext({ nextProgress, target }) {
  if (typeof nextProgress !== 'number') return '';
  return `${nextProgress} of ${target} days to the next`;
}
