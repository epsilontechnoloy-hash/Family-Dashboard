import { rem } from '../ui/scale';
import { useEffect, useRef, useState } from 'react';
import { makeCelebrationConfetti } from '../utils/celebration.mjs';

// How long a celebration card sits on the screen before it clears itself.
const CELEBRATION_DISMISS_MS = 12000;
// Everything Tab can reach inside a celebration card. Every card is the avatar,
// the text and one dismiss button today, but the trap stays correct if a card
// grows another control.
const FOCUSABLE_SELECTOR = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

// Shared frame for the celebration cards: the dimmed backdrop, the dialog with
// its confetti, focus moved in on open and handed back on close, Tab trapped
// inside the card so it can't reach the screen behind, and the twelve-second
// auto-dismiss. Each card only supplies its content and accent.
export default function CelebrationShell({ accentColor, buttonTextColor, particleCount, labelledBy, describedBy, onDismiss, secondary, children }) {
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

const s = {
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
};
