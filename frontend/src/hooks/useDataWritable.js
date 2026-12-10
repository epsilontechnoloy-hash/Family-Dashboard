import { useEffect, useState } from 'react';
import { api } from '../api';
import { pollDataWritable } from '../dataWritable.mjs';

const CHECK_INTERVAL_MS = 30 * 1000;

// The save warning belongs on every tab, not only where it was noticed, so it
// is polled here and shown once by the app shell. A failed request keeps the
// last answer; only an explicit `dataWritable: false` raises the warning.
export function useDataWritable() {
  const [writable, setWritable] = useState(true);

  useEffect(() => {
    let alive = true;
    let inFlight = false;
    let last = true;

    const check = () => {
      if (inFlight) return;
      inFlight = true;
      pollDataWritable(() => api.health(), last)
        .then(next => {
          last = next;
          if (alive) setWritable(next);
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

  return writable;
}
