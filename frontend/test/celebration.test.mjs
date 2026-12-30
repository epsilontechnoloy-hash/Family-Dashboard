import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CELEBRATION_BURSTS,
  CELEBRATION_CHEERS,
  CELEBRATION_COLORS,
  CELEBRATION_EMOJI,
  WORKOUT_CHEERS,
  celebrationCheer,
  makeCelebrationConfetti,
  pickCelebrationBurst,
  workoutCheer,
} from '../src/utils/celebration.mjs';

// The generator takes its randomness as an argument, so a test can replay one
// burst instead of inspecting a new one on every run.
function seededRandom(seed = 12345) {
  let value = seed;
  return () => {
    value = (value * 16807) % 2147483647;
    return (value - 1) / 2147483646;
  };
}

// Forces the first random — the shape pick — onto one burst and seeds the rest.
function confettiFor(burst, count = 28) {
  const random = seededRandom(9);
  const first = CELEBRATION_BURSTS.indexOf(burst) / CELEBRATION_BURSTS.length + 0.01;
  let calls = 0;
  return makeCelebrationConfetti(count, () => {
    calls += 1;
    return calls === 1 ? first : random();
  });
}

test('each value of the random picks its own shape', () => {
  assert.equal(pickCelebrationBurst(() => 0), 'ring');
  assert.equal(pickCelebrationBurst(() => 0.34), 'fountain');
  assert.equal(pickCelebrationBurst(() => 0.67), 'pinwheel');
});

test('a random of exactly one still stays inside the list', () => {
  assert.equal(pickCelebrationBurst(() => 1), CELEBRATION_BURSTS[CELEBRATION_BURSTS.length - 1]);
});

test('every shape comes up over a run of celebrations', () => {
  const random = seededRandom(7);
  const seen = new Set();
  for (let i = 0; i < 60; i++) seen.add(makeCelebrationConfetti(4, random).burst);
  assert.deepEqual([...seen].sort(), [...CELEBRATION_BURSTS].sort());
});

test('a celebration keeps the particle count it is given', () => {
  assert.equal(makeCelebrationConfetti(undefined, seededRandom(3)).particles.length, 28);
  assert.equal(makeCelebrationConfetti(44, seededRandom(3)).particles.length, 44);
  assert.equal(makeCelebrationConfetti(0, seededRandom(3)).particles.length, 0);
});

test('every burst mixes emoji, paper shards and sparks', () => {
  for (const burst of CELEBRATION_BURSTS) {
    const { particles } = confettiFor(burst);
    const kinds = particles.map(p => p.kind);
    assert.ok(kinds.every(k => k === 'emoji' || k === 'paper' || k === 'spark'));
    assert.ok(kinds.includes('emoji'));
    assert.ok(kinds.includes('paper'));
    assert.ok(kinds.includes('spark'));
  }
});

test('particles cycle the emoji and the colours in order', () => {
  const { particles } = makeCelebrationConfetti(CELEBRATION_EMOJI.length * 2, seededRandom(5));
  particles.forEach((p, i) => {
    assert.equal(p.key, i);
    assert.equal(p.emoji, CELEBRATION_EMOJI[i % CELEBRATION_EMOJI.length]);
    assert.equal(p.color, CELEBRATION_COLORS[i % CELEBRATION_COLORS.length]);
  });
});

test('the ring flies out evenly to its own reach', () => {
  const { particles } = confettiFor('ring');
  particles.forEach(p => {
    const reach = Math.hypot(p.tx, p.ty);
    assert.ok(reach >= 130 && reach <= 250, `reach ${reach}`);
  });
});

test('the fountain is thrown up and falls back past where it started', () => {
  const { particles } = confettiFor('fountain');
  particles.forEach(p => {
    assert.ok(p.ty < 0, 'thrown upwards');
    assert.ok(p.fall > 0, 'lands back down');
    assert.ok(p.fall > -p.ty, 'falls below where it started');
    assert.ok(Math.abs(p.tx) <= 140, 'stays across the card');
  });
});

test('the fountain scatters instead of lining its particles up in a row', () => {
  const { particles } = confettiFor('fountain');
  const xs = new Set(particles.map(p => p.tx));
  assert.ok(xs.size > particles.length / 2, `${xs.size} of ${particles.length} land on their own x`);
});

test('the pinwheel turns on its way out', () => {
  const { particles } = confettiFor('pinwheel');
  particles.forEach(p => {
    assert.ok(p.rev >= 200 && p.rev <= 440, `turn ${p.rev}`);
    const reach = Math.hypot(p.tx, p.ty);
    assert.ok(reach >= 130 && reach <= 250, `reach ${reach}`);
  });
});

test('sizes and timing stay in the card-sized range', () => {
  for (const burst of CELEBRATION_BURSTS) {
    const { particles } = confettiFor(burst);
    particles.forEach(p => {
      assert.ok(p.size >= 14 && p.size <= 28, `size ${p.size}`);
      assert.ok(p.delay >= 0 && p.delay <= 0.45, `delay ${p.delay}`);
      assert.ok(p.dur >= 1.3 && p.dur <= 2, `duration ${p.dur}`);
      assert.ok(p.rot >= -360 && p.rot <= 360, `spin ${p.rot}`);
    });
  }
});

test('a cheer is always one of the lines', () => {
  for (const name of ['Kid 1', 'Kid 2', 'the house']) {
    assert.ok(CELEBRATION_CHEERS.includes(celebrationCheer(name, '2026-12-05')));
  }
});

test('the same child on the same day reads the same cheer', () => {
  assert.equal(celebrationCheer('Kid 1', '2026-12-05'), celebrationCheer('Kid 1', '2026-12-05'));
});

test('two kids finishing the same day do not read the same cheer', () => {
  const lines = new Set(['Kid 1', 'Kid 2', 'Kid 3', 'Kid 4'].map(name => celebrationCheer(name, '2026-12-05')));
  assert.ok(lines.size > 1, `all four read "${[...lines][0]}"`);
});

test('the cheer moves on with the household day', () => {
  const days = Array.from({ length: 10 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`);
  const lines = new Set(days.map(day => celebrationCheer('Kid 1', day)));
  assert.ok(lines.size > 1, 'the same line all week');
});

test('a cheer without a day still lands on a line', () => {
  assert.ok(CELEBRATION_CHEERS.includes(celebrationCheer('Kid 1')));
});

test('a workout cheer comes from the workout lines and stays fixed per person and day', () => {
  const cheer = workoutCheer('Kid 1', '2026-12-05');
  assert.ok(WORKOUT_CHEERS.includes(cheer));
  assert.equal(cheer, workoutCheer('Kid 1', '2026-12-05'));
  assert.ok(WORKOUT_CHEERS.includes(workoutCheer('Kid 1')));
});
