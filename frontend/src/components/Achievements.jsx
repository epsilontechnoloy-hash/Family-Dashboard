import { rem } from '../ui/scale';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { useIsDarkTheme } from '../hooks/useIsDarkTheme';
import { accentText } from '../utils/accentColor';
import { achievementNext, achievementStatus } from '../utils/achievementText.mjs';
import Avatar from './Avatar';
import ScreenHeader from './ScreenHeader';

const dayText = n => `${n} day${n === 1 ? '' : 's'}`;

// One item to earn: earned tiles are tinted and say how many times they were
// earned; locked tiles stay quiet and show the progress bar toward the target.
function AchievementTile({ achievement, accent }) {
  const { earned, emoji, title, progress, target } = achievement;
  const pct = Math.round((progress / target) * 100);
  const status = achievementStatus(achievement);
  const nextLine = achievementNext(achievement);
  return (
    <div style={{ ...s.tile, ...(earned ? s.tileEarned : {}) }}>
      <div style={s.tileHead}>
        <span aria-hidden="true" style={{ ...s.tileEmoji, ...(earned ? {} : s.tileEmojiLocked) }}>{emoji}</span>
        <span style={{ ...s.tileTitle, ...(earned ? {} : s.tileTitleLocked) }}>{title}</span>
      </div>
      <div
        style={s.progressTrack}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={target}
        aria-valuenow={progress}
        aria-label={`${title} progress`}
      >
        <div style={{ ...s.progressFill, width: `${pct}%`, background: earned ? accent : 'var(--text-faint)' }} />
      </div>
      <div style={{ ...s.tileStatus, ...(earned ? s.tileStatusEarned : {}) }}>{status}</div>
      {nextLine && <div style={s.tileNext}>{nextLine}</div>}
    </div>
  );
}

function PersonCard({ person, isDark }) {
  const nameColor = accentText(person.color, isDark, 4.5, 0.08);
  const chores = person.achievements.filter(a => a.category === 'chores');
  const workouts = person.achievements.filter(a => a.category === 'workouts');
  const earnedCount = person.achievements.filter(a => a.earned).length;
  const { chores: choreStreak, workouts: workoutStreak } = person.streaks;

  return (
    <div style={{ ...s.card, borderTop: `4px solid ${person.color}` }}>
      <div style={s.cardHead}>
        <Avatar person={person} size={42} />
        <div style={{ ...s.name, color: nameColor }}>{person.name}</div>
        <span style={s.countPill}>{earnedCount}/{person.achievements.length} earned</span>
      </div>

      <div style={s.streakRow}>
        {person.type === 'child' && (
          <span style={s.streakChip}>
            <span aria-hidden="true">🏅</span> Chore streak: {dayText(choreStreak)}
          </span>
        )}
        <span style={s.streakChip}>
          <span aria-hidden="true">🔥</span> Workout streak: {dayText(workoutStreak.current)}
          {workoutStreak.best > 0 ? ` · best ${dayText(workoutStreak.best)}` : ''}
        </span>
      </div>

      {chores.length > 0 && (
        <>
          <div style={s.sectionLabel}>Chore streaks</div>
          <div style={s.tiles}>
            {chores.map(a => <AchievementTile key={a.id} achievement={a} accent={person.color} />)}
          </div>
        </>
      )}

      <div style={s.sectionLabel}>Workouts</div>
      <div style={s.tiles}>
        {workouts.map(a => <AchievementTile key={a.id} achievement={a} accent={person.color} />)}
      </div>
    </div>
  );
}

export default function Achievements() {
  const isDark = useIsDarkTheme();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    api.achievements()
      .then(res => { if (alive) setData(res); })
      .catch(err => {
        console.error(err);
        if (alive) setError('Could not load achievements. Check the connection and try again.');
      });
    return () => { alive = false; };
  }, []);

  if (!data) {
    return <div style={s.empty} role={error ? 'alert' : undefined}>{error || 'Loading achievements…'}</div>;
  }

  const people = data.people || [];
  const earnedTotal = people.reduce(
    (sum, p) => sum + p.achievements.filter(a => a.earned).length,
    0,
  );

  return (
    <div style={s.wrap}>
      <ScreenHeader
        title="Achievements"
        subtitle="Streaks and milestones to earn, and what each person has earned so far."
        badge={`${earnedTotal} earned`}
        spaceAfter
      />
      {people.length === 0 ? (
        <div style={s.empty}>No people to show yet. Add family members in Manage.</div>
      ) : (
        <div style={s.grid}>
          {people.map(p => <PersonCard key={p.id} person={p} isDark={isDark} />)}
        </div>
      )}
    </div>
  );
}

