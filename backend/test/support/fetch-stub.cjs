// Preloaded with `node --require` so server.js's top-level
// `const fetch = require('node-fetch')` gets this instead. Only the services
// whose URLs are hardcoded in the routes are answered from fixtures; every
// other URL goes to the real node-fetch, so the CalDAV, .ics and photo-URL
// tests talk real HTTP to the fixture server in the test process.
const fs = require('fs');
const realFetch = require('node-fetch');

function noaaTime(hours) {
  const d = new Date(Date.now() + hours * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  // NOAA's datagetter answers with `YYYY-MM-DD HH:MM` in the requested zone;
  // the tests run with TZ=UTC, so local getters are that zone.
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(
    d.getMinutes(),
  )}`;
}

const fixtures = {
  'api.open-meteo.com': () => ({
    latitude: 40.6501,
    longitude: -73.9496,
    current: { temperature_2m: 61.5, weathercode: 3, windspeed_10m: 7.2, relative_humidity_2m: 54 },
    daily: {
      time: ['2026-03-10'],
      temperature_2m_max: [70.1],
      temperature_2m_min: [50.2],
      weathercode: [3],
      sunrise: ['2026-03-10T07:15'],
      sunset: ['2026-03-10T18:55'],
    },
  }),
  'geocoding-api.open-meteo.com': () => ({
    results: [
      { name: 'Brooklyn', admin1: 'New York', country: 'United States', latitude: 40.6501, longitude: -73.9496 },
      { name: 'Brooklyn', admin1: 'Victoria', country: 'Australia', latitude: -37.8167, longitude: 144.95 },
    ],
  }),
  'api.tidesandcurrents.noaa.gov': (url) => {
    if (url.searchParams.get('station') === '9999999') {
      return { error: { message: 'No predictions available' } };
    }
    return {
      predictions: [
        { t: noaaTime(-6), v: '4.100', type: 'H' }, // yesterday: outside the 24h window
        { t: noaaTime(2), v: '1.200', type: 'L' },
        { t: noaaTime(8), v: '4.800', type: 'H' },
      ],
    };
  },
};

function stubFetch(input, init) {
  let url;
  try {
    url = new URL(String(input));
  } catch {
    return realFetch(input, init);
  }
  const fixture = fixtures[url.hostname];
  if (!fixture) return realFetch(input, init);

  if (process.env.FETCH_STUB_LOG) {
    fs.appendFileSync(
      process.env.FETCH_STUB_LOG,
      `${JSON.stringify({ host: url.hostname, url: url.href })}\n`,
    );
  }
  const { Response } = realFetch;
  return Promise.resolve(
    new Response(JSON.stringify(fixture(url)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  );
}

const fetchPath = require.resolve('node-fetch');
require.cache[fetchPath].exports = stubFetch;
