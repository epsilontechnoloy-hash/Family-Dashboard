import { useEffect, useState } from 'react';
import { rem } from '../ui/scale';
import Icon from './Icon';

// Two-step delete: the first click arms it, the second one removes. Shared by
// the exercise library in Manage and in the Workouts picker so a stray click on
// a small icon can't wipe an exercise.
const DISARM_MS = 4000;

export default function RemoveButton({ onConfirm, title, icon = 'trash', size = 14, style }) {
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), DISARM_MS);
    return () => clearTimeout(timer);
  }, [armed]);

  return (
    <button
      style={armed ? { ...style, color: 'var(--red)', fontWeight: 700, fontSize: rem(12), padding: rem('4px 8px') } : style}
      onClick={armed ? onConfirm : () => setArmed(true)}
      title={armed ? 'Click again to confirm' : title}
      aria-label={title}
    >
      {armed ? 'Remove?' : <Icon name={icon} size={size} />}
    </button>
  );
}