const s = {
  wrap: {
    display: 'flex', flexDirection: 'column', gap: rem(4), padding: rem(16),
    overflowY: 'auto', height: '100%', boxSizing: 'border-box',
  },
  empty: { padding: rem(20), color: 'var(--text-3)', fontSize: rem(14) },
  grid: {
    display: 'grid', gap: rem(14),
    gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${rem(330)}), 1fr))`,
    paddingBottom: rem(8),
  },
  card: {
    display: 'flex', flexDirection: 'column', gap: rem(8), minWidth: 0,
    background: 'var(--surface)', borderRadius: 'var(--radius-lg)',
    padding: rem(16), boxShadow: 'var(--shadow-sm)', border: '0.5px solid var(--border)',
  },
  cardHead: { display: 'flex', alignItems: 'center', gap: rem(10) },
  name: {
    flex: 1, minWidth: 0, fontSize: rem(18), fontWeight: 700,
    fontFamily: 'var(--font-heading)', overflowWrap: 'break-word',
  },
  countPill: {
    fontSize: rem(12), fontWeight: 700, padding: rem('3px 9px'), borderRadius: 20,
    background: 'var(--bg)', border: '0.5px solid var(--border)', color: 'var(--text-2)',
    whiteSpace: 'nowrap', flexShrink: 0,
  },
  streakRow: { display: 'flex', flexWrap: 'wrap', gap: rem(6) },
  streakChip: {
    display: 'inline-flex', alignItems: 'center', gap: rem(5),
    fontSize: rem(13), fontWeight: 600, color: 'var(--text-2)',
    background: 'var(--bg)', borderRadius: 20, padding: rem('4px 10px'),
    border: '0.5px solid var(--border)',
  },
  sectionLabel: {
    fontSize: rem(13), fontWeight: 700, color: 'var(--text-3)',
    fontFamily: 'var(--font-heading)', fontStyle: 'italic', marginTop: rem(4),
  },
  tiles: {
    display: 'grid', gap: rem(8),
    gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${rem(140)}), 1fr))`,
  },
  tile: {
    display: 'flex', flexDirection: 'column', gap: rem(6), minWidth: 0,
    padding: rem(10), borderRadius: 12,
    background: 'var(--bg)', border: '0.5px solid var(--border)',
  },
  tileEarned: {
    background: 'color-mix(in srgb, var(--amber) 12%, var(--surface))',
    border: '1px solid color-mix(in srgb, var(--amber) 45%, transparent)',
  },
  tileHead: { display: 'flex', alignItems: 'flex-start', gap: rem(6) },
  tileEmoji: { fontSize: rem(16), lineHeight: 1.2, flexShrink: 0 },
  tileEmojiLocked: { filter: 'grayscale(1)', opacity: 0.5 },
  tileTitle: {
    fontSize: rem(13), fontWeight: 700, color: 'var(--text-1)',
    lineHeight: 1.3, minWidth: 0, overflowWrap: 'break-word',
  },
  tileTitleLocked: { fontWeight: 600, color: 'var(--text-2)' },
  progressTrack: { height: 5, borderRadius: 99, background: 'var(--border-md)', overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 99, transition: 'width var(--dur-mid) var(--ease)' },
  tileStatus: { fontSize: rem(12), fontWeight: 600, color: 'var(--text-3)' },
  tileStatusEarned: { color: 'var(--amber-text)', fontWeight: 700 },
  tileNext: { fontSize: rem(12), fontWeight: 600, color: 'var(--text-3)', lineHeight: 1.3 },
};
