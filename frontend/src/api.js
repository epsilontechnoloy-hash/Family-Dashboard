import { failureMessage } from './utils/failureMessage.mjs';

const BASE = '/api';

// The unlock token from a correct grown-up PIN. It lives in this page only — a
// reload asks for the PIN again — and a PIN change drops it.
let grownUpToken = null;

function grownUpHeaders(headers = {}) {
  return grownUpToken ? { ...headers, 'X-Grown-Up-Token': grownUpToken } : headers;
}

function rememberGrownUpUnlock(res) {
  grownUpToken = res && res.token ? res.token : null;
  return res;
}

let grownUpExpiredHandler = null;

// A save refused because the unlock ran out must bring the PIN prompt back,
// not just leave its error behind.
function noteGrownUpResult(res) {
  if (res.status !== 401) return;
  grownUpToken = null;
  if (grownUpExpiredHandler) grownUpExpiredHandler();
}

async function get(path) {
  const r = await fetch(BASE + path, { headers: grownUpHeaders() });
  noteGrownUpResult(r);
  if (!r.ok) {
    const body = await r.json().catch(() => ({}));
    throw new Error(body.error || `GET ${path} failed: ${r.status}`);
  }
  return r.json();
}

async function post(path, body) {
  const r = await fetch(BASE + path, {
    method: 'POST',
    headers: grownUpHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  noteGrownUpResult(r);
  if (!r.ok) {
    const errBody = await r.json().catch(() => ({}));
    // Answering a request can come back as a 409 when the request already left
    // the queue, which the board has to refetch instead of just showing the
    // message. Keep the status so the caller can tell that apart from a bad PIN.
    // The board shows err.message, so a failure reads as a sentence even when
    // the server sends no copy of its own; the request and status stay in the
    // console for whoever is looking there. Keep the status so the caller can
    // tell a request that left the queue (409) from a bad PIN.
    console.error(`POST ${path} failed: ${r.status}`, errBody);
    const err = new Error(errBody.error || failureMessage(r.status));
    err.status = r.status;
    throw err;
  }
  return r.json();
}

async function del(path) {
  const r = await fetch(BASE + path, { method: 'DELETE', headers: grownUpHeaders() });
  noteGrownUpResult(r);
  if (!r.ok) throw new Error(`DELETE ${path} failed: ${r.status}`);
  return r.json();
}

export const api = {
  events: (year, month) => get(`/events?year=${year}&month=${month}`),
  weather: () => get('/weather'),
  geocodeLocation: (q) => get(`/weather/geocode?q=${encodeURIComponent(q)}`),
  getWeatherLocation: () => get('/settings/weather-location'),
  saveWeatherLocation: (lat, lon, label) => post('/settings/weather-location', { lat, lon, label }),
  tides: () => get('/tides'),
  chores: () => get('/chores'),
  toggleChore: (personId, choreId, period) => post('/chores/toggle', { personId, choreId, period }),
  addChore: (personId, name, emoji, reset, periods) => post('/chores/add', { personId, name, emoji, reset, periods }),
  editChore: (personId, choreId, patch) => post('/chores/edit', { personId, choreId, ...patch }),
  reorderChores: (personId, choreIds) => post('/chores/reorder', { personId, choreIds }),
  setPersonHidden: (personId, hidden) => post('/chores/set-person-hidden', { personId, hidden }),
  deleteChore: (personId, choreId) => del(`/chores/${personId}/${choreId}`),
  setRewardGoal: (personId, rewardName, rewardStars) => post('/chores/set-reward', { personId, rewardName, rewardStars }),
  setChoreStars: (personId, choreId, stars) => post('/chores/set-stars', { personId, choreId, stars }),
  randomizeChores: () => post('/chores/randomize', {}),
  adjustStars: (personId, amount) => post('/chores/adjust-stars', { personId, amount }),
  upForGrabsChores: () => get('/chores/up-for-grabs'),
  addUpForGrabsChore: (name, emoji, stars, reset) => post('/chores/up-for-grabs/add', { name, emoji, stars, reset }),
  editUpForGrabsChore: (choreId, patch) => post('/chores/up-for-grabs/edit', { choreId, ...patch }),
  reorderUpForGrabsChores: (choreIds) => post('/chores/up-for-grabs/reorder', { choreIds }),
  claimUpForGrabs: (choreId, personId) => post('/chores/up-for-grabs/claim', { choreId, personId }),
  unclaimUpForGrabs: (choreId) => post('/chores/up-for-grabs/unclaim', { choreId }),
  resetUpForGrabs: () => post('/chores/up-for-grabs/reset'),
  deleteUpForGrabsChore: (choreId) => del(`/chores/up-for-grabs/${choreId}`),
  setUpForGrabsStars: (choreId, stars) => post('/chores/up-for-grabs/set-stars', { choreId, stars }),
  redeemReward: (personId, rewardId) => post('/chores/redeem', { personId, rewardId }),
  undoRedeemReward: (personId, redemptionId) => post('/chores/redeem/undo', { personId, redemptionId }),
  approveRedemption: (personId, requestId, pin) => post('/chores/redeem/approve', { personId, requestId, pin }),
  denyRedemption: (personId, requestId, pin) => post('/chores/redeem/deny', { personId, requestId, pin }),
  cancelRedemption: (personId, requestId) => post('/chores/redeem/cancel', { personId, requestId }),
  dismissRewardNotice: (personId, noticeId) => post('/chores/rewards/notice-dismiss', { personId, noticeId }),
  onGrownUpExpired: (handler) => { grownUpExpiredHandler = handler; },
  grownUpToken: () => grownUpToken,
  reportGrownUpStatus: (status) => noteGrownUpResult({ status }),
  getGrownUpPin: () => get('/settings/grown-up-pin'),
  setGrownUpPin: (pin, currentPin) => post('/settings/grown-up-pin', { pin, currentPin }).then(rememberGrownUpUnlock),
  verifyGrownUpPin: (pin) => post('/settings/grown-up-pin/verify', { pin }).then(rememberGrownUpUnlock),
  saveGrownUpRecovery: (pin, code) => post('/settings/grown-up-pin/recovery', { pin, code }),
  recoverGrownUpPin: (code, pin) => post('/settings/grown-up-pin/recover', { code, pin }).then(rememberGrownUpUnlock),
  addReward: (personId, name, starsRequired, emoji, needsApproval) => post('/chores/rewards/add', { personId, name, starsRequired, emoji, needsApproval }),
  setRewardNeedsApproval: (personId, rewardId, needsApproval) => post('/chores/rewards/needs-approval', { personId, rewardId, needsApproval }),
  updateRewardEmoji: (personId, rewardId, emoji) => post('/chores/rewards/emoji', { personId, rewardId, emoji }),
  deleteReward: (personId, rewardId) => del(`/chores/rewards/${personId}/${rewardId}`),
  meals: (start, end) => get(start && end ? `/meals?start=${start}&end=${end}` : '/meals'),
  updateMeal: (date, meals) => post('/meals/update', { date, meals }),
  rateWeeklyMeal: (date, mealName, stars, note, personId) => post('/meals/rate-weekly', { date, mealName, stars, note, personId }),
  schedule: () => get('/schedule'),
  addScheduleSlot: (slot) => post('/schedule/add', slot),
  deleteScheduleSlot: (index) => post('/schedule/delete', { index }),
  reorderSchedule: (slots) => post('/schedule/reorder', { slots }),
  calendars: () => get('/calendars'),
  addCalendar: (source) => post('/calendars', source),
  updateCalendar: (id, patch) => post(`/calendars/${id}`, patch),
  deleteCalendar: (id) => del(`/calendars/${id}`),
  refreshCalendars: () => post('/calendars/refresh'),
  calendarChips: () => get('/calendar-chips'),
  icsFeeds: () => get('/ics-feeds'),
  addIcsFeed: (name, url, color) => post('/ics-feeds', { name, url, color }),
  updateIcsFeed: (id, patch) => post(`/ics-feeds/${id}`, patch),
  deleteIcsFeed: (id) => del(`/ics-feeds/${id}`),
  refreshIcsFeeds: () => post('/ics-feeds/refresh'),
  searchRecipes: (q) => get(`/recipes/search?q=${encodeURIComponent(q)}`),
  scrapeRecipe: (url) => get(`/recipes/scrape?url=${encodeURIComponent(url)}`),
  getRecipeDetails: (id) => get(`/recipes/${encodeURIComponent(id)}/details`),
  getMealieRecipeDetails: (slug) => get(`/recipes/mealie/${encodeURIComponent(slug)}/details`),
  getMealieSettings: () => get('/mealie/settings'),
  saveMealieSettings: (url, apiToken) => post('/mealie/settings', { url, apiToken }),
  getSpoonacularSettings: () => get('/spoonacular/settings'),
  saveSpoonacularSettings: (apiKey) => post('/spoonacular/settings', { apiKey }),
  getMealLibrary: () => get('/meal-library'),
  saveMealToLibrary: (meal) => post('/meal-library/save', meal),
  rateMeal: (mealName, stars, note, date, personId) => post('/meal-library/rate', { mealName, stars, note, date, personId }),
  deleteMealFromLibrary: (name) => del(`/meal-library/${encodeURIComponent(name)}`),
  getMealNotes: (name) => get(`/meal-library/${encodeURIComponent(name)}/notes`),
  getFullMeal: (name) => get(`/meal-library/${encodeURIComponent(name)}/full`),
  getShoppingList: () => get('/shopping-list'),
  addToShoppingList: (ingredients, mealSource) => post('/shopping-list/add', { ingredients, mealSource }),
  toggleShoppingItem: (id) => post('/shopping-list/toggle', { id }),
  clearCheckedItems: () => post('/shopping-list/clear'),
  people: () => get('/people'),
  updatePerson: (id, name, color, type) => post('/people/update', { id, name, color, type }),
  addPerson: (name, type, color) => post('/people/add', { name, type, color }),
  uploadPersonPhoto: async (id, blob) => {
    const formData = new FormData();
    formData.append('photo', blob, 'avatar.png');
    const r = await fetch(`${BASE}/people/${id}/photo`, { method: 'POST', headers: grownUpHeaders(), body: formData });
    noteGrownUpResult(r);
    if (!r.ok) {
      const body = await r.json().catch(() => ({}));
      throw new Error(body.error || `POST /people/${id}/photo failed: ${r.status}`);
    }
    return r.json();
  },
  deletePersonPhoto: (id) => del(`/people/${id}/photo`),
  tasks: () => get('/tasks'),
  addTaskList: (name, color) => post('/tasks/list/add', { name, color }),
  deleteTaskList: (listId) => post('/tasks/list/delete', { listId }),
  addTask: (listId, text) => post('/tasks/add', { listId, text }),
  toggleTask: (listId, taskId) => post('/tasks/toggle', { listId, taskId }),
  deleteTask: (listId, taskId) => post('/tasks/delete', { listId, taskId }),
  getPhotos: () => get('/photos'),
  uploadPhoto: async (formData) => {
    const r = await fetch(BASE + '/photos/upload', { method: 'POST', headers: grownUpHeaders(), body: formData });
    noteGrownUpResult(r);
    if (!r.ok) {
      const body = await r.json().catch(() => ({}));
      throw new Error(body.error || `POST /photos/upload failed: ${r.status}`);
    }
    return r.json();
  },
  deletePhoto: (filename) => del(`/photos/${encodeURIComponent(filename)}`),
  fetchPhotoFromUrl: (url) => get(`/photos/fetch-url?url=${encodeURIComponent(url)}`),
  getScreensaverSettings: () => get('/photos/settings'),
  saveScreensaverSettings: (settings) => post('/photos/settings', settings),
  getGeneralSettings: () => get('/settings/general'),
  saveGeneralSettings: (settings) => post('/settings/general', settings),
  getCountdowns: () => get('/countdowns'),
  addCountdown: (name, emoji, date, color) => post('/countdowns/add', { name, emoji, date, color }),
  deleteCountdown: (id) => del(`/countdowns/${id}`),
  updateCountdown: (id, name, emoji, date, color) => post('/countdowns/update', { id, name, emoji, date, color }),
  getRoutines: () => get('/routines'),
  addRoutine: (title, timeOfDay, people, steps) => post('/routines/add', { title, timeOfDay, people, steps }),
  deleteRoutine: (id) => del(`/routines/${id}`),
  toggleRoutineStep: (routineId, stepId) => post('/routines/toggle-step', { routineId, stepId }),
  addRoutineStep: (routineId, name) => post('/routines/add-step', { routineId, name }),
  deleteRoutineStep: (routineId, stepId) => del(`/routines/${routineId}/steps/${stepId}`),
  updateRoutine: (id, title, timeOfDay, people) => post('/routines/update', { id, title, timeOfDay, people }),
  getExerciseLibrary: () => get('/exercise-library'),
  addExercise: (name, equipment, type) => post('/exercise-library/add', { name, equipment, type }),
  updateExercise: (id, fields) => post('/exercise-library/update', { id, ...fields }),
  deleteExercise: (id) => del(`/exercise-library/${encodeURIComponent(id)}`),
  getWorkouts: (start, end) => get(start && end ? `/workouts?start=${start}&end=${end}` : '/workouts'),
  addWorkoutExercise: (date, personId, exerciseId, fields) => post('/workouts/add-exercise', { date, personId, exerciseId, ...fields }),
  toggleWorkoutExercise: (date, personId, entryId) => post('/workouts/toggle', { date, personId, entryId }),
  deleteWorkoutExercise: (date, personId, entryId) => del(`/workouts/${date}/${personId}/${encodeURIComponent(entryId)}`),
  getHomeschool: (start, end) => get(start && end ? `/homeschool?start=${start}&end=${end}` : '/homeschool'),
  updateHomeschoolTheme: (day, theme) => post('/homeschool/theme', { day, theme }),
  addHomeschoolActivity: (personId, date, title, type, time, url) => post('/homeschool/activity/add', { personId, date, title, type, time, url }),
  toggleHomeschoolActivity: (personId, date, activityId) => post('/homeschool/activity/toggle', { personId, date, activityId }),
  deleteHomeschoolActivity: (personId, date, activityId) => del(`/homeschool/activity/${personId}/${date}/${activityId}`),
  saveHomeschoolTemplateDay: (personId, date) => post('/homeschool/template/save-day', { personId, date }),
  clearHomeschoolTemplateDay: (personId, day) => post('/homeschool/template/clear-day', { personId, day }),
  saveHomeschoolTemplateWeek: (personId, weekStart) => post('/homeschool/template/save-week', { personId, weekStart }),
  applyHomeschoolTemplate: (personId, weekStart, mode) => post('/homeschool/template/apply', { personId, weekStart, mode }),
  applyHomeschoolTemplateAll: (weekStart, mode) => post('/homeschool/template/apply-all', { weekStart, mode }),
  getReminders: () => get('/reminders'),
  getActiveReminders: () => get('/reminders/active'),
  addReminder: (message, dayOfWeek, recurrence, startDate, displayHours) => post('/reminders/add', { message, dayOfWeek, recurrence, startDate, displayHours }),
  updateReminder: (id, message, dayOfWeek, recurrence, startDate, displayHours) => post('/reminders/update', { id, message, dayOfWeek, recurrence, startDate, displayHours }),
  deleteReminder: (id) => del(`/reminders/${id}`),
  startGoogleAuth: () => { window.location.href = '/api/auth/google/start'; },
  getGoogleOAuthConfig: () => get('/google-oauth-config'),
  saveGoogleOAuthConfig: (clientId, clientSecret, redirectUri) => post('/google-oauth-config', { clientId, clientSecret, redirectUri }),
  getGoogleAccounts: () => get('/auth/google/accounts'),
  disconnectGoogleAccount: (id) => del(`/auth/google/accounts/${id}`),
  getGoogleCalendars: (accountId) => get(`/google-events/calendars?accountId=${encodeURIComponent(accountId)}`),
  saveGoogleCalendars: (accountId, calendars) => post('/google-events/calendars', { accountId, calendars }),
  createGoogleEvent: (accountId, calendarId, title, startDateTime, endDateTime, allDay, recurrence, description, location) =>
    post('/google-events/create', { accountId, calendarId, title, startDateTime, endDateTime, allDay, recurrence, description, location }),
  updateGoogleEvent: (accountId, calendarId, eventId, title, startDateTime, endDateTime, allDay, description, location) =>
    post('/google-events/update', { accountId, calendarId, eventId, title, startDateTime, endDateTime, allDay, description, location }),
  deleteGoogleEvent: (accountId, calendarId, eventId) =>
    del(`/google-events/${encodeURIComponent(accountId)}/${encodeURIComponent(calendarId)}/${encodeURIComponent(eventId)}`),
};
