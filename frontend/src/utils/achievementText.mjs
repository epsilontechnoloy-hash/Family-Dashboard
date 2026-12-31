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

const workoutBadgeName = badge => (badge.id.startsWith('workout-streak-')
  ? `${badge.target}-day streak`
  : `${badge.target} workout days`);

// A badge chip for the Workouts tab, matching the chore badge chips.
export function workoutBadgeChip(badge) {
  return `${badge.emoji} ${workoutBadgeName(badge)} ×${Math.max(1, badge.earnedTimes || 1)}`;
}

// The first locked workout badge, with the progress made toward it.
export function workoutNextLabel(badge) {
  return `Next: ${badge.emoji} ${workoutBadgeName(badge)} · ${badge.progress} of ${badge.target} days`;
}

// The badge line on the workout celebration card.
export function workoutBadgeCardLine(badge) {
  return badge.kind === 'streak'
    ? `🔥 ${badge.target}-day streak ×${badge.times} badge!`
    : `💪 ${badge.target} workout days badge!`;
}
