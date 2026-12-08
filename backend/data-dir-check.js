const fs = require('fs');
const path = require('path');

// The one probe behind both the boot check and /api/health. It returns the
// error instead of logging, so a health poll on a broken mount cannot flood
// the log; the boot check below is what announces the problem.
function probeDataDir(dir, { fsModule = fs } = {}) {
  const probe = path.join(dir, `.write-check-${process.pid}`);
  try {
    fsModule.mkdirSync(dir, { recursive: true });
    fsModule.writeFileSync(probe, 'ok');
    fsModule.unlinkSync(probe);
    return { writable: true };
  } catch (err) {
    try { fsModule.unlinkSync(probe); } catch { /* the write failed, so there is nothing to remove */ }
    return { writable: false, error: err };
  }
}

// Reads keep working on a read-only mount, so the app looks healthy until the
// first save. Probe once at boot and say plainly that writes will fail, instead
// of letting every checkbox turn into a bare HTTP 500.
function checkDataDirWritable(dir, { log = console, ...probeOptions } = {}) {
  const { writable, error } = probeDataDir(dir, probeOptions);
  if (writable) return true;
  log.error(`[startup] DATA FOLDER IS NOT WRITABLE: ${dir}`);
  log.error(`[startup] Write failed: ${error.message || error}`);
  log.error('[startup] The app can still read its data, but every save (chores, tasks, shopping, settings) will fail with HTTP 500.');
  log.error('[startup] Give the backend write access to this folder and remove any :ro from its Docker mount, then restart.');
  return false;
}

module.exports = { probeDataDir, checkDataDirWritable };
