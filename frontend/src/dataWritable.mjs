// /api/health answers with dataWritable: false when its shared probe cannot
// write in ./data. Only that explicit answer raises the wall warning: an older
// backend sends no field, and a poll that fails must keep the last answer
// instead of claiming the folder broke.
export function dataWritableFrom(health) {
  return typeof health?.dataWritable === 'boolean' ? health.dataWritable : null;
}

export async function pollDataWritable(getHealth, previous = true) {
  try {
    const next = dataWritableFrom(await getHealth());
    return next === null ? previous : next;
  } catch {
    return previous;
  }
}
