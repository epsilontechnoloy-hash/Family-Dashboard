const fs = require('fs');
const path = require('path');

// Reads keep working on a read-only mount, so the app looks healthy until the
// first save. Probe the data folder once at boot and say plainly that writes
// will fail, instead of letting every checkbox turn into a bare HTTP 500.
function checkDataDirWritable(dir, { fsModule = fs, log = console } = {}) {
  const probe = path.join(dir, `.write-check-${process.pid}`);
  try {
    fsModule.mkdirSync(dir, { recursive: true });
    fsModule.writeFileSync(probe, 'ok');
    fsModule.unlinkSync(probe);
    return true;
  } catch (err) {
    log.error(`[startup] DATA FOLDER IS NOT WRITABLE: ${dir}`);
    log.error(`[startup] Write failed: ${err.message || err}`);
    log.error('[startup] The app can still read its data, but every save (chores, tasks, shopping, settings) will fail with HTTP 500.');
    log.error('[startup] Give the backend write access to this folder and remove any :ro from its Docker mount, then restart.');
    try { fsModule.unlinkSync(probe); } catch { /* nothing left to clean up */ }
    return false;
  }
}

module.exports = { checkDataDirWritable };
