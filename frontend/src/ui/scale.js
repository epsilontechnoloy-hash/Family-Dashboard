// Typography is authored at the px sizes the layout was drawn at (an 18px
// root), then expressed in rem so it follows the root scale in index.css when
// the dashboard runs on a wall display. Keeping the authored number visible —
// rem(14) rather than 0.778rem — is what keeps these style objects readable.
const BASE_PX = 18;

export function rem(px) {
  return `${Math.round((px / BASE_PX) * 1000) / 1000}rem`;
}
