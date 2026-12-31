// The all-done celebration fires once a day, so it can afford to change from
// one firing to the next: each burst gets its own shape, mixes emoji with
// paper shards and sparks, and carries its own reach and timing. The cheer is
// seeded from the child and the household day rather than reshuffled on every
// render, so a reload (or the second display) says the same thing.
// All of it lives here, out of the component, so it can be tested without a
// browser: every function takes its randomness as an argument.

export const CELEBRATION_EMOJI = ['🎉', '✨', '⭐', '🎊', '🌟', '💫', '🥳'];

// Paper shards and sparks fly with the emoji, cycling through these so one
// burst shows most of them.
export const CELEBRATION_COLORS = ['#f97316', '#f43f5e', '#a855f7', '#3b82f6', '#22c55e', '#facc15', '#06b6d4'];

export const CELEBRATION_BURSTS = ['ring', 'fountain', 'pinwheel'];

export const CELEBRATION_CHEERS = [
  'The whole house is spotless.',
  'Not a single chore left.',
  "That's the whole list done.",
  'Chore champion of the day.',
  'The mess never stood a chance.',
  'Everything done and dusted.',
  'The house says thank you.',
  'Mission complete — go play.',
  'Squeaky clean, top to bottom.',
  'You beat the list.',
  'Gold star effort, start to finish.',
  'The list blinked first.',
  'Chores: handled.',
  'You swept the board.',
  'That was quick work — nicely done.',
  'The whole day is yours now.',
];

// How far the fountain throws its particles up, how far the ring and the
// pinwheel carry theirs, and how long a particle waits before it flies.
const FOUNTAIN_UP_MIN = 60;
const FOUNTAIN_UP_RANGE = 70;
const FOUNTAIN_DELAY_RANGE = 45;
const REACH_MIN = 130;
const REACH_RANGE = 120;
const BURST_DELAY_RANGE = 30;

// One shape per celebration. A random() that lands exactly on 1 still picks
// the last shape rather than running past the end of the list.
export function pickCelebrationBurst(random = Math.random) {
  const index = Math.floor(random() * CELEBRATION_BURSTS.length);
  return CELEBRATION_BURSTS[Math.min(index, CELEBRATION_BURSTS.length - 1)];
}

// A wider, slower burst than the per-chore star pop or the reward confetti:
// this one only fires once a day, so it can afford to be the biggest thing on
// the board.
export function makeCelebrationConfetti(count = 28, random = Math.random) {
  const burst = pickCelebrationBurst(random);
  const fountain = burst === 'fountain';
  const particles = Array.from({ length: count }).map((_, i) => {
    const kind = i % 5 === 0 ? 'spark' : i % 3 === 0 ? 'paper' : 'emoji';
    const angle = (i / count) * Math.PI * 2 + (random() - 0.5) * 0.6;
    const dist = REACH_MIN + random() * REACH_RANGE;
    const up = FOUNTAIN_UP_MIN + random() * FOUNTAIN_UP_RANGE;
    return {
      key: i,
      kind,
      emoji: CELEBRATION_EMOJI[i % CELEBRATION_EMOJI.length],
      color: CELEBRATION_COLORS[i % CELEBRATION_COLORS.length],
      // A fountain scatters its particles across the card instead of spacing
      // them evenly around a circle — evenly spaced ones line up into a bar.
      tx: fountain ? (random() - 0.5) * 280 : Math.cos(angle) * dist,
      // A fountain throws its particles up and lets them fall past where they
      // started; the other shapes fly out in a ring or a spiral.
      ty: fountain ? -up : Math.sin(angle) * dist,
      fall: (fountain ? up : -Math.sin(angle) * dist) + 80 + random() * 110,
      rev: 200 + Math.round(random() * 240),
      rot: Math.round((random() - 0.5) * 720),
      size: 14 + Math.round(random() * 14),
      delay: Math.round(random() * (fountain ? FOUNTAIN_DELAY_RANGE : BURST_DELAY_RANGE)) / 100,
      dur: 1.3 + random() * 0.7,
    };
  });
  return { burst, particles };
}

// Workout badges get their own lines: a chore cheer on a workout card would
// talk about a clean house.
export const WORKOUT_CHEERS = [
  'Strong work — keep it going.',
  'Another workout in the books.',
  'You showed up and did it.',
  'That is how streaks are built.',
  'One more day stronger.',
  'Great effort today.',
  'You put in the work.',
  'Small steps, big wins.',
  'Your body says thank you.',
  'Keep moving — nicely done.',
];

function pickCheer(lines, seed, dayKey) {
  const text = `${seed}-${dayKey}`;
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, 31) + text.charCodeAt(i)) >>> 0;
  return lines[hash % lines.length];
}

// Each child gets their own line, and it moves on with the household day: two
// kids finishing on the same day don't read the same cheer.
export function celebrationCheer(seed, dayKey = '') {
  return pickCheer(CELEBRATION_CHEERS, seed, dayKey);
}

export function workoutCheer(seed, dayKey = '') {
  return pickCheer(WORKOUT_CHEERS, seed, dayKey);
}
