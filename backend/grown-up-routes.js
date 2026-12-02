// The Manage settings saves that need the token a correct grown-up PIN unlock
// hands out. The routes the kid pages use — finishing a chore, redeeming,
// claiming — stay open, and with no PIN set the gate is off, exactly like the
// UI. The server tests check that every pattern here has a case, so a new save
// can't be added without one.
const GROWN_UP_ROUTES = [
  ['POST', /^\/api\/settings\/general$/],
  ['POST', /^\/api\/people\/(add|update)$/],
  ['POST', /^\/api\/people\/[^/]+\/photo$/],
  ['DELETE', /^\/api\/people\/[^/]+\/photo$/],
  ['POST', /^\/api\/chores\/(add|edit|reorder|set-person-hidden|set-stars|set-reward|randomize|adjust-stars)$/],
  ['POST', /^\/api\/chores\/rewards\/(add|emoji|needs-approval)$/],
  ['DELETE', /^\/api\/chores\/rewards\/[^/]+\/[^/]+$/],
  ['POST', /^\/api\/chores\/up-for-grabs\/(add|edit|reorder|reset|set-stars)$/],
  ['DELETE', /^\/api\/chores\/up-for-grabs\/[^/]+$/],
  ['DELETE', /^\/api\/chores\/[^/]+\/[^/]+$/],
  ['POST', /^\/api\/settings\/weather-location$/],
  ['POST', /^\/api\/photos\/settings$/],
  ['POST', /^\/api\/google-oauth-config$/],
  ['DELETE', /^\/api\/auth\/google\/accounts\/[^/]+$/],
  ['POST', /^\/api\/google-events\/calendars$/],
  ['POST', /^\/api\/calendars$/],
  // "refresh" is a read, not an :id save — the handlers rely on that too.
  ['POST', /^\/api\/calendars\/(?!refresh$)[^/]+$/],
  ['DELETE', /^\/api\/calendars\/[^/]+$/],
  ['POST', /^\/api\/ics-feeds$/],
  ['POST', /^\/api\/ics-feeds\/(?!refresh$)[^/]+$/],
  ['DELETE', /^\/api\/ics-feeds\/[^/]+$/],
  ['POST', /^\/api\/mealie\/settings$/],
  ['POST', /^\/api\/spoonacular\/settings$/],
  // The screensaver photo library is edited only from Manage.
  ['GET', /^\/api\/photos\/fetch-url$/],
  ['POST', /^\/api\/photos\/upload$/],
  ['DELETE', /^\/api\/photos\/[^/]+$/],
];

module.exports = { GROWN_UP_ROUTES };
