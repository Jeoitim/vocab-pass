export const HOUR = 3600000;

export function integer(env, key, fallback, max = 1000000) {
  const raw = env[key] ?? fallback;
  if (!/^[1-9]\d*$/.test(String(raw)) || Number(raw) > max) throw new Error('Invalid configuration');
  return Number(raw);
}

export function retention(env) {
  return {
    days: integer(env, 'SYNC_RETENTION_DAYS', 365, 36500),
    touch: integer(env, 'ACCESS_TOUCH_INTERVAL_HOURS', 24, 168) * HOUR
  };
}
