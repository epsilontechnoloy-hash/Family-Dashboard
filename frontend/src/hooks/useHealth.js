import { useEffect, useState } from 'react';
import { api } from '../api';
import { healthWarnings, pollHealth } from '../healthWarnings.mjs';

const CHECK_INTERVAL_MS = 30 * 1000;

// Save, backup and disk warnings belong on every tab, not only where they were
// noticed, so /api/health is polled once here and shown by the app shell.
export function useHealth() {
  const [health, setHealth] = useState(null);

  useEffect(() => {
    let alive = true;
    let inFlight = false;

    const check = () => {
      if (inFlight) return;
      inFlight = true;
      pollHealth(() => api.health())
        .then(next => {
          if (alive && next) setHealth(next);
        })
        .finally(() => { inFlight = false; });
    };

    check();
    const id = setInterval(check, CHECK_INTERVAL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') check();
    };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      alive = false;
      clearInterval(id);
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  return healthWarnings(health);
}
