import { useEffect, useState } from 'react';
import { rem } from '../ui/scale';
import Icon from './Icon';

// Two-step delete: the first click arms it, the second one removes. Shared by
// the exercise library in Manage and in the Workouts picker so a stray click on
// a small icon can't wipe an exercise.
const DISARM_MS = 4000;

export default function RemoveButton({ onConfirm, title, icon = 'trash', size = 14, style, stopPropagation = false, confirmIcon }) {
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), DISARM_MS);
    return () => clearTimeout(timer);
  }, [armed]);

  function handleClick(e) {
    // Day cards toggle the entry when the card is clicked, so the button has to
    // keep its own clicks out of that.
    if (stopPropagation) e.stopPropagation();
    if (armed) onConfirm();
    else setArmed(true);
  }

  // A word doesn't fit inside a day card's entry row, so tight spots arm into a
  // red confirm icon instead.
  const armedStyle = confirmIcon
    ? { ...style, color: 'var(--red)' }
    : { ...style, color: 'var(--red)', fontWeight: 700, fontSize: rem(12), padding: rem('4px 8px') };

  return (
    <button
      style={armed ? armedStyle : style}
      onClick={handleClick}
      title={armed ? 'Click again to confirm' : title}
      aria-label={title}
    >
      {armed
        ? (confirmIcon ? <Icon name={confirmIcon} size={size} style={{ color: 'var(--red)' }} /> : 'Remove?')
        : <Icon name={icon} size={size} />}
    </button>
  );
}
