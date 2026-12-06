// Per-event colours from Google Calendar.
//
// An event can carry a `colorId` ("1" … "11", Lavender … Tomato) that overrides
// its calendar's own colour — the colours a family picks event by event. Google
// only publishes those hexes at runtime (the API's colors.get endpoint), so the
// palette is read once and kept for the process: it is global to Google, not per
// account, and only changes when Google says it has.

let cachedPalette = null;

function paletteFromColors(data) {
  const palette = new Map();
  for (const [id, def] of Object.entries((data && data.event) || {})) {
    if (def && def.background) palette.set(String(id), def.background);
  }
  return palette;
}

async function loadEventPalette(calendarApi) {
  if (cachedPalette && cachedPalette.size > 0) return cachedPalette;
  const { data } = await calendarApi.colors.get();
  const palette = paletteFromColors(data);
  // An empty answer means something unexpected rather than "no colours", so it
  // is not cached and the next refresh can try again.
  if (palette.size > 0) cachedPalette = palette;
  return palette;
}

// The colour the event itself asks for, else the calendar's. Unknown ids (or a
// palette that couldn't be read) fall back rather than inventing a colour.
function eventColor(event, palette, fallback) {
  const id = event && event.colorId !== undefined && event.colorId !== null ? String(event.colorId) : '';
  if (id && palette && palette.has(id)) return palette.get(id);
  return fallback;
}

module.exports = { paletteFromColors, loadEventPalette, eventColor };
