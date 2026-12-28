import { rem } from '../ui/scale';
import { onActivateKey } from '../ui/keyboard';
import { useCallback, useState, useEffect, useRef } from 'react';
import { api } from '../api';
import { useScreenSize } from '../hooks/useScreenSize';
import { useIsDarkTheme } from '../hooks/useIsDarkTheme';
import { accentText, onAccent } from '../utils/accentColor';
import { redeemedOn } from '../utils/rewardDate.mjs';
import { answerCameTooLate } from '../utils/rewardAnswer.mjs';
import { withoutStaleRequest } from '../utils/rewardQueue.mjs';
import { rewardNoticeItems, rewardNoticeText } from '../utils/rewardNotices.mjs';
import { celebrationCheer, makeCelebrationConfetti } from '../utils/celebration.mjs';
import { attemptSave } from '../utils/saveRollback.mjs';
import Avatar from './Avatar';
import Icon from './Icon';
import SaveError from './SaveError';
import ScreenHeader from './ScreenHeader';

const CONFETTI_EMOJI = ['🎉', '✨', '⭐', '🎊'];
// The queue can change without a tap here, so an open board checks again on a
// slow poll; a tab that comes back into view checks straight away.
const QUEUE_POLL_MS = 60000;
// How long a celebration card sits on the board before it clears itself.
const CELEBRATION_DISMISS_MS = 12000;
// Everything Tab can reach inside a celebration card. Every card is the avatar,
// the text and one dismiss button today, but the trap stays correct if a card
// grows another control.
const FOCUSABLE_SELECTOR = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

const GRABS_COLOR = '#1e2533';
const CHORE_PERIODS = [
  { id: 'morning', label: 'Morning', emoji: '☀️' },
  { id: 'afternoon', label: 'Afternoon', emoji: '🌤️' },
  { id: 'nightly', label: 'Nightly', emoji: '🌙' },
];
const chorePeriods = chore => Array.isArray(chore.periods) && chore.periods.length ? chore.periods : ['morning'];
const periodDone = (chore, period) => chore.periodDone ? !!chore.periodDone[period] : !!chore.done && period === 'morning';

// Match the Chore Chart's section order on compact/Home views while keeping
// the existing chore order within each period.
const sortChoreOccurrences = occurrences => [...occurrences].sort(
  (a, b) => CHORE_PERIODS.findIndex(p => p.id === a.period) - CHORE_PERIODS.findIndex(p => p.id === b.period)
);

