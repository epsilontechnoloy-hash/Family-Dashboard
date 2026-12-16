import { rem } from '../ui/scale';

const band = {
  fontSize: rem(13), fontWeight: 600, color: 'var(--red-text)',
  background: 'color-mix(in srgb, var(--red) 14%, var(--surface))',
  border: '1px solid color-mix(in srgb, var(--red) 30%, transparent)',
  borderRadius: 'var(--radius-md)', padding: rem('8px 12px'),
};

// The line a widget shows when its save fails, in the same band as the
// data-folder warning.
export default function SaveError({ message, style }) {
  if (!message) return null;
  return <div role="alert" style={{ ...band, ...style }}>{message}</div>;
}
