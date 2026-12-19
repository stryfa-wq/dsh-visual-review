export function skip(reason, message, extra = {}) {
  return { status: 'skipped', reason, message, ...extra }
}
