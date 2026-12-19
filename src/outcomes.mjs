export function skip(reason, message, extra = {}) {
  return { status: 'skipped', reason, message, retryable: false, ...extra }
}
