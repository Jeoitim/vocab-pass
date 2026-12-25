import { HOUR, integer, retention } from '../../lib/policy.mjs';
import { readBytes } from '../../lib/body.mjs';
import { validProgress } from '../../lib/progress.mjs';

const encoder = new TextEncoder();
const hex = buf => Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
const digest = async value => hex(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
const version = raw => Number(/^(?:W\/)?"?v?(\d+)"?$/i.exec(raw || '')?.[1] ?? -1);

function policy(env) {
  return {
    ...retention(env),
    max: integer(env, 'MAX_SYNC_RECORDS', 300),
    bytes: integer(env, 'MAX_PAYLOAD_BYTES', 524288, 1900000),
    hourly: integer(env, 'MAX_CREATIONS_PER_HOUR', 5),
    challenge: env.TURNSTILE_ENABLED !== 'false'
  };
}

async function verify(request, env, uid, token, ip) {
  if (!env.TURNSTILE_SECRET || !env.TURNSTILE_SITE_KEY) return 'SYNC_CONFIG_ERROR';
  if (typeof token !== 'string' || !token || token.length > 2048) return 'TURNSTILE_REQUIRED';
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', signal: AbortSignal.timeout(8000),
      body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token, remoteip: ip })
    });
    if (!res.ok) return 'TURNSTILE_UNAVAILABLE';
    const data = await res.json();
    const codes = data['error-codes'] || [];
    if (codes.includes('timeout-or-duplicate')) return 'TURNSTILE_EXPIRED';
    if (codes.includes('internal-error')) return 'TURNSTILE_UNAVAILABLE';
    if (codes.includes('invalid-input-secret')) return 'SYNC_CONFIG_ERROR';
    if (data.success !== true || data.hostname !== new URL(request.url).hostname ||
        data.action !== 'sync_create' || data.cdata !== await digest('create:' + uid)) return 'TURNSTILE_INVALID';
  } catch {
    return 'TURNSTILE_UNAVAILABLE';
  }
}

async function conflict(db, uid, reply) {
  const row = await db.prepare('SELECT ver, payload, updated_at FROM progress WHERE uid = ?').bind(uid).first();
  return row ? reply(409, { error: 'SYNC_CONFLICT', ...row }) : reply(404, { error: 'SYNC_NOT_FOUND', ver: 0 });
}