function timeAgo(iso) {
  if (!iso) return '';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

function makeConfetti() {
  return Array.from({ length: 8 }).map((_, i) => {
    const angle = (i / 8) * Math.PI * 2;
    const dist = 50 + Math.random() * 20;
    return {
      key: i,
      emoji: CONFETTI_EMOJI[i % CONFETTI_EMOJI.length],
      tx: Math.cos(angle) * dist,
      ty: Math.sin(angle) * dist,
      rot: Math.round((Math.random() - 0.5) * 360),
    };
  });
}

function ChoreCard({ chore, color, isMobile, onToggle, floatingStars }) {
  // A chore row is a toggle, so it is announced as a checkbox rather than a
  // run of emoji, and Space/Enter ticks it off exactly like a click does.
  const stars = chore.stars || 1;
  return (
    <div
      role="checkbox"
      aria-checked={!!chore.done}
      aria-label={`${chore.name}, ${stars} star${stars === 1 ? '' : 's'}`}
      tabIndex={0}
      style={{
        ...s.choreCard,
        ...(isMobile ? s.choreCardMobile : {}),
        ...(chore.done ? s.choreDone : {}),
        borderLeft: `4px solid ${chore.done ? '#86efac' : color}`,
      }}
      onClick={onToggle}
      onKeyDown={e => onActivateKey(e, onToggle)}
    >
      <div style={{ ...s.thumb, ...(isMobile ? s.thumbMobile : {}) }}>
        {chore.emoji}
        {floatingStars.map(f => (
          <span key={f.popId} className="star-pop">⭐</span>
        ))}
      </div>
      <div style={s.choreInfo}>
        <div style={{ ...s.choreName, ...(chore.done ? s.doneText : {}) }}>
          {chore.name}
        </div>
        <div style={s.choreMeta}>
          <div style={s.choreStars}>{'⭐'.repeat(chore.stars || 1)}</div>
        </div>
      </div>
      <div style={{ ...s.check, ...(chore.done ? s.checkDone : {}) }}>
        {chore.done && <span style={{ color: 'white', fontSize: rem(18), lineHeight: 1 }}>✓</span>}
      </div>
    </div>
  );
}

// Household-local YYYY-MM-DD, the same key the server uses for a pause range.
function localDayKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

// Every badge chip shows how many separate runs earned it. The 7- and 30-day
// counts come from choreBadgeCounts and the 100-day count from chorePrestige;
// a held badge with no stored count still shows ×1.
function badgeLabel(days, person) {
  const counts = person.choreBadgeCounts || {};
  const times = (days === 100 ? person.chorePrestige : counts[days]) || 1;
  return `🏅 ${days}-day streak ×${times}`;
}

const CHORE_BADGE_DAYS = [7, 30, 100];
const isChildPerson = person => person.type === 'child' || String(person.id).startsWith('kid');

// The next badge a child has not earned yet, with the live streak beside it.
// Null for a grown-up, or for a child who already holds every badge.
function nextBadge(person) {
  if (!isChildPerson(person)) return null;
  const days = CHORE_BADGE_DAYS.find(d => !(person.choreBadges || []).includes(d));
  return days ? { days, streak: Math.min(person.currentStreak || 0, days) } : null;
}

// Earned badge chips, then the next locked badge with the current streak beside
// it. Renders nothing when there is neither.
function PersonBadges({ person, style }) {
  const badges = person.choreBadges || [];
  const next = nextBadge(person);
  if (badges.length === 0 && !next) return null;
  return (
    <div style={style}>
      {badges.map(days => (
        <span key={days} style={s.badgeChip}>{badgeLabel(days, person)}</span>
      ))}
      {next && <span style={s.nextBadgeChip}>Next: 🏅 {next.days}-day streak · {next.streak} of {next.days} days</span>}
    </div>
  );
}

// Tells everyone that chores aren't expected right now, so a quiet board reads
// as a holiday rather than as a broken streak.
function PauseBanner({ state, start, end }) {
  const dayLabel = key => new Date(`${key}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const pausedForToday = end === localDayKey(new Date());
  const text = state === 'upcoming'
    ? (start === end
      ? `Chores paused from ${dayLabel(start)}`
      : `Chores paused from ${dayLabel(start)} to ${dayLabel(end)}`)
    : (pausedForToday ? 'Chores are paused for today' : `Chores are paused until ${dayLabel(end)}`);
  return (
    <div style={s.pauseBanner}>
      <span aria-hidden="true">🏖️</span>
      <span>{text}</span>
    </div>
  );
}

// Shared frame for the celebration cards: the dimmed backdrop, the dialog with
// its confetti, focus moved in on open and handed back on close, Tab trapped
// inside the card so it can't reach the board behind, and the twelve-second
// auto-dismiss. Each card only supplies its content and accent.
function CelebrationShell({ accentColor, buttonTextColor, particleCount, labelledBy, describedBy, onDismiss, secondary, children }) {
  const cardRef = useRef(null);
  const dismissRef = useRef(null);
  const returnFocusRef = useRef(null);
  const [confetti] = useState(() => (
    window.matchMedia('(prefers-reduced-motion: reduce)').matches ? null : makeCelebrationConfetti(particleCount)
  ));

  useEffect(() => {
    returnFocusRef.current = document.activeElement;
    dismissRef.current?.focus();
    const card = cardRef.current;
    const focusable = () => [...(card ? card.querySelectorAll(FOCUSABLE_SELECTOR) : [])];
    // Tab cycles inside the card: past the last control it wraps to the first,
    // and if focus is somehow outside it comes straight back in.
    const trapTab = e => {
      if (e.key !== 'Tab') return;
      const items = focusable();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (!card.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    // Used when a screen reader or a stray click moves focus outside the card.
    const pullBack = e => {
      if (!card || card.contains(e.target) || e.target === document.body) return;
      dismissRef.current?.focus();
    };
    document.addEventListener('keydown', trapTab);
    document.addEventListener('focusin', pullBack);
    // The card waits while someone is reading it: a pointer resting on it or
    // keyboard focus moved into it stops the countdown where it is and takes it
    // up again from there, so it can't vanish mid-read. The focus placed on
    // the card as it opens doesn't count (it lands before these listeners),
    // so a card nobody has touched still goes away on its own.
    let remaining = CELEBRATION_DISMISS_MS;
    let startedAt = 0;
    let timer = null;
    let hovered = false;
    let reading = false;
    let touched = false;
    const sync = () => {
      if (hovered || reading || touched) {
        if (timer === null) return;
        clearTimeout(timer);
        timer = null;
        remaining = Math.max(0, remaining - (Date.now() - startedAt));
      } else if (timer === null) {
        startedAt = Date.now();
        timer = setTimeout(onDismiss, remaining);
      }
    };
    const onEnter = () => { hovered = true; sync(); };
    const onLeave = () => { hovered = false; sync(); };
    // Touch has no pointer to rest on the card and none to leave it with, so a
    // tap inside (a kid reading it on a tablet) holds it like hover does: the
    // card waits until it's dismissed by Nice!, Escape or a tap on the backdrop.
    const onPointerDown = e => {
      if (e.pointerType === 'mouse') return;
      touched = true;
      sync();
    };
    const onFocusIn = () => { reading = true; sync(); };
    const onFocusOut = e => {
      if (card && card.contains(e.relatedTarget)) return;
      reading = false;
      sync();
    };
    // A key press is reading too: the trap can keep focus on one button, so
    // focus moving on its own isn't the only sign someone is working the card.
    const onKeyDown = e => {
      if (e.key === 'Escape') return;
      reading = true;
      sync();
    };
    card?.addEventListener('pointerenter', onEnter);
    card?.addEventListener('pointerleave', onLeave);
    card?.addEventListener('pointerdown', onPointerDown);
    card?.addEventListener('focusin', onFocusIn);
    card?.addEventListener('focusout', onFocusOut);
    card?.addEventListener('keydown', onKeyDown);
    sync();
    return () => {
      if (timer !== null) clearTimeout(timer);
      card?.removeEventListener('pointerenter', onEnter);
      card?.removeEventListener('pointerleave', onLeave);
      card?.removeEventListener('pointerdown', onPointerDown);
      card?.removeEventListener('focusin', onFocusIn);
      card?.removeEventListener('focusout', onFocusOut);
      card?.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('keydown', trapTab);
      document.removeEventListener('focusin', pullBack);
      if (returnFocusRef.current && returnFocusRef.current.focus) returnFocusRef.current.focus();
    };
  }, [onDismiss]);

  // A card can lose its secondary button mid-life (a refused Undo). Focus was
  // likely on it, so hand focus to the main button rather than letting it fall
  // to the page behind the dialog.
  const hadSecondary = useRef(Boolean(secondary));
  useEffect(() => {
    if (hadSecondary.current && !secondary) dismissRef.current?.focus();
    hadSecondary.current = Boolean(secondary);
  }, [secondary]);

  return (
    <div
      style={s.celebrationOverlay}
      onClick={e => { if (e.target === e.currentTarget) onDismiss(); }}
      onKeyDown={e => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        onDismiss();
      }}
    >
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        className="all-done-card"
        style={{
          ...s.celebrationCard,
          borderColor: accentColor,
          // The shine and the halo paint with the card's own accent.
          '--accent': accentColor,
          // A ring of the card's own accent so the celebration reads from
          // across the room, on top of the usual drop shadow.
          boxShadow: `0 18px 50px rgba(0,0,0,0.35), 0 0 0 7px color-mix(in srgb, ${accentColor} 30%, transparent)`,
        }}
      >
        {confetti?.particles.map(p => (
          <span
            key={p.key}
            className={`all-done-particle all-done-particle--${p.kind}`}
            data-burst={confetti.burst}
            style={{
              '--tx': `${p.tx}px`,
              '--ty': `${p.ty}px`,
              '--fall': `${p.fall}px`,
              '--rot': `${p.rot}deg`,
              '--rev': `${p.rev}deg`,
              '--size': `${p.size}px`,
              '--delay': `${p.delay}s`,
              '--dur': `${p.dur}s`,
              '--confetti-color': p.color,
            }}
            aria-hidden="true"
          >
            {p.kind === 'emoji' ? p.emoji : null}
          </span>
        ))}
        {children}
        <div style={s.celebrationActions}>
          {secondary}
          <button
            ref={dismissRef}
            style={{
              ...s.celebrationBtn,
              ...(secondary ? s.celebrationBtnPair : {}),
              background: accentColor,
              color: buttonTextColor,
            }}
            onClick={onDismiss}
          >
            Nice!
          </button>
        </div>
      </div>
    </div>
  );
}

// The once-a-day "everything done" moment for one child.
function AllDoneCelebration({ celebration, onDismiss }) {
  const isDark = useIsDarkTheme();
  const nameColor = accentText(celebration.color, isDark, 4.5, 0.08);
  const { goal, streak, newBadge, badgeTimes } = celebration;
  const goalPct = goal ? Math.min(100, Math.round((celebration.stars / goal.stars) * 100)) : 0;

  return (
    <CelebrationShell
      accentColor={celebration.color}
      buttonTextColor={onAccent(celebration.color)}
      particleCount={newBadge ? 44 : 28}
      labelledBy="all-done-title"
      describedBy="all-done-desc"
      onDismiss={onDismiss}
    >
      <div className="all-done-avatar" style={{ '--accent': celebration.color }}>
        <Avatar person={celebration} size={76} />
      </div>
      <div id="all-done-title" style={{ ...s.celebrationTitle, color: nameColor }}>
        {celebration.name} finished every chore!
      </div>
      <div id="all-done-desc" style={s.celebrationDesc}>
        <div style={s.celebrationCheer}>{celebrationCheer(celebration.name, localDayKey(new Date()))}</div>
        <div style={s.celebrationMeta}>
          All {celebration.choreCount} done{streak > 1 ? ` · 🔥 ${streak} days in a row` : ''}
        </div>
        {newBadge ? (
          <div style={s.celebrationBadge}>
            🏅 {newBadge}-day streak ×{badgeTimes} badge!
          </div>
        ) : null}
        {goal ? (
          <div style={s.celebrationGoal}>
            <div style={s.goalTrack} aria-hidden="true">
              <div
                className="all-done-bar"
                style={{ ...s.goalFill, width: `${goalPct}%`, background: celebration.color }}
              />
            </div>
            <div style={s.goalText}>
              ⭐ {Math.min(celebration.stars, goal.stars)} of {goal.stars} toward {goal.name}
            </div>
          </div>
        ) : (
          <div style={s.goalText}>⭐ {celebration.stars} saved up</div>
        )}
      </div>
    </CelebrationShell>
  );
}

// The rarer one: the last child finished, so nobody in the house has a chore
// left today.
function HouseCelebration({ names, onDismiss }) {
  return (
    <CelebrationShell
      accentColor="var(--blue-fill)"
      buttonTextColor="var(--on-blue)"
      particleCount={44}
      labelledBy="house-done-title"
      describedBy="house-done-desc"
      onDismiss={onDismiss}
    >
      <div className="all-done-avatar" style={{ '--accent': 'var(--blue-fill)' }}>
        <div style={s.houseEmoji} aria-hidden="true">🏡</div>
      </div>
      <div id="house-done-title" style={s.celebrationTitle}>Everyone's done for today!</div>
      <div id="house-done-desc" style={s.celebrationDesc}>
        <div style={s.celebrationCheer}>{celebrationCheer('the house', localDayKey(new Date()))}</div>
        <div style={s.celebrationMeta}>{names.join(' · ')} — the whole house is clear.</div>
      </div>
    </CelebrationShell>
  );
}

// The answer to a request stays on the board until someone dismisses it, so a
// parent's yes or no doesn't just make the request vanish.
function RewardNotices({ items, onDismiss }) {
  const [error, setError] = useState('');
  // Clearing a note only removes the message, so a failure leaves it on the
  // board. Say so rather than letting the tap look ignored.
  async function dismiss(personId, noticeId) {
    setError('');
    try {
      await onDismiss(personId, noticeId);
    } catch (err) {
      setError(err.message || 'That answer could not be dismissed.');
    }
  }
  return (
    <section aria-label="Reward answers" style={s.noticeStrip}>
      <div style={s.noticeHead}>🎁 Reward answers</div>
      {error && <div role="alert" style={s.smallError}>{error}</div>}
      {items.map(({ person, notice }) => (
        <div key={notice.id} style={s.noticeRow}>
          <Avatar person={person} size={26} />
          <div style={s.noticeText}>
            <div style={s.noticeTitle}>{person.name} · {notice.emoji || '🎁'} {notice.name}</div>
            <div style={s.noticeMeta}>
              {rewardNoticeText(notice)}
              {notice.status === 'approved' && <span aria-hidden="true"> 🎉</span>}
            </div>
          </div>
          <button
            type="button"
            style={s.noticeDismiss}
            onClick={() => dismiss(person.id, notice.id)}
            aria-label={`Dismiss the answer for ${notice.name}`}
          >
            Dismiss
          </button>
        </div>
      ))}
    </section>
  );
}

// Requests from rewards a grown-up has to approve. The queue stays at the top
// of the board and Home so an adult sees it without opening anything, and the
// stars stay held until they answer.
function PendingApprovals({ items, pinSet, onApprove, onDeny, onCancel }) {
  const [openId, setOpenId] = useState(null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  // A cancel that fails leaves the request and its stars where they were, so
  // the row has to say so instead of looking like a missed tap.
  const [cancelError, setCancelError] = useState(null);
  const [busy, setBusy] = useState(false);
  const pinRef = useRef(null);

  useEffect(() => {
    if (openId) pinRef.current?.focus();
  }, [openId]);

  function close() {
    setOpenId(null);
    setPin('');
    setError('');
  }

  async function cancel(person, request) {
    setCancelError(null);
    try {
      await onCancel(person.id, request.id);
    } catch (err) {
      setCancelError({
        requestId: request.id,
        message: err.message || 'That request could not be cancelled.',
      });
    }
  }

  // The request is visible to everyone, but answering it takes the household
  // PIN — otherwise a kid could approve their own treat.
  async function answer(person, request, approve) {
    if (!/^\d{4,8}$/.test(pin)) {
      setError('Enter the grown-up PIN.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await (approve ? onApprove : onDeny)(person.id, request.id, pin);
      close();
    } catch (err) {
      setError(err.message || 'That PIN did not work.');
      setPin('');
      pinRef.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Waiting for a grown-up" style={s.pendingStrip}>
      <div style={s.pendingHead}>
        🙋 Waiting for a grown-up
        <span style={s.pendingCount}>{items.length}</span>
      </div>
      {items.map(({ person, request }) => (
        <div key={request.id} style={s.pendingRow}>
          <Avatar person={person} size={26} />
          <div style={s.pendingText}>
            <div style={s.pendingTitle}>{person.name} · {request.emoji} {request.name}</div>
            <div style={s.pendingMeta}>{request.stars} ⭐ held</div>
          </div>
          {openId !== request.id && (
            <>
              {pinSet === true ? (
                <button
                  style={s.pendingBtn}
                  onClick={() => { setOpenId(request.id); setPin(''); setError(''); }}
                  aria-label={`Answer as a grown-up: ${request.name} for ${person.name}`}
                >
                  🔒 Grown-up
                </button>
              ) : pinSet === false ? (
                <span style={s.pendingHint}>Set a grown-up PIN in Manage</span>
              ) : null}
              <button
                style={s.pendingCancel}
                onClick={() => cancel(person, request)}
                disabled={busy}
                aria-label={`Cancel ${request.name} for ${person.name} and give back ${request.stars} stars`}
              >
                Cancel
              </button>
            </>
          )}
          {openId === request.id && (
            <div style={s.pendingAnswer}>
              <input
                ref={pinRef}
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={8}
                aria-label="Grown-up PIN"
                placeholder="PIN"
                value={pin}
                onChange={e => { setPin(e.target.value.replace(/\D/g, '')); setError(''); }}
                onKeyDown={e => {
                  if (e.key === 'Enter') answer(person, request, true);
                  if (e.key === 'Escape') close();
                }}
                style={s.pendingPin}
              />
              <button style={s.pendingBtn} onClick={() => answer(person, request, true)} disabled={busy}>
                Approve
              </button>
              <button style={{ ...s.pendingBtn, ...s.pendingDeny }} onClick={() => answer(person, request, false)} disabled={busy}>
                Deny
              </button>
              <button style={s.pendingCancel} onClick={close} disabled={busy}>Cancel</button>
              {error && <span role="alert" style={s.pendingError}>{error}</span>}
            </div>
          )}
          {cancelError && cancelError.requestId === request.id && (
            <span role="alert" style={s.pendingError}>{cancelError.message}</span>
          )}
        </div>
      ))}
    </section>
  );
}

// Rewards aren't once a day like the chore cards: this one fires whenever a
// kid spends stars, so it says what they picked, what it cost, and what's left.
function RewardCelebration({ reward, onDismiss, onUndo, undoing }) {
  const isDark = useIsDarkTheme();
  const nameColor = accentText(reward.color, isDark, 4.5, 0.08);
  // Undo accompanies the live card and the replay of the newest redemption —
  // the only one the server undoes — so the shell can give the pair a row of
  // its own; an older replay passes nothing and keeps the single button. Once
  // the server has refused the undo, the card says why instead of offering it
  // again.
  const undoButton = reward.redemptionId && !reward.undoRefused ? (
    <button
      style={{ ...s.undoBtn, ...s.celebrationBtnPair }}
      onClick={onUndo}
      disabled={undoing}
      aria-label="Undo this redemption"
    >
      {undoing ? 'Undoing…' : '↩ Undo'}
    </button>
  ) : null;
  return (
    <CelebrationShell
      accentColor={reward.color}
      buttonTextColor={onAccent(reward.color)}
      particleCount={44}
      labelledBy="reward-done-title"
      describedBy="reward-done-desc"
      onDismiss={onDismiss}
      secondary={undoButton}
    >
      <Avatar person={reward} size={76} />
      <div id="reward-done-title" style={{ ...s.celebrationTitle, color: nameColor }}>
        {reward.pending
          ? `${reward.name} asked for ${reward.emoji} ${reward.rewardName}`
          : `${reward.name} redeemed ${reward.emoji} ${reward.rewardName}!`}
      </div>
      <div id="reward-done-desc" style={s.celebrationDesc}>
        {reward.replayedOn ? (
          <div style={s.celebrationBadge}>
            ↺ Replayed · redeemed <span style={{ whiteSpace: 'nowrap' }}>{reward.replayedOn}</span>
          </div>
        ) : null}
        {reward.pending ? (
          <>
            <div style={s.celebrationBadge}>⏳ Waiting for a grown-up</div>
            <div style={s.celebrationCheer}>It's up to a grown-up now.</div>
            <div style={s.celebrationMeta}>
              Holding {reward.stars} ⭐{reward.remainingStars > 0 ? ` · ⭐ ${reward.remainingStars} left` : ''}
            </div>
          </>
        ) : (
          <>
            <div style={s.celebrationCheer}>Treat earned — enjoy it!</div>
            <div style={s.celebrationMeta}>
              Spent {reward.stars} ⭐{reward.remainingStars > 0 ? ` · ⭐ ${reward.remainingStars} left` : ''}
            </div>
            {reward.undoError && (
              <div role="alert" style={s.smallError}>{reward.undoError}</div>
            )}
          </>
        )}
      </div>
    </CelebrationShell>
  );
}

export default function Chores({ compact = false, onPendingQueue }) {
  const [data, setDataState] = useState(null);
  // Every save this board makes bumps this, so a slow queue refresh that read
  // the file before that save can't put the old state back on screen.
  const editsRef = useRef(0);
  const setData = useCallback(updater => {
    editsRef.current += 1;
    setDataState(updater);
  }, []);
  const [personColors, setPersonColors] = useState({});
  const [floatingStars, setFloatingStars] = useState([]); // [{ popId, choreId }]
  const [claimingId, setClaimingId] = useState(null);
  const [celebrations, setCelebrations] = useState({}); // rewardId -> particles
  // The once-a-day card for a child who has just finished every daily chore;
  // null when nothing is on screen. The server decides whether it fires, so a
  // reload or a second display can't repeat it.
  const [allDone, setAllDone] = useState(null);
  const dismissAllDone = useCallback(() => setAllDone(null), []);
  // The whole-house card, shown once the last child's own card is dismissed.
  const [houseDone, setHouseDone] = useState(null);
  const dismissHouseDone = useCallback(() => setHouseDone(null), []);
  // The reward card, the one celebration that can fire more than once a day.
  const [rewardDone, setRewardDone] = useState(null);
  const dismissRewardDone = useCallback(() => setRewardDone(null), []);
  const [undoing, setUndoing] = useState(false);
  // Set when a too-late answer's refetch failed: the row was dropped locally,
  // and this line stays until a queue read works again.
  const [staleQueueError, setStaleQueueError] = useState('');
  // A save that failed: the board keeps its old state, and this line says why.
  const [saveError, setSaveError] = useState('');
  // The Redeem buttons, keyed by person and reward. Spending the last
  // affordable stars removes the button the card would have returned focus
  // to, so an undo has to find the button that comes back after the refund.
  const redeemBtnRefs = useRef({});
  // Compact (Home panel) cards only — which ones are collapsed, keyed by
  // personId or 'grabs'. Everything starts expanded.
  const [collapsedCards, setCollapsedCards] = useState(() => new Set());
  const { isMobile } = useScreenSize();
  const isDark = useIsDarkTheme();

  function toggleCardCollapsed(key) {
    setCollapsedCards(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }

  useEffect(() => { api.chores().then(setData).catch(console.error); }, []);

  // A request can age out or be answered on another screen while this board
  // is open, so the queue — and the badge it hands over — checks again when
  // the tab comes back into view and on a slow poll. A refresh that read the
  // file before something was saved here is dropped rather than put back.
  useEffect(() => {
    let alive = true;
    let inFlight = false;
    async function refresh() {
      if (inFlight || document.visibilityState === 'hidden') return;
      inFlight = true;
      const edits = editsRef.current;
      try {
        const next = await api.chores();
        if (alive && editsRef.current === edits) {
          setData(next);
          setStaleQueueError('');
        }
      } catch (err) {
        console.error(err);
      } finally {
        inFlight = false;
      }
    }
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    const id = setInterval(refresh, QUEUE_POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [setData]);

  // The badge count belongs to the app: hand over the queue this view just
  // fetched, so a new or answered request updates it without a second look at
  // the server. Nothing is handed over until the queue has loaded, and the
  // callback is stable, so a slow first load can't blank a count the app has.
  useEffect(() => {
    if (data && onPendingQueue) onPendingQueue(data.people || []);
  }, [data, onPendingQueue]);
  useEffect(() => {
    api.people().then(res => {
      const map = {};
      (res.people || []).forEach(p => { map[p.id] = p.color; });
      setPersonColors(map);
    }).catch(console.error);
  }, []);

  // The family's pause range, shown as a banner on both the board and Home.
  const [pause, setPause] = useState(null);
  // Whether a grown-up PIN exists yet; the queue can't be answered without one.
  const [pinSet, setPinSet] = useState(null);

  useEffect(() => {
    api.getGrownUpPin().then(res => setPinSet(!!res.isSet)).catch(() => setPinSet(false));
  }, []);

  useEffect(() => {
    api.getGeneralSettings().then(res => setPause(res.chorePause || null)).catch(() => {});
  }, []);

  function triggerStarPop(choreId) {
    const popId = `${choreId}-${Date.now()}`;
    setFloatingStars(prev => [...prev, { popId, choreId }]);
    setTimeout(() => {
      setFloatingStars(prev => prev.filter(f => f.popId !== popId));
    }, 800);
  }

  function triggerCelebration(rewardId) {
    setCelebrations(prev => ({ ...prev, [rewardId]: makeConfetti() }));
    setTimeout(() => {
      setCelebrations(prev => {
        const next = { ...prev };
        delete next[rewardId];
        return next;
      });
    }, 900);
  }

  async function toggle(person, chore, period) {
    const wasDone = periodDone(chore, period);
    // The tick is only applied from the server's answer, so a failed save never
    // leaves a chore looking done. The line beside the board says it failed.
    const saved = await attemptSave(() => api.toggleChore(person.id, chore.id, period));
    if (!saved.ok) {
      setSaveError(saved.error);
      return;
    }
    setSaveError('');
    const res = saved.value;
    setData(prev => ({
      ...prev,
      people: prev.people.map(p => p.id !== person.id ? p : {
        ...p, totalStars: res.totalStars,
        choreBadges: res.choreBadges || p.choreBadges,
        choreBadgeCounts: res.badgeCounts || p.choreBadgeCounts,
        // Only the celebration block writes the streak, so its answer has it.
        currentStreak: res.celebrate ? res.streak : p.currentStreak,
        chores: p.chores.map(c => c.id !== chore.id ? c : {
          ...c, periodDone: res.periodDone, done: res.choreDone,
          periodDoneAt: { ...(c.periodDoneAt || {}), [period]: res.periodDone[period] ? new Date().toISOString() : null },
        })
      })
    }));
    if (!wasDone) triggerStarPop(`${chore.id}-${period}`);
    if (res.celebrate) {
      setAllDone({
        name: person.name,
        color: personColors[person.id] || person.color,
        photoUrl: person.photoUrl,
        stars: res.totalStars,
        // The server counts the daily rows it just saw finished, so the card
        // can't name a different number from the chart beside it.
        choreCount: res.dailyTotal,
        streak: res.streak || 0,
        goal: person.rewardGoal && person.rewardGoal.stars > 0
          ? { name: person.rewardGoal.name || 'a reward', stars: person.rewardGoal.stars }
          : null,
        newBadge: res.newBadge || null,
        badgeTimes: (res.newBadge && res.badgeCounts && res.badgeCounts[res.newBadge]) || 1,
      });
    }
    if (res.houseCelebrate) setHouseDone({ names: res.houseNames || [] });
  }

  async function claimChore(chore, person) {
    const saved = await attemptSave(() => api.claimUpForGrabs(chore.id, person.id));
    if (!saved.ok) {
      setSaveError(saved.error);
      return;
    }
    setSaveError('');
    const res = saved.value;
    setData(prev => ({
      ...prev,
      people: prev.people.map(p => p.id !== person.id ? p : { ...p, totalStars: res.totalStars }),
      upForGrabs: prev.upForGrabs.map(c => c.id !== chore.id ? c : res.chore),
    }));
    setClaimingId(null);
  }

  async function unclaimChore(chore) {
    const saved = await attemptSave(() => api.unclaimUpForGrabs(chore.id));
    if (!saved.ok) {
      setSaveError(saved.error);
      return;
    }
    setSaveError('');
    const res = saved.value;
    setData(prev => ({
      ...prev,
      people: res.personId
        ? prev.people.map(p => p.id !== res.personId ? p : { ...p, totalStars: res.totalStars })
        : prev.people,
      upForGrabs: prev.upForGrabs.map(c => c.id !== chore.id ? c : res.chore),
    }));
  }

  async function redeem(person, reward) {
    const saved = await attemptSave(() => api.redeemReward(person.id, reward.id));
    if (!saved.ok) {
      setSaveError(saved.error);
      return;
    }
    setSaveError('');
    const res = saved.value;
    if (!res.ok) return;
    const card = {
      personId: person.id,
      rewardId: reward.id,
      name: person.name,
      color: personColors[person.id] || person.color,
      photoUrl: person.photoUrl,
      emoji: reward.emoji || '🎁',
      rewardName: reward.name,
      stars: reward.starsRequired,
      remainingStars: res.remainingStars,
    };
    // A reward that needs a grown-up doesn't land yet: the stars are held and
    // the request joins the queue at the top of the board. No confetti for a
    // treat that hasn't been said yes to.
    if (res.pending) {
      setData(prev => ({
        ...prev,
        people: prev.people.map(p => p.id !== person.id ? p : {
          ...p,
          totalStars: res.remainingStars,
          pendingRedemptions: [...(p.pendingRedemptions || []), res.pending],
        }),
      }));
      setRewardDone({ ...card, pending: true });
      return;
    }
    setData(prev => ({
      ...prev,
      people: prev.people.map(p => p.id !== person.id ? p : {
        ...p,
        totalStars: res.remainingStars,
        rewardHistory: res.rewardHistory || p.rewardHistory,
      }),
    }));
    triggerCelebration(reward.id);
    setRewardDone({ ...card, redemptionId: res.redeemed ? res.redeemed.id : null });
  }

  // A request answered after it left the queue (its week ran out, or another
  // screen answered it first) has no row left to update. Refetch instead of
  // keeping the stale row — and the badge with it — and the expired note the
  // board gets back is what says the request is gone. If that refetch fails the
  // row is still gone on the server, so drop it here and say the board could
  // not catch up, rather than leaving a row that no longer exists.
  async function sendAnswer(send, asked) {
    try {
      const res = await send();
      // A later answer proves the queue is readable again, so the line can go.
      setStaleQueueError('');
      return res;
    } catch (err) {
      if (!answerCameTooLate(err)) throw err;
      try {
        setData(await api.chores());
        setStaleQueueError('');
      } catch (e) {
        console.error(e);
        setStaleQueueError('That request already left the queue, but the board could not refresh. It will catch up on the next refresh.');
        // The row is gone on the server, so drop it here; this board's
        // hand-over effect hands the app the queue it dropped from.
        setData(prev => ({ ...prev, people: withoutStaleRequest(prev.people, asked) }));
      }
      return null;
    }
  }

  // Answering a request: approving records the treat (the stars were already
  // taken when it was asked for), denying puts them back.
  async function approveRequest(personId, requestId, pin) {
    const res = await sendAnswer(() => api.approveRedemption(personId, requestId, pin), { personId, requestId });
    if (!res) return;
    const person = (data?.people || []).find(p => p.id === personId);
    const request = (person?.pendingRedemptions || []).find(r => r.id === requestId);
    setData(prev => ({
      ...prev,
      people: prev.people.map(p => p.id !== personId ? p : {
        ...p,
        totalStars: res.totalStars,
        rewardHistory: res.rewardHistory,
        rewardNotices: res.rewardNotices,
        pendingRedemptions: res.pendingRedemptions,
      }),
    }));
    // A yes tapped by mistake can be taken back, so the card that records the
    // treat offers the same undo a plain redemption gets.
    if (person && request && res.redeemed) {
      setRewardDone({
        personId,
        rewardId: request.rewardId,
        name: person.name,
        color: personColors[personId] || person.color,
        photoUrl: person.photoUrl,
        emoji: request.emoji || '🎁',
        rewardName: request.name,
        stars: request.stars,
        remainingStars: res.totalStars,
        redemptionId: res.redeemed.id,
      });
    }
  }

  // Taking a request back only returns the held stars, so it needs no PIN.
  async function cancelRequest(personId, requestId) {
    const res = await sendAnswer(() => api.cancelRedemption(personId, requestId), { personId, requestId });
    if (!res) return;
    setData(prev => ({
      ...prev,
      people: prev.people.map(p => p.id !== personId ? p : {
        ...p,
        totalStars: res.totalStars,
        pendingRedemptions: res.pendingRedemptions,
      }),
    }));
  }

  async function denyRequest(personId, requestId, pin) {
    const res = await sendAnswer(() => api.denyRedemption(personId, requestId, pin), { personId, requestId });
    if (!res) return;
    setData(prev => ({
      ...prev,
      people: prev.people.map(p => p.id !== personId ? p : {
        ...p,
        totalStars: res.totalStars,
        rewardNotices: res.rewardNotices,
        pendingRedemptions: res.pendingRedemptions,
      }),
    }));
  }

  async function dismissNotice(personId, noticeId) {
    const res = await api.dismissRewardNotice(personId, noticeId);
    if (!res.ok) return;
    // Dismiss also reached the queue, so the line can go.
    setStaleQueueError('');
    setData(prev => ({
      ...prev,
      people: prev.people.map(p => p.id !== personId ? p : {
        ...p,
        rewardNotices: res.rewardNotices,
      }),
    }));
  }

  // A mis-tap on Redeem is the one mistake that costs stars, so the card that
  // just appeared can put them back — and replaying the newest history row
  // brings that card back after the 12-second one has gone. The server accepts
  // only the newest redemption, so an older replay can't claw back a past treat.
  async function undoRedemption() {
    if (!rewardDone || !rewardDone.redemptionId || undoing) return;
    setUndoing(true);
    try {
      const res = await api.undoRedeemReward(rewardDone.personId, rewardDone.redemptionId);
      if (!res.ok) return;
      setData(prev => ({
        ...prev,
        people: prev.people.map(p => p.id !== rewardDone.personId ? p : {
          ...p,
          totalStars: res.totalStars,
          rewardHistory: res.rewardHistory,
          rewardNotices: res.rewardNotices,
        }),
      }));
      setRewardDone(null);
      // The refund re-renders the Redeem button, so put focus back on it once
      // it exists instead of leaving it on the page behind the closed card. A
      // replayed card's history row leaves with the redemption, so it falls
      // back to that person's first Redeem button.
      const prefix = `${rewardDone.personId}:`;
      const refs = redeemBtnRefs.current;
      const key = `${prefix}${rewardDone.rewardId}`;
      requestAnimationFrame(() => {
        const target = refs[key] || Object.entries(refs).find(([ref, el]) => el && ref.startsWith(prefix))?.[1];
        target?.focus();
      });
    } catch (err) {
      // Only the newest redemption can be undone, so a refusal (409) means a
      // newer treat settled this one and the card drops Undo. Any other
      // failure leaves Undo for a retry and says what happened, like Cancel
      // and Dismiss do, instead of letting the error vanish in the handler.
      setRewardDone(prev => {
        if (!prev) return prev;
        if (err.status === 409) {
          return {
            ...prev,
            undoRefused: true,
            undoError: 'This treat can no longer be undone — a newer one has been redeemed.',
          };
        }
        return { ...prev, undoError: err.message || 'That treat could not be brought back.' };
      });
    } finally {
      setUndoing(false);
    }
  }

  // A history row replays that redemption's card. It spends and records
  // nothing — the stars are already gone — so there's no "left" to show and
  // the card reads just as a memory of the moment. The server only undoes the
  // newest redemption, so only that row's card keeps the Undo button: a
  // mistaken treat can still be taken back once the 12-second card has gone.
  function replayRedemption(person, entry) {
    const history = person.rewardHistory || [];
    const newest = history[history.length - 1];
    const undoable = Boolean(newest && newest.id === entry.id);
    setRewardDone({
      personId: person.id,
      redemptionId: undoable ? entry.id : null,
      name: person.name,
      color: personColors[person.id] || person.color,
      photoUrl: person.photoUrl,
      emoji: entry.emoji || '🎁',
      rewardName: entry.name,
      stars: entry.stars,
      remainingStars: null,
      replayedOn: redeemedOn(entry.at),
    });
  }

  // The board pans sideways once there are more columns than fit. A 4px
  // scrollbar is the only other cue and it all but disappears against the
  // dark theme, so a fade on each edge marks the columns still out of view on
  // that side — and clears itself once that side has been scrolled to.
  const boardRef = useRef(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const boardColumns = data ? data.people.filter(p => !p.hidden).length + 1 : 0;
  useEffect(() => {
    const el = boardRef.current;
    if (!el) return;
    const update = () => {
      const hidden = el.scrollWidth - el.clientWidth;
      const next = { left: el.scrollLeft > 2, right: hidden - el.scrollLeft > 2 };
      setEdges(prev => (prev.left === next.left && prev.right === next.right ? prev : next));
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => { el.removeEventListener('scroll', update); ro.disconnect(); };
  }, [boardColumns, isMobile]);

  // Chrome focuses each column's scrollable body, but only pans the board when
  // the target is completely out of view — so a column straddling the edge
  // stayed half-hidden under the fade. Bring the whole column in on focus;
  // the board's scroll-padding keeps it clear of the fade on either side.
  function revealFocusedColumn(e) {
    // Keyboard focus only — a click on a control near the edge shouldn't nudge
    // the board out from under the pointer.
    if (!e.target.matches(':focus-visible')) return;
    const el = boardRef.current;
    const column = el && [...el.children].find(c => c.contains(e.target));
    if (column) column.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  if (!data) return <div style={s.empty}>Loading chores…</div>;

  const upForGrabs = data.upForGrabs || [];
  const unclaimed = upForGrabs.filter(c => !c.done);
  const claimed = upForGrabs.filter(c => c.done);
  // Keep the full list for "done by" lookups so past attributions still resolve
  // even if that person is later hidden from the page.
  const personById = Object.fromEntries(data.people.map(p => [p.id, p]));
  const visiblePeople = data.people.filter(p => !p.hidden);
  const pendingApprovals = data.people.flatMap(person =>
    (person.pendingRedemptions || []).map(request => ({ person, request })));
  const rewardNotices = rewardNoticeItems(data.people);

  const pauseEnd = pause && (pause.end || pause.start);
  const todayKey = localDayKey(new Date());
  // 'active' once the pause has started, 'upcoming' before that, null after it
  // ends — so a holiday booked in advance is visible on the day it's booked.
  const pauseState = pause && pause.start
    ? (todayKey < pause.start ? 'upcoming' : (todayKey <= pauseEnd ? 'active' : null))
    : null;

  if (compact) {
    return (
      <div style={s.compactWrap}>
        {pauseState && <PauseBanner state={pauseState} start={pause.start} end={pauseEnd} />}
        {pendingApprovals.length > 0 && <PendingApprovals items={pendingApprovals} pinSet={pinSet} onApprove={approveRequest} onDeny={denyRequest} onCancel={cancelRequest} />}
        {rewardNotices.length > 0 && <RewardNotices items={rewardNotices} onDismiss={dismissNotice} />}
        {staleQueueError && <div role="alert" style={s.smallError}>{staleQueueError}</div>}
        <SaveError message={saveError} />
        {rewardDone && <RewardCelebration reward={rewardDone} onDismiss={dismissRewardDone} onUndo={undoRedemption} undoing={undoing} />}
        {!rewardDone && allDone && <AllDoneCelebration celebration={allDone} onDismiss={dismissAllDone} />}
        {!rewardDone && !allDone && houseDone && <HouseCelebration names={houseDone.names} onDismiss={dismissHouseDone} />}
        {visiblePeople.length === 0 && <div style={s.empty}>No one to show here yet.</div>}
        {visiblePeople.map(person => {
          const color = personColors[person.id] || person.color;
          const nameColor = accentText(color, isDark, 4.5, 0.08);
          const compactOccurrences = sortChoreOccurrences(
            person.chores.flatMap(chore => chorePeriods(chore).map(period => ({ chore, period })))
          );
          const total = compactOccurrences.length;
          const done = compactOccurrences.filter(({ chore, period }) => periodDone(chore, period)).length;
          const pct = total ? (done / total) * 100 : 0;
          const collapsed = collapsedCards.has(person.id);
          return (
            <div key={person.id} style={{ ...s.compactList, borderLeft: `3px solid ${color}` }}>
              <div
                role="button"
                aria-expanded={!collapsed}
                aria-label={`${person.name}, ${done}/${total} done`}
                tabIndex={0}
                style={s.compactCardHeader}
                onClick={() => toggleCardCollapsed(person.id)}
                onKeyDown={e => onActivateKey(e, () => toggleCardCollapsed(person.id))}
              >
                <Avatar person={{ name: person.name, color, photoUrl: person.photoUrl }} size={30} />
                <div style={{ ...s.compactCardName, color: nameColor }}>{person.name}</div>
                <div style={s.compactProgressWrap}>
                  <div style={s.compactProgressTrack}>
                    <div style={{ ...s.compactProgressFill, width: `${pct}%`, background: color }} />
                  </div>
                  <div style={s.compactProgressLabel}>{done}/{total}</div>
                </div>
                <div style={{ ...s.compactChevron, transform: collapsed ? 'rotate(0deg)' : 'rotate(90deg)' }}>
                  <Icon name="chevron-right" size={16} />
                </div>
              </div>
              <PersonBadges person={person} style={s.compactBadgeRow} />
              <div style={{ ...s.compactBodyOuter, maxHeight: collapsed ? 0 : 700 }}>
                <div style={s.compactCardBody}>
                  {person.chores.length === 0 ? (
                    <div style={s.compactDone}>No chores yet</div>
                  ) : (
                    compactOccurrences.slice(0, 12).map(({ chore, period }) => {
                      const done = periodDone(chore, period);
                      const label = CHORE_PERIODS.find(p => p.id === period)?.label || 'Morning';
                      return (
                        <div
                          key={`${chore.id}-${period}`}
                          role="checkbox"
                          aria-checked={done}
                          aria-label={`${chore.name}, ${label}, ${chore.stars || 1} star${(chore.stars || 1) === 1 ? '' : 's'}`}
                          tabIndex={0}
                          style={s.compactStepRow}
                          onClick={() => toggle(person, chore, period)}
                          onKeyDown={e => onActivateKey(e, () => toggle(person, chore, period))}
                        >
                          <div style={{ ...s.compactStepCircle, ...(done ? s.compactStepCircleDone : {}) }}>{done && <Icon name="check" size={13} />}</div>
                          <span style={s.compactEmoji}>{chore.emoji}</span>
                          <span style={{ ...s.compactItemName, ...(done ? s.compactItemDone : {}) }}>{chore.name} <span style={{ color: 'var(--text-3)', fontSize: rem(11) }}>· {label}</span></span>
                          <span style={s.compactItemStars}>{'⭐'.repeat(chore.stars || 1)}</span>
                        </div>
                      );
                    })
                  )}
                  {compactOccurrences.length > 12 && <div style={s.compactMore}>+{compactOccurrences.length - 12} more</div>}
                  {(person.rewardHistory || []).length > 0 && (
                    <div style={s.rewardHistory}>
                      <div style={s.rewardHistoryTitle}>Recently redeemed</div>
                      {[...person.rewardHistory].slice(-3).reverse().map(entry => (
                        <div
                          key={entry.id}
                          role="button"
                          tabIndex={0}
                          aria-label={`Replay ${entry.name}, redeemed ${redeemedOn(entry.at)}`}
                          style={s.rewardHistoryRow}
                          onClick={() => replayRedemption(person, entry)}
                          onKeyDown={e => onActivateKey(e, () => replayRedemption(person, entry))}
                        >
                          <span>{entry.emoji} {entry.name}</span>
                          <span style={s.rewardHistoryWhen}>{redeemedOn(entry.at)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}

        <div style={{ ...s.compactList, borderLeft: `3px solid ${GRABS_COLOR}` }}>
          <div
            role="button"
            aria-expanded={!collapsedCards.has('grabs')}
            aria-label={`Up for Grabs, ${claimed.length}/${upForGrabs.length} claimed`}
            tabIndex={0}
            style={s.compactCardHeader}
            onClick={() => toggleCardCollapsed('grabs')}
            onKeyDown={e => onActivateKey(e, () => toggleCardCollapsed('grabs'))}
          >
            <div style={s.compactGrabsIcon}>🎯</div>
            <div style={s.compactCardName}>Up for Grabs</div>
            <div style={s.compactProgressWrap}>
              <div style={s.compactProgressTrack}>
                <div style={{ ...s.compactProgressFill, width: `${upForGrabs.length ? (claimed.length / upForGrabs.length) * 100 : 0}%`, background: GRABS_COLOR }} />
              </div>
              <div style={s.compactProgressLabel}>{claimed.length}/{upForGrabs.length}</div>
            </div>
            <div style={{ ...s.compactChevron, transform: collapsedCards.has('grabs') ? 'rotate(0deg)' : 'rotate(90deg)' }}>
              <Icon name="chevron-right" size={16} />
            </div>
          </div>
          <div style={{ ...s.compactBodyOuter, maxHeight: collapsedCards.has('grabs') ? 0 : 400 }}>
          <div style={s.compactCardBody}>
          {upForGrabs.length === 0 ? (
            <div style={s.compactDone}>Nothing here yet</div>
          ) : (
            upForGrabs.slice(0, 4).map(chore => {
              if (chore.done) {
                const doneByPerson = personById[chore.doneBy];
                return (
                  <div
                    key={chore.id}
                    role="button"
                    tabIndex={0}
                    aria-label={`Unclaim ${chore.name} from ${doneByPerson ? doneByPerson.name : 'someone'}`}
                    style={{ ...s.compactItem, ...s.compactItemDone }}
                    onClick={() => unclaimChore(chore)}
                    onKeyDown={e => onActivateKey(e, () => unclaimChore(chore))}
                    title="Tap to unclaim"
                  >
                    <span style={s.compactEmoji}>{chore.emoji}</span>
                    <span style={s.compactItemName}>{chore.name} · {doneByPerson ? doneByPerson.name : 'someone'}</span>
                    <span style={s.compactItemStars}>{'⭐'.repeat(chore.stars || 1)}</span>
                  </div>
                );
              }
              if (claimingId === chore.id) {
                return (
                  <div key={chore.id} style={s.compactPickerRow}>
                    {visiblePeople.map(person => (
                      <button
                        key={person.id}
                        style={s.compactPickerAvatarBtn}
                        onClick={() => claimChore(chore, person)}
                        title={`Claim as ${person.name}`}
                      >
                        <Avatar person={person} size={22} />
                      </button>
                    ))}
                    <button style={s.compactPickerCancel} onClick={() => setClaimingId(null)}>✕</button>
                  </div>
                );
              }
              return (
                <div
                  key={chore.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`Claim ${chore.name}`}
                  style={s.compactItem}
                  onClick={() => setClaimingId(chore.id)}
                  onKeyDown={e => onActivateKey(e, () => setClaimingId(chore.id))}
                >
                  <span style={s.compactEmoji}>{chore.emoji}</span>
                  <span style={s.compactItemName}>{chore.name}</span>
                  <span style={s.compactItemStars}>{'⭐'.repeat(chore.stars || 1)}</span>
                </div>
              );
            })
          )}
          {upForGrabs.length > 4 && <div style={s.compactMore}>+{upForGrabs.length - 4} more</div>}
          </div>
          </div>
        </div>
      </div>
    );
  }

  // One column per visible person plus "Up for Grabs" — hiding a person
  // shrinks the column count and lets the remaining columns stretch to fill
  // the freed-up width, instead of leaving a gap.
  const columnCount = visiblePeople.length + 1;
  // A phone stacks the cards and scrolls the board; a wide screen puts one
  // column per person side by side and pans sideways once they stop fitting.
  const boardStyle = isMobile ? { ...s.board, ...s.boardMobile } : s.board;
  const wrapStyle = isMobile
    ? { ...s.wrap, ...s.wrapMobile }
    : { ...s.wrap, gridTemplateColumns: `repeat(${columnCount}, minmax(${rem(240)}, 1fr))` };

  return (
    <div style={boardStyle}>
      <div style={s.boardHeader}>
        <ScreenHeader title="Chores" subtitle="Who does what, and what it's worth." />
      </div>
      {pauseState && <PauseBanner state={pauseState} start={pause.start} end={pauseEnd} />}
      {pendingApprovals.length > 0 && <PendingApprovals items={pendingApprovals} pinSet={pinSet} onApprove={approveRequest} onDeny={denyRequest} onCancel={cancelRequest} />}
      {rewardNotices.length > 0 && <RewardNotices items={rewardNotices} onDismiss={dismissNotice} />}
      {staleQueueError && <div role="alert" style={s.smallError}>{staleQueueError}</div>}
      <SaveError message={saveError} />
      {rewardDone && <RewardCelebration reward={rewardDone} onDismiss={dismissRewardDone} onUndo={undoRedemption} undoing={undoing} />}
      {!rewardDone && allDone && <AllDoneCelebration celebration={allDone} onDismiss={dismissAllDone} />}
      {!rewardDone && !allDone && houseDone && <HouseCelebration names={houseDone.names} onDismiss={dismissHouseDone} />}
      <div ref={boardRef} onFocus={revealFocusedColumn} style={wrapStyle}>
        {visiblePeople.map(person => {
          const occurrences = person.chores.flatMap(chore => chorePeriods(chore).map(period => ({ chore, period })));
          const done = occurrences.filter(({ chore, period }) => periodDone(chore, period)).length;
          const total = occurrences.length;
          const pct = total ? (done / total) * 100 : 0;
          const color = personColors[person.id] || person.color;
          const isStarPerson = isChildPerson(person);
          const totalStars = person.totalStars || 0;

          return (
            <div key={person.id} style={{ ...s.column, ...(isMobile ? s.columnMobile : {}) }}>
              <div style={{ ...s.columnHeader, background: color + '14' }}>
                <div style={s.headerTop}>
                  <Avatar person={{ name: person.name, color, photoUrl: person.photoUrl }} size={39} />
                  <div style={s.personInfo}>
                    <div style={s.personName}>{person.name}</div>
                    <div style={s.doneCountText}>
                      {done}/{total} done{isStarPerson ? ` · ⭐ ${totalStars}` : ''}
                    </div>
                  </div>
                </div>
                <div style={s.progressBar}>
                  <div
                    style={{
                      ...s.progressFill,
                      width: `${pct}%`,
                      background: color,
                    }}
                  />
                </div>
                <PersonBadges person={person} style={s.badgeRow} />
              </div>

              <div style={s.columnBody}>
                <div style={s.choreSections}>
                  {CHORE_PERIODS.map(period => {
                    const sectionChores = person.chores.filter(chore => chorePeriods(chore).includes(period.id));
                    const sectionDone = sectionChores.filter(chore => periodDone(chore, period.id)).length;
                    return (
                      <section key={period.id} style={s.periodSection}>
                        <div style={s.periodHeader}><span>{period.emoji} {period.label}</span><span style={s.periodCount}>{sectionDone}/{sectionChores.length}</span></div>
                        <div style={s.choreList}>
                          {sectionChores.map(chore => {
                            const done = periodDone(chore, period.id);
                            const occurrence = { ...chore, done };
                            return <ChoreCard key={`${chore.id}-${period.id}`} chore={occurrence} color={color} isMobile={isMobile} onToggle={() => toggle(person, chore, period.id)} floatingStars={floatingStars.filter(f => f.choreId === `${chore.id}-${period.id}`)} />;
                          })}
                          {sectionChores.length === 0 && <div style={s.emptySmall}>No {period.label.toLowerCase()} chores</div>}
                        </div>
                      </section>
                    );
                  })}
                </div>

                {isStarPerson && (
                  <div style={s.rewardsBlock}>
                    <div style={s.rewardsTitle}>🎁 Rewards</div>
                    <div style={s.rewardsGrid}>
                      {[...(person.rewards || [])].sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base', numeric: true })).map(reward => {
                        const canAfford = totalStars >= reward.starsRequired;
                        const needed = Math.max(0, reward.starsRequired - totalStars);
                        const rewardPct = reward.starsRequired ? Math.min(100, (totalStars / reward.starsRequired) * 100) : 0;
                        const waiting = (person.pendingRedemptions || []).some(r => r.rewardId === reward.id);
                        return (
                          <div
                            key={reward.id}
                            style={{
                              ...s.rewardCard,
                              ...(canAfford ? { ...s.rewardCardGlow, borderColor: color } : {}),
                            }}
                          >
                            {celebrations[reward.id] && celebrations[reward.id].map(p => (
                              <span
                                key={p.key}
                                className="confetti-particle"
                                style={{ '--tx': `${p.tx}px`, '--ty': `${p.ty}px`, '--rot': `${p.rot}deg` }}
                              >
                                {p.emoji}
                              </span>
                            ))}
                            <div style={s.rewardRowHead}>
                              <div style={s.rewardEmoji}>{reward.emoji}</div>
                              <div style={s.rewardName}>{reward.name}</div>
                              <div style={s.rewardCost}>
                                {Math.min(totalStars, reward.starsRequired)}/{reward.starsRequired} ⭐
                              </div>
                            </div>
                            <div style={s.rewardProgressBar}>
                              <div
                                style={{
                                  ...s.rewardProgressFill,
                                  width: `${rewardPct}%`,
                                  background: color,
                                }}
                              />
                            </div>
                            {waiting ? (
                              <div style={s.rewardNeeded}>⏳ Waiting for a grown-up</div>
                            ) : canAfford ? (
                              <button
                                ref={el => { redeemBtnRefs.current[`${person.id}:${reward.id}`] = el; }}
                                style={{ ...s.redeemBtn, background: color }}
                                onClick={() => redeem(person, reward)}
                              >
                                Redeem ⭐
                              </button>
                            ) : (
                              <div style={s.rewardNeeded}>Need {needed} more ⭐</div>
                            )}
                          </div>
                        );
                      })}
                      {(person.rewards || []).length === 0 && <div style={s.emptySmall}>No rewards yet</div>}
                    </div>
                    {(person.rewardHistory || []).length > 0 && (
                      <div style={s.rewardHistory}>
                        <div style={s.rewardHistoryTitle}>Recently redeemed</div>
                        {[...person.rewardHistory].slice(-3).reverse().map(entry => (
                          <div
                            key={entry.id}
                            role="button"
                            tabIndex={0}
                            aria-label={`Replay ${entry.name}, redeemed ${redeemedOn(entry.at)}`}
                            style={s.rewardHistoryRow}
                            onClick={() => replayRedemption(person, entry)}
                            onKeyDown={e => onActivateKey(e, () => replayRedemption(person, entry))}
                          >
                            <span>{entry.emoji} {entry.name}</span>
                            <span style={s.rewardHistoryWhen}>{redeemedOn(entry.at)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}

        <div style={{ ...s.column, ...(isMobile ? s.columnMobile : {}) }}>
          <div style={{ ...s.columnHeader, background: GRABS_COLOR }}>
            <div style={s.headerTop}>
              <div style={s.grabsTitle}>🎯 Up for Grabs</div>
            </div>
            <div style={s.grabsCountText}>{unclaimed.length} unclaimed</div>
          </div>

          <div style={s.columnBody}>
            <div style={s.choreList}>
              {unclaimed.map(chore => (
                // The whole card opens the picker, so the card itself is the
                // control; the "Claim" chip is just the affordance that says
                // so, kept out of the tab order and the accessibility tree so
                // the card isn't announced twice.
                <div
                  key={chore.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`Claim ${chore.name}`}
                  aria-expanded={claimingId === chore.id}
                  style={s.grabsCard}
                  onClick={() => setClaimingId(chore.id)}
                  onKeyDown={e => {
                    // The person avatars are their own buttons — swallowing
                    // their key press here would cancel the claim.
                    if (e.target !== e.currentTarget) return;
                    onActivateKey(e, () => setClaimingId(chore.id));
                  }}
                >
                  <div style={s.grabsCardHead}>
                    <div style={s.grabsEmoji}>{chore.emoji}</div>
                    <div style={s.grabsInfo}>
                      <div style={s.grabsName}>{chore.name}</div>
                      <div style={s.grabsStars}>{'⭐'.repeat(chore.stars || 1)}</div>
                    </div>
                    {claimingId !== chore.id && (
                      <span style={s.claimBtn} aria-hidden="true">Claim</span>
                    )}
                  </div>
                  {claimingId === chore.id && (
                    <div style={s.pickerRow} onClick={e => e.stopPropagation()}>
                      {visiblePeople.map(person => (
                        <button
                          key={person.id}
                          style={s.pickerAvatarBtn}
                          onClick={() => claimChore(chore, person)}
                          title={`Claim as ${person.name}`}
                        >
                          <Avatar person={person} size={30} />
                        </button>
                      ))}
                      <button style={s.pickerCancel} onClick={() => setClaimingId(null)}>✕</button>
                    </div>
                  )}
                </div>
              ))}
              {unclaimed.length === 0 && <div style={s.emptySmall}>Nothing up for grabs right now</div>}

              {claimed.map(chore => {
                const doneByPerson = personById[chore.doneBy];
                return (
                  <div
                    key={chore.id}
                    role="button"
                    tabIndex={0}
                    aria-label={`Unclaim ${chore.name}`}
                    style={{ ...s.grabsCard, ...s.grabsCardDone }}
                    onClick={() => unclaimChore(chore)}
                    onKeyDown={e => onActivateKey(e, () => unclaimChore(chore))}
                    title="Click to unclaim and remove the stars"
                  >
                    <div style={s.grabsCardHead}>
                      <div style={{ ...s.grabsEmoji, opacity: 0.5 }}>{chore.emoji}</div>
                      <div style={s.grabsInfo}>
                        <div style={{ ...s.grabsName, ...s.doneText }}>{chore.name}</div>
                        <div style={s.grabsStars}>{'⭐'.repeat(chore.stars || 1)}</div>
                      </div>
                    </div>
                    <div style={s.grabsDoneBy}>
                      ✓ Done by {doneByPerson ? doneByPerson.name : 'someone'} · {timeAgo(chore.doneAt)}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
      {edges.left && <div style={{ ...s.edgeFade, ...s.edgeFadeLeft }} aria-hidden="true" />}
      {edges.right && <div style={{ ...s.edgeFade, ...s.edgeFadeRight }} aria-hidden="true" />}
    </div>
  );
}

const s = {
  wrap: {
    display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: rem(12),
    // The board is a flex column (banner, then this), so the grid takes whatever
    // height is left instead of claiming 100% and pushing the banner off.
    flex: 1, minHeight: 0, padding: rem(4),
    // Past a handful of kids the 1fr columns squeeze chore names to nothing,
    // so each column keeps a readable minimum and the board pans sideways
    // instead (native touch panning — no drag handlers live on this page).
    overflowX: 'auto',
    // Matches the edge fade's width, so a column scrolled into view by a
    // focus change stops clear of the fade instead of underneath it.
    scrollPaddingInline: rem(44),
  },
  // Wrapper for the scrolling board, so the edge fade sits on top of the
  // columns pinned to the pane's right edge instead of scrolling with them.
  // A flex column: the pause banner (when there is one) keeps its own row and
  // the board below it takes the rest, so the two can never overlap.
  board: { position: 'relative', height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column', gap: rem(10) },
  boardHeader: { padding: rem('20px 20px 0') },
  // On a phone the board itself scrolls the stacked cards.
  boardMobile: { overflowY: 'auto', overflowX: 'hidden' },
  // Sticky so it stays on screen while the phone board scrolls; on a wide
  // screen the board doesn't scroll, so it just sits at the top.
  pauseBanner: {
    display: 'flex', alignItems: 'center', gap: rem(8), flexShrink: 0,
    position: 'sticky', top: 0, zIndex: 2,
    padding: rem('9px 12px'), borderRadius: 10,
    background: 'var(--surface2)', border: '0.5px solid var(--border)',
    fontSize: rem(13), fontWeight: 600, color: 'var(--text-2)',
  },
  // --surface is the pane behind the board in both themes, so the fade blends
  // into the background instead of tinting the card it covers.
  edgeFade: {
    position: 'absolute', top: 0, bottom: 0, width: rem(44),
    pointerEvents: 'none',
  },
  edgeFadeLeft: { left: 0, background: 'linear-gradient(to left, transparent, var(--surface))' },
  edgeFadeRight: { right: 0, background: 'linear-gradient(to right, transparent, var(--surface))' },
  // One column of stacked cards at their natural height, with flex none so the
  // grid doesn't try to squeeze them into the height the board gives it.
  wrapMobile: {
    gridTemplateColumns: '1fr', flex: '0 0 auto', gap: rem(10),
  },
  empty: { padding: rem(20), color: 'var(--text-3)' },
  emptySmall: { fontSize: rem(14), color: 'var(--text-3)', fontStyle: 'italic', padding: rem('4px 0') },

  // Narrow single-column layout for the Home page side panel — same shape
  // as Tasks' compact mode, one card per person instead of per task list.
  compactWrap: { display: 'flex', flexDirection: 'column', gap: rem(10), padding: rem(14), overflowY: 'auto', height: '100%' },
  // flexShrink:0 keeps each card at its natural height inside compactWrap's
  // flex column — without it, flexbox squeezes cards to fit the available
  // space (clipping their own content) instead of letting the wrap actually
  // overflow, which is what makes its overflowY:auto scroll in the first place.
  compactList: { background: 'var(--bg)', borderRadius: 10, overflow: 'hidden', flexShrink: 0 },
  // Collapsible wrapper shared by every compact card's body — same
  // max-height-transition trick as Routines' stepsOuter.
  compactBodyOuter: { overflow: 'hidden', transition: 'max-height 0.25s ease' },
  compactChevron: {
    color: 'var(--text-3)', flexShrink: 0, marginLeft: 'auto',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    transition: 'transform 0.2s ease',
  },
  // Per-person card header/steps, styled to match Routines' bubble cards —
  // avatar + name + progress bar/count up top, circle-checkbox rows below.
  compactCardHeader: { display: 'flex', alignItems: 'center', gap: rem(8), padding: rem('10px 12px 8px'), cursor: 'pointer' },
  // Stands in for the person cards' Avatar on the Up for Grabs card, which
  // has no single person to show a photo for.
  compactGrabsIcon: {
    width: 30, height: 30, borderRadius: '50%', background: 'var(--surface2)', flexShrink: 0,
    display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: rem(15),
  },
  compactCardName: {
    fontSize: rem(16), fontWeight: 700, flex: 1, minWidth: 0,
    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  },
  compactProgressWrap: { display: 'flex', alignItems: 'center', gap: rem(6), flexShrink: 0 },
  compactProgressTrack: { width: 44, height: 6, borderRadius: 99, background: 'var(--border-md)', overflow: 'hidden' },
  compactProgressFill: { height: '100%', borderRadius: 99, transition: 'width 0.2s ease' },
  compactProgressLabel: { fontSize: rem(13), fontWeight: 700, color: 'var(--text-3)', minWidth: 26, textAlign: 'right' },
  compactCardBody: { display: 'flex', flexDirection: 'column', gap: rem(1), padding: rem('0 8px 8px') },
  // Badges sit under the header, outside the collapsible body, so they stay
  // visible on a collapsed card. Indented to line up with the name.
  compactBadgeRow: { display: 'flex', gap: rem(4), flexWrap: 'wrap', padding: rem('0 12px 8px 50px') },
  compactStepRow: {
    display: 'flex', alignItems: 'center', gap: rem(8), padding: rem('5px 4px'), cursor: 'pointer', borderRadius: 8,
  },
  compactStepCircle: {
    width: 22, height: 22, borderRadius: '50%', border: '2px solid var(--border-md)', flexShrink: 0,
    display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'white',
    transition: 'background 0.15s, border-color 0.15s',
  },
  // Overrides the full `border` shorthand (not just borderColor) so toggling
  // done on and off always re-sets the same style key — React skips
  // reapplying a key whose value is unchanged between renders, and since
  // border-color has no explicit value of its own here, clearing a lone
  // borderColor override left it falling back to `color` (white) instead of
  // back to compactStepCircle's gray.
  compactStepCircleDone: { background: 'var(--green)', border: '2px solid var(--green)' },
  compactItem: {
    fontSize: rem(14), color: 'var(--text-1)', padding: rem('3px 0'), display: 'flex',
    alignItems: 'center', gap: rem(6), cursor: 'pointer',
  },
  // Stays in the list (rather than disappearing) so a tap can undo it —
  // muted + struck through instead of removed.
  compactItemDone: { color: 'var(--text-3)', textDecoration: 'line-through' },
  compactEmoji: { fontSize: rem(17), flexShrink: 0, width: 20, textAlign: 'center' },
  compactItemName: {
    fontSize: rem(13), flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  },
  compactItemStars: { fontSize: rem(10), letterSpacing: '-1px', flexShrink: 0, marginLeft: rem(6), opacity: 0.9 },
  compactDone: { fontSize: rem(14), color: 'var(--text-3)' },
  compactMore: { fontSize: rem(13), color: 'var(--text-3)', marginTop: rem(2) },
  compactPickerRow: { display: 'flex', gap: rem(5), alignItems: 'center', flexWrap: 'wrap', padding: rem('3px 0') },
  compactPickerAvatarBtn: { background: 'none', border: 'none', padding: 0, cursor: 'pointer', flexShrink: 0 },
  compactPickerCancel: {
    width: 20, height: 20, borderRadius: '50%', display: 'flex', alignItems: 'center',
    justifyContent: 'center', fontSize: rem(11), color: 'var(--text-3)', background: 'var(--surface)',
    border: '0.5px solid var(--border)', flexShrink: 0,
  },

  column: {
    display: 'flex', flexDirection: 'column', height: '100%',
    background: 'var(--surface)', borderRadius: 16, overflow: 'hidden',
    border: '0.5px solid var(--border)', minWidth: 0, boxShadow: 'var(--shadow-sm)',
  },
  // No max-height: the board scrolls the stacked cards now, so capping each
  // column would only add a nested scroller inside a scrolling page.
  columnMobile: { height: 'auto' },

  columnHeader: { padding: rem('16px 16px 13px'), flexShrink: 0 },
  headerTop: { display: 'flex', alignItems: 'center', gap: rem(10), marginBottom: rem(8) },
  personInfo: { flex: 1, minWidth: 0 },
  personName: { fontSize: rem(16), fontWeight: 700, color: 'var(--text-1)' },
  doneCountText: { fontSize: rem(12), fontWeight: 600, color: 'var(--text-2)', marginTop: rem(2) },
  progressBar: { height: 5, background: 'var(--border)', borderRadius: 99, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 99, transition: 'width 0.3s ease' },

  grabsTitle: { fontSize: rem(16), fontWeight: 700, color: 'white' },
  grabsCountText: { fontSize: rem(12), fontWeight: 600, color: 'rgba(255,255,255,0.7)' },

  columnBody: { flex: 1, overflowY: 'auto', padding: rem(10) },
  choreList: { display: 'flex', flexDirection: 'column', gap: rem(8) },
  choreSections: { display: 'flex', flexDirection: 'column', gap: rem(14) },
  periodSection: { display: 'flex', flexDirection: 'column', gap: rem(7) },
  periodHeader: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: rem(13), fontWeight: 800, color: 'var(--text-2)', padding: rem('2px 3px 4px'), borderBottom: '1px solid var(--border)' },
  periodCount: { fontSize: rem(11), color: 'var(--text-3)', fontWeight: 600 },

  choreCard: {
    display: 'flex', alignItems: 'center', gap: rem(11),
    padding: rem('11px 11px'), borderRadius: 12,
    background: 'var(--bg)', cursor: 'pointer',
    transition: 'all 0.15s', border: '0.5px solid var(--border)',
    boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
  },
  choreCardMobile: { padding: rem('10px 11px'), gap: rem(11) },
  choreDone: { background: 'var(--surface2)' },
  thumb: {
    fontSize: rem(28), width: 44, height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center',
    background: 'var(--surface)', borderRadius: 10, flexShrink: 0, boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
    position: 'relative', overflow: 'visible',
  },
  thumbMobile: { fontSize: rem(26), width: 40, height: 40 },
  choreInfo: { flex: 1, minWidth: 0 },
  choreName: { fontSize: rem(15), fontWeight: 600, color: 'var(--text-1)', marginBottom: rem(3) },
  doneText: { textDecoration: 'line-through', color: 'var(--text-3)' },
  choreMeta: { display: 'flex', alignItems: 'center', gap: rem(6), flexWrap: 'wrap' },
  choreStars: { fontSize: rem(10), letterSpacing: '-1px' },
  check: { width: 28, height: 28, borderRadius: 7, border: '2px solid var(--border-md)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, transition: 'all 0.15s' },
  // Full `border` shorthand, not just borderColor — see compactStepCircleDone
  // for why a lone borderColor override doesn't reliably clear back to the
  // base style's border on toggle.
  checkDone: { background: '#22c55e', border: '2px solid #22c55e' },

  rewardsBlock: { marginTop: rem(14), paddingTop: rem(12), borderTop: '0.5px solid var(--border)' },
  rewardsTitle: {
    fontSize: rem(13), fontWeight: 700, color: 'var(--text-3)', marginBottom: rem(8),
    fontFamily: 'var(--font-heading)', fontStyle: 'italic',
  },
  rewardsGrid: { display: 'flex', flexDirection: 'column', gap: rem(8) },
  rewardCard: {
    position: 'relative', overflow: 'visible', borderRadius: 12, padding: rem('10px'),
    border: '2px solid var(--border)', display: 'flex', flexDirection: 'column',
    gap: rem(6), background: 'var(--bg)', transition: 'all 0.15s',
  },
  rewardCardGlow: { boxShadow: '0 0 0 3px rgba(60,126,195,0.15), 0 4px 14px rgba(0,0,0,0.1)' },
  rewardRowHead: { display: 'flex', alignItems: 'center', gap: rem(8) },
  rewardEmoji: { fontSize: rem(22), flexShrink: 0 },
  rewardName: { fontSize: rem(13), fontWeight: 600, color: 'var(--text-1)', flex: 1, textAlign: 'left' },
  rewardCost: { fontSize: rem(12), color: 'var(--text-3)', fontWeight: 600, flexShrink: 0 },
  rewardProgressBar: { height: 6, background: 'var(--border)', borderRadius: 99, overflow: 'hidden' },
  rewardProgressFill: { height: '100%', borderRadius: 99, transition: 'width 0.3s ease' },
  redeemBtn: {
    padding: rem('5px 10px'), borderRadius: 8, color: 'white',
    fontSize: rem(13), fontWeight: 700, width: '100%',
  },
  rewardNeeded: { fontSize: rem(12), color: 'var(--text-3)', fontWeight: 600, textAlign: 'center' },

  pendingStrip: {
    display: 'flex', flexDirection: 'column', gap: rem(8),
    background: 'var(--surface)', border: '1px solid var(--border)',
    borderRadius: 14, padding: rem('12px 14px'), marginBottom: rem(12),
  },
  pendingHead: {
    display: 'flex', alignItems: 'center', gap: rem(8),
    fontSize: rem(13), fontWeight: 800, color: 'var(--text-1)',
    fontFamily: 'var(--font-heading)',
  },
  pendingCount: {
    background: 'var(--blue-fill)', color: 'var(--on-blue)',
    borderRadius: 99, padding: rem('1px 7px'), fontSize: rem(11), fontWeight: 700,
  },
  pendingRow: { display: 'flex', alignItems: 'center', gap: rem(8), flexWrap: 'wrap' },
  pendingText: { flex: 1, minWidth: rem(120) },
  pendingTitle: { fontSize: rem(13), fontWeight: 600, color: 'var(--text-1)' },
  pendingMeta: { fontSize: rem(11), color: 'var(--text-3)', fontWeight: 600 },
  pendingBtn: {
    minHeight: 44, padding: rem('0 14px'), borderRadius: 10,
    background: 'var(--blue-fill)', color: 'var(--on-blue)',
    fontSize: rem(13), fontWeight: 700, flexShrink: 0,
  },
  pendingDeny: {
    background: 'var(--surface2)', color: 'var(--text-2)', border: '1px solid var(--border)',
  },
  pendingAnswer: { display: 'flex', alignItems: 'center', gap: rem(8), flexWrap: 'wrap', width: '100%' },
  pendingPin: {
    width: rem(90), minHeight: 44, padding: rem('0 10px'), borderRadius: 10,
    border: '1px solid var(--border-md)', background: 'var(--bg)',
    color: 'var(--text-1)', fontSize: rem(14), fontWeight: 600, letterSpacing: '0.1em',
  },
  pendingCancel: {
    minHeight: 44, padding: rem('0 8px'), background: 'none', border: 'none',
    color: 'var(--text-3)', fontSize: rem(12), fontWeight: 600, cursor: 'pointer',
  },
  pendingHint: { fontSize: rem(11), color: 'var(--text-3)', fontWeight: 600 },
  pendingError: { flexBasis: '100%', fontSize: rem(12), color: '#dc2626', fontWeight: 600 },
  noticeStrip: {
    display: 'flex', flexDirection: 'column', gap: rem(8),
    background: 'var(--surface)', border: '1px solid var(--border)',
    borderRadius: 14, padding: rem('12px 14px'), marginBottom: rem(12),
  },
  noticeHead: {
    display: 'flex', alignItems: 'center', gap: rem(8),
    fontSize: rem(13), fontWeight: 800, color: 'var(--text-1)',
    fontFamily: 'var(--font-heading)',
  },
  noticeRow: { display: 'flex', alignItems: 'center', gap: rem(8), flexWrap: 'wrap' },
  noticeText: { flex: 1, minWidth: rem(120) },
  noticeTitle: { fontSize: rem(13), fontWeight: 600, color: 'var(--text-1)' },
  noticeMeta: { fontSize: rem(11), color: 'var(--text-3)', fontWeight: 600 },
  noticeDismiss: {
    minHeight: 44, padding: rem('0 8px'), background: 'none', border: 'none',
    color: 'var(--text-3)', fontSize: rem(12), fontWeight: 600, cursor: 'pointer',
  },
  rewardHistory: { display: 'flex', flexDirection: 'column', gap: rem(4), marginTop: rem(10) },
  rewardHistoryTitle: {
    fontSize: rem(11), fontWeight: 700, color: 'var(--text-3)',
    fontFamily: 'var(--font-heading)', fontStyle: 'italic',
  },
  rewardHistoryRow: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: rem(8),
    fontSize: rem(12), fontWeight: 600, color: 'var(--text-2)', cursor: 'pointer',
  },
  rewardHistoryWhen: { color: 'var(--text-3)', flexShrink: 0 },

  grabsCard: {
    background: 'var(--bg)', borderRadius: 12, padding: rem(10),
    border: '0.5px solid var(--border)', display: 'flex', flexDirection: 'column', gap: rem(8),
    cursor: 'pointer',
  },
  grabsCardDone: { opacity: 0.6, cursor: 'pointer' },
  grabsCardHead: { display: 'flex', alignItems: 'center', gap: rem(8) },
  grabsEmoji: { fontSize: rem(26), width: 36, textAlign: 'center', flexShrink: 0 },
  grabsInfo: { flex: 1, minWidth: 0 },
  grabsName: { fontSize: rem(14), fontWeight: 600, color: 'var(--text-1)' },
  grabsStars: { fontSize: rem(10), letterSpacing: '-1px', marginTop: rem(2) },
  grabsDoneBy: { fontSize: rem(12), color: 'var(--text-3)', fontWeight: 500 },
  claimBtn: {
    // inline-block so the chip keeps the height a <button> had now that it's
    // plain text inside the card's own button.
    display: 'inline-block', flexShrink: 0, padding: rem('5px 12px'), borderRadius: 8,
    background: 'var(--blue-fill)', color: 'var(--on-blue)', fontSize: rem(13), fontWeight: 600,
  },
  pickerRow: { display: 'flex', gap: rem(5), alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' },
  pickerAvatarBtn: { background: 'none', border: 'none', padding: 0, cursor: 'pointer', flexShrink: 0 },
  pickerCancel: {
    width: 26, height: 26, borderRadius: '50%', display: 'flex', alignItems: 'center',
    justifyContent: 'center', fontSize: rem(12), color: 'var(--text-3)', background: 'var(--surface)',
    border: '0.5px solid var(--border)', flexShrink: 0,
  },

  // A short screen can be shorter than the card. Centering with overflow
  // would push the top out of reach, so the overlay scrolls and the card's auto
  // margins center it only while there's room; overscroll stays in the dialog.
  celebrationOverlay: {
    position: 'fixed', inset: 0, zIndex: 1000,
    display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
    background: 'rgba(7, 12, 20, 0.55)', padding: rem(20),
    // The confetti bursts past the card and, at phone width, past the screen:
    // that made the overlay horizontally scrollable, so the card could be
    // dragged sideways. `clip` (unlike `hidden`) refuses even a programmatic
    // scrollLeft while vertical scrolling still works for a short screen.
    overflowY: 'auto', overflowX: 'clip', overscrollBehavior: 'contain',
  },
  celebrationCard: {
    position: 'relative', overflow: 'visible', margin: 'auto',
    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: rem(10),
    padding: rem('28px 32px'), borderRadius: 22, maxWidth: 460,
    background: 'var(--surface)', border: '2px solid var(--border)',
    boxShadow: '0 18px 50px rgba(0,0,0,0.35)',
  },
  celebrationTitle: {
    // The confetti is absolutely positioned, so without this it painted over
    // the title and the small print; a positioned title painting after it
    // keeps the words in front, with the burst still visible around them.
    position: 'relative',
    fontSize: rem(22), fontWeight: 800, textAlign: 'center',
    fontFamily: 'var(--font-heading)',
    // A long name at phone width used to run past the card and clip, so the
    // title wraps inside it instead of spilling over the border.
    maxWidth: '100%', overflowWrap: 'break-word',
  },
  celebrationDesc: {
    position: 'relative',
    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: rem(6),
    color: 'var(--text-2)', textAlign: 'center', maxWidth: 320,
  },
  celebrationCheer: { fontSize: rem(15), fontWeight: 700, color: 'var(--text-1)' },
  // The shine sweeps behind these lines, and --text-2 dropped to 3.45:1 over
  // the band on the white card, so they use the strongest text tier.
  celebrationMeta: { fontSize: rem(13), fontWeight: 600, color: 'var(--text-1)' },
  smallError: { fontSize: rem(12), fontWeight: 600, color: '#dc2626' },
  celebrationGoal: { display: 'flex', flexDirection: 'column', gap: rem(6), width: '100%', marginTop: rem(2) },
  goalTrack: { height: 8, background: 'var(--border)', borderRadius: 99, overflow: 'hidden' },
  goalFill: { height: '100%', borderRadius: 99, transition: 'width 0.4s ease' },
  goalText: { fontSize: rem(12), fontWeight: 600, color: 'var(--text-1)' },
  celebrationBadge: {
    fontSize: rem(13), fontWeight: 700, color: 'var(--text-1)',
    background: 'var(--surface2)', borderRadius: 99, padding: rem('3px 10px'),
  },
  houseEmoji: { fontSize: rem(44), lineHeight: 1 },
  badgeRow: { display: 'flex', gap: rem(4), flexWrap: 'wrap', marginTop: rem(6) },
  badgeChip: {
    fontSize: rem(11), fontWeight: 700, color: 'var(--text-2)',
    background: 'var(--surface)', border: '0.5px solid var(--border)',
    borderRadius: 99, padding: rem('2px 7px'),
  },
  // The next badge still to earn stays quieter than the ones already held.
  nextBadgeChip: {
    fontSize: rem(11), fontWeight: 600, color: 'var(--text-3)',
    background: 'transparent', border: '1px dashed var(--border-md)',
    borderRadius: 99, padding: rem('2px 7px'),
  },
  // The card's actions sit on one row and both are finger-sized on a phone,
  // where the buttons used to stack at 31px and 36px tall.
  celebrationActions: {
    position: 'relative',
    display: 'flex', alignItems: 'stretch', justifyContent: 'center',
    gap: rem(10), flexWrap: 'wrap', width: '100%', marginTop: rem(4),
  },
  celebrationBtnPair: { flex: '1 1 0', maxWidth: rem(160) },
  celebrationBtn: {
    padding: rem('9px 22px'), borderRadius: 10, minHeight: rem(44),
    fontSize: rem(15), fontWeight: 700, border: 'none', cursor: 'pointer',
  },
  undoBtn: {
    padding: rem('7px 16px'), borderRadius: 10, minHeight: rem(44),
    fontSize: rem(13), fontWeight: 700, cursor: 'pointer',
    background: 'var(--surface2)', color: 'var(--text-2)',
    border: '0.5px solid var(--border)',
  },
};
