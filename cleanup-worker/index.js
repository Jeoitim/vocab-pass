import { HOUR, integer, retention } from '../lib/policy.mjs';

export async function cleanup(env, now = Date.now()) {
  const { days, touch } = retention(env);
  const size = integer(env, 'CLEANUP_BATCH_SIZE', 100, 500);
  const batches = integer(env, 'CLEANUP_MAX_BATCHES', 3, 10);
  const dryRun = env.CLEANUP_DRY_RUN !== 'false';
  const cutoff = now - days * 24 * HOUR - touch;
  const candidates = 'SELECT rowid FROM progress INDEXED BY progress_access ' +
    'WHERE last_accessed_at < ? ORDER BY last_accessed_at LIMIT ?';
  if (dryRun) {
    const row = await env.DB.prepare('SELECT count(*) AS n FROM (' + candidates + ')')
      .bind(cutoff, size * batches).first();
    return { dryRun, count: row.n };
  }
  let count = 0;
  for (let i = 0; i < batches; i++) {
    // 选取与复查在同一写语句内完成，不向 Worker 传输凭证或进度。
    const result = await env.DB.prepare(
      'DELETE FROM progress WHERE rowid IN (' + candidates + ') AND last_accessed_at < ?'
    ).bind(cutoff, size, cutoff).run();
    count += result.meta.changes;
    if (result.meta.changes < size) break;
  }
  await env.DB.prepare('DELETE FROM sync_creations WHERE rowid IN ' +
    '(SELECT rowid FROM sync_creations WHERE created_at <= ? ORDER BY created_at LIMIT ?)')
    .bind(now - HOUR, size * batches).run();
  return { dryRun, count };
}

export default {
  async scheduled(event, env) {
    const start = Date.now();
    try {
      console.log({ ...await cleanup(env), ms: Date.now() - start });
    } catch {
      console.error({ error: 'CLEANUP_FAILED', ms: Date.now() - start });
      throw new Error('CLEANUP_FAILED');
    }
  }
};
