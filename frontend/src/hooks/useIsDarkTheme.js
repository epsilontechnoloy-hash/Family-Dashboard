import { useEffect, useState } from 'react';

// The theme itself is applied as a data-theme attribute by App's day/night
// hook, which lands after render. Components that paint data-driven accent
// colours need to know which theme is live, so this watches the attribute
// rather than re-deriving day/night (and refetching sunrise/sunset) per render.
let current = typeof document !== 'undefined'
  ? document.documentElement.getAttribute('data-theme') === 'dark'
  : false;
const listeners = new Set();

if (typeof document !== 'undefined') {
  new MutationObserver(() => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark';
    if (next === current) return;
    current = next;
    listeners.forEach(fn => fn(next));
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}

export function useIsDarkTheme() {
  const [isDark, setIsDark] = useState(current);
  useEffect(() => {
    listeners.add(setIsDark);
    setIsDark(current);
    return () => { listeners.delete(setIsDark); };
  }, []);
  return isDark;
}
