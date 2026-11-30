// Accent colours (people, meal days, workouts) come from data, not the theme:
// arbitrary hexes picked for identity. As text they still have to clear AA
// against whichever surface the current theme paints behind them, so these
// helpers nudge a colour toward the theme's text direction only as far as it
// needs to go.

const WHITE = [255, 255, 255];

// The surface an accent is checked against comes from the tokens, not a copy of
// them: --bg in light (pills and badges sit on that wash, not pure white) and
// --surface2 in dark (the darkest nested card an accent can land on). A theme
// tweak in index.css therefore moves this check with it.
function defaultSurface(isDark) {
  return tokenRgb(isDark ? '--surface2' : '--bg');
}

const cache = new Map();

// Accents can be theme tokens as well as data hexes (`var(--green)` for the
// Homeschool day columns). Resolve those against the live root so the same
// contrast maths applies instead of passing them through untouched.
function resolveToken(value) {
  const match = /^var\((--[\w-]+)\)$/.exec(value.trim());
  if (!match) return value;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(match[1]).trim();
  return /^#[0-9a-f]{3,8}$/i.test(raw) ? raw : value;
}

function parseHex(hex) {
  if (typeof hex !== 'string' || hex[0] !== '#') return null;
  const body = hex.slice(1);
  if (body.length === 3) return body.split('').map(c => parseInt(c + c, 16));
  if (body.length === 6) return [body.slice(0, 2), body.slice(2, 4), body.slice(4, 6)].map(c => parseInt(c, 16));
  return null;
}

function toHex(rgb) {
  return '#' + rgb.map(c => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')).join('');
}

function luminance(rgb) {
  const [r, g, b] = rgb.map(v => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// Read a hex theme token from the root element (the values in index.css), so
// callers can build a surface from the same CSS the page paints with.
export function tokenRgb(name) {
  if (typeof document === 'undefined') return null;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return parseHex(raw);
}

// A percentage custom property ("22%") as a 0-1 fraction, for callers that
// have to reproduce a color-mix share the CSS paints with.
export function tokenPercent(name) {
  if (typeof document === 'undefined') return null;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const match = /^([\d.]+)%$/.exec(raw);
  return match ? Number(match[1]) / 100 : null;
}

// Linear mix of two colours, matching how color-mix(in srgb, a p%, b) resolves:
// result = a * p + b * (1 - p).
export function mixRgb(a, b, shareOfA) {
  return a.map((c, i) => c + (b[i] - c) * shareOfA);
}

export function contrastRatio(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// The colour to use for accent text on the theme's surface. Passes through
// anything that isn't a plain hex (CSS variables, named colours). `tint` is
// the alpha of the accent wash painted behind the text (the codebase uses
// `color + '14'` style washes), so the check uses the real background.
// `surface` overrides the assumed background for callers whose accents sit on
// something darker than the page/card (calendar cells under an event wash).
export function accentText(hex, isDark, min = 4.5, tint = 0, surface) {
  const base = surface || defaultSurface(isDark);
  // No tokens to read (non-browser context): leave the colour as the data gave
  // it rather than adjusting against a guessed surface.
  if (!base) return hex;
  const key = `${hex}|${isDark ? 'd' : 'l'}|${min}|${tint}|${base.join(',')}`;
  if (cache.has(key)) return cache.get(key);

  const rgb = parseHex(resolveToken(hex));
  if (!rgb) return hex;

  const bg = tint ? base.map((c, i) => c + (rgb[i] - c) * tint) : base;
  const towards = isDark ? WHITE : [0, 0, 0];
  let result = hex;

  if (contrastRatio(rgb, bg) < min) {
    // Walk toward black (light theme) or white (dark theme) in small steps so
    // the hue survives as much as possible.
    for (let t = 0.05; t <= 1.0001; t += 0.05) {
      const mixed = rgb.map((c, i) => c + (towards[i] - c) * t);
      if (contrastRatio(mixed, bg) >= min) {
        result = toHex(mixed);
        break;
      }
      result = toHex(mixed);
    }
  }

  cache.set(key, result);
  return result;
}

// The colour to use for text drawn on a solid accent fill (badges, pills).
export function onAccent(hex) {
  const rgb = parseHex(resolveToken(hex));
  if (!rgb) return '#ffffff';
  if (contrastRatio(WHITE, rgb) >= 4.5) return '#ffffff';
  // --ink-on-fill, not --on-accent: the fill comes from data and doesn't change
  // with the theme, so its fallback ink must not either.
  const ink = tokenRgb('--ink-on-fill');
  if (ink && contrastRatio(ink, rgb) >= 4.5) return toHex(ink);
  return '#ffffff';
}
