// Cloudflare Pages Function: D1 主力云同步接口
// 绑定变量：env.DB (Cloudflare D1)
// 可选环境变量：env.SYNC_ORIGIN (允许跨域的 Origin，默认 '*' 以支持离线单文件版)

const MAX_PAYLOAD_BYTES = 512 * 1024; // 512 KB 安全上限（覆盖全量 GRE 及多词库 FSRS 二进制同步）
const UID_RE = /^[a-f0-9]{32,64}$/i;
const textEncoder = new TextEncoder();

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '*';
  const allow = (env && env.SYNC_ORIGIN) || (origin === 'null' ? '*' : origin);
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Sync-Uid, If-None-Match, If-Match',
    'Access-Control-Expose-Headers': 'ETag',
    'Access-Control-Max-Age': '86400',
  };
}

function jsonResp(data, status, extraHeaders) {
  return new Response(JSON.stringify(data), {
    status,
    headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, extraHeaders),
  });
}

let tableReady = false;
async function ensureTable(db) {
  if (tableReady) return;
  await db.prepare(
    'CREATE TABLE IF NOT EXISTS progress (' +
    'uid TEXT PRIMARY KEY, ' +
    'ver INTEGER NOT NULL, ' +
    'payload TEXT NOT NULL, ' +
    'updated_at INTEGER NOT NULL)'
  ).run();
  tableReady = true;
}

function parseEtagVer(raw) {
  if (!raw) return null;
  const m = String(raw).trim().match(/^(?:W\/)?"?v?(\d+)"?$/i);
  return m ? parseInt(m[1], 10) : null;
}

export async function onRequest(context) {
  const { request, env } = context;
  const cors = corsHeaders(request, env);

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors });
  }

  if (!env || !env.DB) {
    return jsonResp({ error: 'D1 database binding "DB" is not configured' }, 503, cors);
  }

  const uid = (request.headers.get('X-Sync-Uid') || '').trim().toLowerCase();
  if (!UID_RE.test(uid)) {
    return jsonResp({ error: 'Invalid X-Sync-Uid header' }, 400, cors);
  }

  try {
    await ensureTable(env.DB);

    if (request.method === 'GET') {
      const row = await env.DB
        .prepare('SELECT ver, payload, updated_at FROM progress WHERE uid = ?')
        .bind(uid)
        .first();

      if (!row) {
        return jsonResp({ error: 'Not found', ver: 0 }, 404, cors);
      }

      const etag = `"v${row.ver}"`;
      const inm = parseEtagVer(request.headers.get('If-None-Match'));
      if (inm !== null && inm === row.ver) {
        return new Response(null, {
          status: 304,
          headers: Object.assign({ ETag: etag, 'Cache-Control': 'no-store' }, cors),
        });
      }

      return jsonResp(
        { ver: row.ver, payload: row.payload, updated_at: row.updated_at },
        200,
        Object.assign({ ETag: etag }, cors)
      );
    }

    if (request.method === 'PUT') {
      const bodyText = await request.text();
      if (textEncoder.encode(bodyText).byteLength > MAX_PAYLOAD_BYTES) {
        return jsonResp({ error: 'Payload too large' }, 413, cors);
      }

      let body;
      try {
        body = JSON.parse(bodyText);
      } catch (e) {
        return jsonResp({ error: 'Invalid JSON body' }, 400, cors);
      }

      const payload = typeof body.payload === 'string' ? body.payload : JSON.stringify(body.payload || {});
      if (textEncoder.encode(payload).byteLength > MAX_PAYLOAD_BYTES) {
        return jsonResp({ error: 'Payload too large' }, 413, cors);
      }

      // 拒绝新版 v3 或日语载荷写入旧版同步表
      try {
        const parsedPayload = JSON.parse(payload);
        if (parsedPayload && typeof parsedPayload === 'object' && (parsedPayload.v >= 3 || parsedPayload.lang === 'ja')) {
          return jsonResp({ error: 'Legacy sync endpoint does not accept v3 or Japanese payloads' }, 400, cors);
        }
      } catch (e) { }

      const ifMatchRaw = (request.headers.get('If-Match') || '').trim();
      const force = ifMatchRaw === '*';
      const expectedVer = force ? null : parseEtagVer(ifMatchRaw);
      const now = Date.now();

      const existing = await env.DB
        .prepare('SELECT ver, payload, updated_at FROM progress WHERE uid = ?')
        .bind(uid)
        .first();

      if (!existing) {
        if (!force && expectedVer !== null && expectedVer !== 0) {
          return jsonResp({ error: 'Version mismatch', ver: 0 }, 409, cors);
        }
        await env.DB
          .prepare('INSERT INTO progress (uid, ver, payload, updated_at) VALUES (?, 1, ?, ?)')
          .bind(uid, payload, now)
          .run();
        return jsonResp({ ok: true, ver: 1, updated_at: now }, 200, Object.assign({ ETag: '"v1"' }, cors));
      }

      if (!force && (expectedVer === null || expectedVer !== existing.ver)) {
        return jsonResp(
          {
            error: 'Conflict',
            ver: existing.ver,
            payload: existing.payload,
            updated_at: existing.updated_at,
          },
          409,
          Object.assign({ ETag: `"v${existing.ver}"` }, cors)
        );
      }

      const nextVer = existing.ver + 1;
      const res = await env.DB
        .prepare('UPDATE progress SET ver = ?, payload = ?, updated_at = ? WHERE uid = ? AND ver = ?')
        .bind(nextVer, payload, now, uid, existing.ver)
        .run();

      const changes = (res && res.meta && res.meta.changes) || 0;
      if (changes === 0) {
        const latest = await env.DB
          .prepare('SELECT ver, payload, updated_at FROM progress WHERE uid = ?')
          .bind(uid)
          .first();
        return jsonResp(
          {
            error: 'Conflict',
            ver: latest ? latest.ver : existing.ver,
            payload: latest ? latest.payload : existing.payload,
            updated_at: latest ? latest.updated_at : existing.updated_at,
          },
          409,
          Object.assign({ ETag: `"v${latest ? latest.ver : existing.ver}"` }, cors)
        );
      }

      return jsonResp(
        { ok: true, ver: nextVer, updated_at: now },
        200,
        Object.assign({ ETag: `"v${nextVer}"` }, cors)
      );
    }

    return jsonResp({ error: 'Method not allowed' }, 405, cors);
  } catch (err) {
    return jsonResp({ error: 'Server error: ' + (err && err.message ? err.message : 'unknown') }, 500, cors);
  }
}