async function create(request, env, cfg, uid, payload, token, reply) {
  const db = env.DB;
  const ip = request.headers.get('CF-Connecting-IP');
  if (!ip || !env.SYNC_IP_SECRET) return reply(503, { error: 'SYNC_CONFIG_ERROR' });
  if (cfg.challenge) {
    const error = await verify(request, env, uid, token, ip);
    if (error) return reply(['TURNSTILE_UNAVAILABLE','SYNC_CONFIG_ERROR'].includes(error) ? 503 : 403, { error });
  }
  const key = await crypto.subtle.importKey('raw', encoder.encode(env.SYNC_IP_SECRET),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const source = hex(await crypto.subtle.sign('HMAC', key, encoder.encode(ip)));
  const proof = cfg.challenge ? await digest(token) : crypto.randomUUID();
  const nonce = crypto.randomUUID();
  const now = Date.now();
  // D1 batch 串行事务。仅本次通过全部检查才会有匹配的 nonce，第二条失败则整体回滚。
  // 容量与限流参数直接绑定在写语句，库中不保存第二份配置。
  const [event] = await db.batch([
    db.prepare(`INSERT INTO sync_creations (proof, nonce, source, created_at)
      SELECT ?, ?, ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM progress WHERE uid = ?)
        AND (SELECT count(*) FROM sync_creations WHERE source = ? AND created_at > ?) < ?
        AND (SELECT count(*) FROM progress) < ?
      ON CONFLICT(proof) DO NOTHING`)
      .bind(proof, nonce, source, now, uid, source, now - HOUR, cfg.hourly, cfg.max),
    db.prepare(`INSERT INTO progress (uid, ver, payload, updated_at, last_accessed_at)
      SELECT ?, 1, ?, ?, ? WHERE EXISTS
      (SELECT 1 FROM sync_creations WHERE proof = ? AND nonce = ?)`)
      .bind(uid, payload, now, now, proof, nonce),
    db.prepare(`DELETE FROM sync_creations WHERE rowid IN
      (SELECT rowid FROM sync_creations WHERE created_at <= ? ORDER BY created_at LIMIT 10)`).bind(now - HOUR)
  ]);
  if (event.meta.changes) return reply(200, { ok: true, ver: 1, updated_at: now });
  // 仅失败时诊断原因，不参与准入决策。
  const reason = await db.prepare(`SELECT
    EXISTS(SELECT 1 FROM progress WHERE uid = ?) AS present,
    EXISTS(SELECT 1 FROM sync_creations WHERE proof = ?) AS replay,
    (SELECT created_at FROM sync_creations WHERE source = ? AND created_at > ?
      ORDER BY created_at DESC LIMIT 1 OFFSET ?) AS limited`)
    .bind(uid, proof, source, now - HOUR, cfg.hourly - 1).first();
  if (reason.present) return conflict(db, uid, reply);
  if (reason.replay) return reply(403, { error: 'TURNSTILE_EXPIRED' });
  if (reason.limited != null) return reply(429, { error: 'SYNC_CREATE_RATE_LIMIT' },
    { 'Retry-After': String(Math.max(1, Math.ceil((reason.limited + HOUR - now) / 1000))) });
  return reply(507, { error: 'SYNC_CAPACITY_FULL' });
}

async function get(request, db, cfg, uid, reply) {
  // 在同一快照判断版本，304 不从 D1 传回大字段。
  const match = version(request.headers.get('If-None-Match'));
  const row = await db.prepare(`SELECT ver, updated_at, last_accessed_at,
    CASE WHEN ver != ? THEN payload END AS payload FROM progress WHERE uid = ?`).bind(match, uid).first();
  if (!row) return reply(404, { error: 'SYNC_NOT_FOUND', ver: 0 });
  const now = Date.now();
  if (row.last_accessed_at == null || row.last_accessed_at <= now - cfg.touch) {
    const result = await db.prepare(`UPDATE progress SET last_accessed_at = ? WHERE uid = ?
      AND (last_accessed_at IS NULL OR last_accessed_at <= ?)`).bind(now, uid, now - cfg.touch).run();
    if (!result.meta.changes) {
      // 并发访问已刷新，或记录刚被收回。
      const current = await db.prepare('SELECT ver FROM progress WHERE uid = ?').bind(uid).first();
      if (!current) return reply(404, { error: 'SYNC_NOT_FOUND', ver: 0 });
    }
  }
  const { ver, payload, updated_at } = row;
  return reply(ver === match ? 304 : 200, { ver, payload, updated_at });
}

export async function onRequest({ request, env }) {
  const headers = {
    'Access-Control-Allow-Origin': env.SYNC_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'GET, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Sync-Uid, X-Sync-Create, If-None-Match, If-Match',
    'Access-Control-Expose-Headers': 'ETag, Retry-After',
    'Access-Control-Max-Age': '86400',
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
  };
  function reply(status, data, extra) {
    if (data?.ver) headers.ETag = '"v' + data.ver + '"';
    return new Response(status === 304 || !data ? null : JSON.stringify(data),
      { status, headers: { ...headers, ...extra } });
  }
  const method = request.method;
  if (method === 'OPTIONS') return reply(204);
  if (!['GET','PUT','DELETE'].includes(method)) return reply(405, { error: 'METHOD_NOT_ALLOWED' });
  const db = env.DB;
  let cfg;
  try { cfg = policy(env); } catch { return reply(503, { error: 'SYNC_CONFIG_ERROR' }); }
  if (!db) return reply(503, { error: 'SYNC_CONFIG_ERROR' });
  try {
    if (method === 'GET' && new URL(request.url).searchParams.has('capacity')) {
      const { used } = await db.prepare('SELECT COUNT(*) AS used FROM progress').first();
      return reply(200, { used, total: cfg.max, available: used < cfg.max, retentionDays: cfg.days,
        turnstile: cfg.challenge, siteKey: cfg.challenge ? env.TURNSTILE_SITE_KEY || '' : '' });
    }
    const uid = (request.headers.get('X-Sync-Uid') || '').toLowerCase();
    if (!/^[a-f0-9]{32,64}$/.test(uid)) return reply(400, { error: 'INVALID_UID' });
    if (method === 'GET') return await get(request, db, cfg, uid, reply);

    // 允许 JSON 字符串二次转义和验证字段，实际存储仍按独立的 UTF-8 上限校验。
    const bytes = await readBytes(request, method === 'DELETE' ? 8192 : 2 * cfg.bytes + 4096);
    if (!bytes) return reply(413, { error: 'BODY_TOO_LARGE' });
    let body, payload;
    try {
      body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      if (method === 'PUT') {
        payload = typeof body.payload === 'string' ? body.payload : JSON.stringify(body.payload);
        if (encoder.encode(payload).length > cfg.bytes) return reply(413, { error: 'PAYLOAD_TOO_LARGE' });
        if (!validProgress(JSON.parse(payload))) return reply(400, { error: 'INVALID_PROGRESS' });
      }
    } catch {
      return reply(400, { error: 'INVALID_BODY' });
    }

    if (method === 'DELETE') {
      // 仅知道读写用的摘要不足以删除。同步码只在用户确认删除时经 HTTPS 传来。
      const lang = body?.lang || 'en';
      const ns = lang === 'en' ? 'vocabpass:v1:' : 'vocabpass:v1:' + lang + ':';
      if (!/^[a-zA-Z-]{2,20}$/.test(lang) || typeof body?.key !== 'string' || !body.key.trim() ||
          await digest(ns + body.key.trim()) !== uid) return reply(403, { error: 'DELETE_DENIED' });
      await db.prepare('DELETE FROM progress WHERE uid = ?').bind(uid).run();
      return reply(204);
    }

    const match = request.headers.get('If-Match');
    const ver = version(match);
    if (request.headers.get('X-Sync-Create') === '1' && ver === 0) {
      return await create(request, env, cfg, uid, payload, body.token, reply);
    }
    // 普通 PUT（包括旧版强制覆盖）永不创建。版本判断和递增只需一次写语句。
    const now = Date.now();
    const row = await db.prepare(`UPDATE progress SET ver = ver + 1, payload = ?, updated_at = ?,
      last_accessed_at = MAX(COALESCE(last_accessed_at, 0), ?)
      WHERE uid = ? AND (ver = ? OR ? = 1) RETURNING ver, updated_at`)
      .bind(payload, now, now, uid, ver, match === '*' ? 1 : 0).first();
    return row ? reply(200, { ok: true, ...row }) : await conflict(db, uid, reply);
  } catch {
    return reply(503, { error: 'SYNC_DB_ERROR' });
  }
}
