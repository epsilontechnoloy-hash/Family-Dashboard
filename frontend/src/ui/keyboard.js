// Enter/Space on a focused element should do what a click does. Rows across the
// dashboard are divs acting as buttons or checkboxes, so they all need the same
// keyboard equivalent: Enter or Space, with Space not scrolling the page.
export function onActivateKey(e, activate) {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault();
  activate();
}
