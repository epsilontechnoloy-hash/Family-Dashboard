// Text for one achievement tile: an earned item says how many times it was
// earned; a locked one shows how far along it is.
export function achievementStatus({ earned, earnedTimes = 0, progress, target }) {
  if (earned) return `Earned ×${Math.max(1, earnedTimes)}`;
  return `${progress} of ${target} days`;
}
