// Sizes are authored at the px values the layout was drawn at (an 18px root)
// and expressed in rem so they follow the root scale in index.css when the
// dashboard runs on a wall display.
//
// Numbers are px counts — rem(14), rem(8). Strings are CSS values that may
// contain px — rem('10px 12px') for a padding shorthand — so type and spacing
// share one scale instead of two conventions.
const BASE_PX = 18;

const toRem = px => `${Math.round((px / BASE_PX) * 1000) / 1000}rem`;

export function rem(value) {
  if (typeof value === 'number') return toRem(value);
  return value.replace(/(-?\d*\.?\d+)px/g, (_, n) => toRem(parseFloat(n)));
}

// The inverse, for measured pixel values that feed a rem-authored size — a
// dragged panel divider arrives in real px but must be stored in design px so
// rem() renders it back at the width the user dragged.
export function toDesignPx(realPx) {
  const root = parseFloat(getComputedStyle(document.documentElement).fontSize) || BASE_PX;
  return (realPx * BASE_PX) / root;
}

// Design px -> real px at the current root, for layout math that mixes measured
// sizes with authored ones (a calendar row is measured; its event bars are not).
export function scalePx(designPx) {
  const root = parseFloat(getComputedStyle(document.documentElement).fontSize) || BASE_PX;
  return (designPx * root) / BASE_PX;
}
