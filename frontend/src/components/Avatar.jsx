// Single shared avatar: a photo (if the person has one) or their initial,
// always inside a circle outlined in their own color. `ring` lets a caller
// override the outline (e.g. the Routines stack uses the page background to
// visually separate overlapping avatars instead of clashing color rings).
// `solid` switches the initials fallback to a solid color fill with white
// text (the Routines stack's original look) instead of the tinted default.
import { useIsDarkTheme } from '../hooks/useIsDarkTheme';
import { accentText, onAccent } from '../utils/accentColor';

export default function Avatar({ person, size = 36, ring, solid, style, ...rest }) {
  const isDark = useIsDarkTheme();
  const color = person?.color || 'var(--text-3)';
  // Person colours are arbitrary hexes: on the light card a mid-tone pink is
  // ~3.5:1 and on the dark card a navy is ~1.5:1, so the initial is nudged to
  // clear AA while the tint and the ring keep the person's actual colour.
  const textColor = solid ? onAccent(color) : accentText(color, isDark, 4.5, 0.13);
  const base = {
    width: size, height: size, borderRadius: '50%', flexShrink: 0, boxSizing: 'border-box',
    display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
    border: `2px solid ${ring || color}`,
  };

  if (person?.photoUrl) {
    return (
      <img
        src={person.photoUrl}
        alt={person?.name || ''}
        style={{ ...base, objectFit: 'cover', ...style }}
        {...rest}
      />
    );
  }

  return (
    <div
      style={{
        ...base,
        background: solid ? color : color + '22',
        color: textColor,
        fontWeight: 700, fontSize: Math.round(size * 0.41),
        ...style,
      }}
      {...rest}
    >
      {person?.name?.[0]?.toUpperCase() || '?'}
    </div>
  );
}
