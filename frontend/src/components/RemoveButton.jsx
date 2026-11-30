import { useEffect, useRef, useState } from 'react';
import { rem } from '../ui/scale';
import Icon from './Icon';

// Two-step delete: the first click arms it, the second one removes. Shared by
// the exercise library in Manage, in the Workouts picker and on planned day
// entries so a stray click on a small icon can't wipe anything.
const DISARM_MS = 4000;

// Arming one button disarms every other one, so there is never more than a
// single live confirm and it is always the one just touched. Module level so it
// also holds between lists (picker chips, day cards, Manage rows).
const disarmers = new Map();
let nextId = 0;

export default function RemoveButton({ onConfirm, title, icon = 'trash', size = 14, style, stopPropagation = false, confirmIcon }) {
  const [armed, setArmed] = useState(false);
  const idRef = useRef(0);
  if (!idRef.current) idRef.current = ++nextId;

  useEffect(() => {
    const id = idRef.current;
    disarmers.set(id, () => setArmed(false));
    return () => { disarmers.delete(id); };
  }, []);

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), DISARM_MS);
    return () => clearTimeout(timer);
  }, [armed]);

  function handleClick(e) {
    // Day cards toggle the entry when the card is clicked, so the button has to
    // keep its own clicks out of that.
    if (stopPropagation) e.stopPropagation();
    if (armed) {
      setArmed(false);
      onConfirm();
    } else {
      disarmers.forEach((disarm, id) => { if (id !== idRef.current) disarm(); });
      setArmed(true);
    }
  }

  // A word doesn't fit inside a day card's entry row, so tight spots arm into a
  // red confirm icon instead.
  const armedStyle = confirmIcon
    ? { ...style, color: 'var(--red-text)' }
    : { ...style, color: 'var(--red-text)', fontWeight: 700, fontSize: rem(12), padding: rem('4px 8px') };

  return (
    <button
      style={armed ? armedStyle : style}
      onClick={handleClick}
      title={armed ? 'Click again to confirm' : title}
      aria-label={title}
    >
      {armed
                  ? (confirmIcon ? <Icon name={confirmIcon} size={size} style={{ color: 'var(--red-text)' }} /> : 'Remove?')
        : <Icon name={icon} size={size} />}
    </button>
  );
}
