// /api/health carries three signals for the wall, which cannot see the server
// logs: whether the data folder takes a write, when the newest backup archive
// was written, and the free space on the data disk. An older backend sends
// fewer fields, and a missing field adds no warning.

export const BACKUP_OLD_HOURS = 48;
export const LOW_DISK_MB = 500;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function writableWarning(dataWritable) {
  if (dataWritable !== false) return null; // true, or an older backend with no field
  return {
    key: 'not-writable',
    lead: 'Saving is off:',
    text: 'the data folder is not writable, so changes will not be saved.',
  };
}

// A daily backup is made (and checked hourly), so 48 hours means at least one
// whole day went by without a new archive.
function backupWarning(lastBackupAt, now) {
  if (lastBackupAt === null) {
    return {
      key: 'backup-missing',
      lead: 'No backup yet:',
      text: 'the dashboard has no backup archive. Check that backups are set up.',
    };
  }
  if (typeof lastBackupAt !== 'string') return null; // older backend, no field
  const at = Date.parse(lastBackupAt);
  if (Number.isNaN(at)) return null;
  const ageMs = now - at;
  if (ageMs <= BACKUP_OLD_HOURS * HOUR_MS) return null;
  const days = Math.floor(ageMs / DAY_MS);
  return {
    key: 'backup-old',
    lead: 'Backup is old:',
    text: `the newest backup is ${days} days old. Check that backups still run.`,
  };
}

function diskWarning(diskFreeMb) {
  if (typeof diskFreeMb !== 'number' || !Number.isFinite(diskFreeMb)) return null;
  if (diskFreeMb >= LOW_DISK_MB) return null;
  return {
    key: 'disk-low',
    lead: 'Disk space is low:',
    text: `${Math.max(0, diskFreeMb)} MB is left on the data disk.`,
  };
}

export function healthWarnings(health, now = Date.now()) {
  if (!health || typeof health !== 'object') return [];
  return [
    writableWarning(health.dataWritable),
    backupWarning(health.lastBackupAt, now),
    diskWarning(health.diskFreeMb),
  ].filter(Boolean);
}

// A failed poll returns null, so the hook keeps the last health answer instead
// of raising a false alarm.
export async function pollHealth(getHealth) {
  try {
    const next = await getHealth();
    return next && typeof next === 'object' ? next : null;
  } catch {
    return null;
  }
}
