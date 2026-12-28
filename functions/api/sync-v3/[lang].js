// Cloudflare Pages Function: D1 v3 分语言隔离云同步接口 (/api/sync-v3/{lang})
// 绑定变量：env.DB (Cloudflare D1)
// 可选环境变量：env.SYNC_ORIGIN

const MAX_PAYLOAD_BYTES = 512 * 1024; // 512 KiB UTF-8 上限
const UID_RE = /^[a-f0-9]{32,64}$/i;
const ALLOWED_LANGS = new Set(['en', 'ja']);
const DECKS_BY_LANG = {
  en: new Set(['kaoyan', 'cet4', 'cet6', 'ielts', 'toefl', 'gre']),
  ja: new Set(['jlpt-n5', 'jlpt-n4', 'jlpt-n3', 'jlpt-n2', 'jlpt-n1']),
};
const FORBIDDEN_ROOT_KEYS = new Set([
  'session', 'syncKey', 'sync_key', 'davPass', 'dav_pass', 'davUser', 'dav_user',
  'theme', 'bg', 'deskTod', 'bgBlur', 'bgShade', 'font', 'phon', 'autoSpeak', 'hideEx',
]);
const FORBIDDEN_SETTING_KEYS = new Set([
  'theme', 'bg', 'deskTod', 'bgBlur', 'bgShade', 'font', 'phon', 'autoSpeak', 'hideEx',
  'lang', 'syncKey', 'davPass', 'davUser',
]);
const textEncoder = new TextEncoder();

function utf8ByteLength(str) {
  return textEncoder.encode(str).byteLength;
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '*';
  const allow = (env && env.SYNC_ORIGIN) || (origin === 'null' ? '*' : origin);
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Sync-Uid, If-None-Match, If-Match',
    'Access-Control-Expose-Headers': 'ETag, X-Reset-Gen, X-Sync-Lang',
    'Access-Control-Max-Age': '86400',
  };
}

function jsonResp(data, status, extraHeaders) {
  return new Response(JSON.stringify(data), {
    status,
    headers: Object.assign(
      { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      extraHeaders
    ),
  });
}

let tableReady = false;
async function ensureTableV3(db) {
  if (tableReady) return;
  await db.prepare(
    'CREATE TABLE IF NOT EXISTS progress_v3 (' +
    "uid TEXT NOT NULL, lang TEXT NOT NULL CHECK (lang IN ('en', 'ja')), " +
    'ver INTEGER NOT NULL, reset_gen INTEGER NOT NULL DEFAULT 0, ' +
    'payload TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (uid, lang))'
  ).run();
  await db.prepare(
    'CREATE INDEX IF NOT EXISTS idx_progress_v3_updated ON progress_v3(lang, updated_at)'
  ).run();
  tableReady = true;
}

function parseEtagVer(raw) {
  if (!raw) return null;
  const m = String(raw).trim().match(/^(?:W\/)?"?v?(\d+)"?$/i);
  return m ? parseInt(m[1], 10) : null;
}

function validateBase64ByteLen(b64, divisor) {
  if (typeof b64 !== 'string') return false;
  if (b64.length === 0) return true;
  try {
    const bin = atob(b64);
    return divisor ? (bin.length % divisor === 0) : true;
  } catch (e) {
    return false;
  }
}

export function validateV3Payload(rawPayload, pathLang) {
  let obj;
  try {
    obj = typeof rawPayload === 'string' ? JSON.parse(rawPayload) : rawPayload;
  } catch (e) {
    return { ok: false, error: 'Invalid payload JSON' };
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, error: 'Payload must be a JSON object' };
  }
  if (obj.v !== 3) {
    return { ok: false, error: 'Payload version must be 3' };
  }
  if (obj.lang !== pathLang) {
    return { ok: false, error: `Payload lang mismatch: expected ${pathLang}` };
  }
  if (!Number.isInteger(obj.registryVersion) || obj.registryVersion < 1) {
    return { ok: false, error: 'Invalid registryVersion' };
  }
  const resetGen = obj.resetGen === undefined ? 0 : obj.resetGen;
  if (!Number.isInteger(resetGen) || resetGen < 0) {
    return { ok: false, error: 'Invalid resetGen' };
  }

  for (const k of Object.keys(obj)) {
    if (FORBIDDEN_ROOT_KEYS.has(k)) {
      return { ok: false, error: `Forbidden root field: ${k}` };
    }
  }

  if (obj.mf !== 'sp' && obj.mf !== 'b2') {
    return { ok: false, error: 'Invalid marks format (mf)' };
  }
  if (obj.mf === 'sp') {
    if (!obj.m || typeof obj.m !== 'object' || Array.isArray(obj.m)) {
      return { ok: false, error: 'Invalid sparse marks object' };
    }
    for (const [k, v] of Object.entries(obj.m)) {
      if (!/^\d+$/.test(k) || !Number.isInteger(v) || v < 1 || v > 3) {
        return { ok: false, error: 'Invalid mark entry' };
      }
    }
  } else {
    if (!Number.isInteger(obj.n) || obj.n < 0 || !validateBase64ByteLen(obj.m, 0)) {
      return { ok: false, error: 'Invalid b2 marks encoding' };
    }
  }

  if (obj.ff !== undefined) {
    if (obj.ff !== 'b16') {
      return { ok: false, error: 'Unsupported FSRS format (expected b16)' };
    }
    if (!validateBase64ByteLen(obj.f, 16)) {
      return { ok: false, error: 'Invalid b16 FSRS encoding' };
    }
  }

  if (obj.settings && typeof obj.settings === 'object') {
    for (const k of Object.keys(obj.settings)) {
      if (FORBIDDEN_SETTING_KEYS.has(k)) {
        return { ok: false, error: `Forbidden setting field: ${k}` };
      }
    }
    if (obj.settings.deck !== undefined) {
      const validDecks = DECKS_BY_LANG[pathLang];
      if (!validDecks || !validDecks.has(obj.settings.deck)) {
        return { ok: false, error: `Deck ${obj.settings.deck} does not belong to ${pathLang}` };
      }
    }
  }

  return { ok: true, resetGen, parsed: obj };
}

export async function onRequest(context) {
  const { request, env, params } = context;
  const cors = corsHeaders(request, env);

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors });
  }

  const lang = String((params && params.lang) || '').trim().toLowerCase();
  if (!ALLOWED_LANGS.has(lang)) {
    return jsonResp({ error: 'Unsupported language namespace' }, 400, cors);
  }

  if (!env || !env.DB) {
    return jsonResp({ error: 'D1 database binding "DB" is not configured' }, 503, cors);
  }

  const uid = (request.headers.get('X-Sync-Uid') || '').trim().toLowerCase();
  if (!UID_RE.test(uid)) {
    return jsonResp({ error: 'Invalid X-Sync-Uid header' }, 400, cors);
  }

  try {
    await ensureTableV3(env.DB);

    if (request.method === 'GET') {
      const row = await env.DB
        .prepare('SELECT ver, reset_gen, payload, updated_at FROM progress_v3 WHERE uid = ? AND lang = ?')
        .bind(uid, lang)
        .first();

      if (!row) {
        return jsonResp({ error: 'Not found', ver: 0, reset_gen: 0, lang }, 404, cors);
      }

      const etag = `"v${row.ver}"`;
      const baseHeaders = Object.assign(
        { ETag: etag, 'X-Reset-Gen': String(row.reset_gen || 0), 'X-Sync-Lang': lang },
        cors
      );
      const inm = parseEtagVer(request.headers.get('If-None-Match'));
      if (inm !== null && inm === row.ver) {
        return new Response(null, {
          status: 304,
          headers: Object.assign({ 'Cache-Control': 'no-store' }, baseHeaders),
        });
      }

      return jsonResp(
        { ver: row.ver, reset_gen: row.reset_gen || 0, lang, payload: row.payload, updated_at: row.updated_at },
        200,
        baseHeaders
      );
    }

    if (request.method === 'PUT') {
      const bodyText = await request.text();
      if (utf8ByteLength(bodyText) > MAX_PAYLOAD_BYTES) {
        return jsonResp({ error: 'Payload too large' }, 413, cors);
      }

      let body;
      try {
        body = JSON.parse(bodyText);
      } catch (e) {
        return jsonResp({ error: 'Invalid JSON body' }, 400, cors);
      }

      const payload = typeof body.payload === 'string' ? body.payload : JSON.stringify(body.payload || {});
      if (utf8ByteLength(payload) > MAX_PAYLOAD_BYTES) {
        return jsonResp({ error: 'Payload too large' }, 413, cors);
      }

      const check = validateV3Payload(payload, lang);
      if (!check.ok) {
        return jsonResp({ error: check.error }, 400, cors);
      }

      const ifMatchRaw = (request.headers.get('If-Match') || '').trim();
      const expectedVer = parseEtagVer(ifMatchRaw);
      const now = Date.now();

      const existing = await env.DB
        .prepare('SELECT ver, reset_gen, payload, updated_at FROM progress_v3 WHERE uid = ? AND lang = ?')
        .bind(uid, lang)
        .first();

      if (!existing) {
        if (expectedVer !== null && expectedVer !== 0) {
          return jsonResp({ error: 'Version mismatch', ver: 0, reset_gen: 0, lang }, 409, cors);
        }
        await env.DB
          .prepare('INSERT INTO progress_v3 (uid, lang, ver, reset_gen, payload, updated_at) VALUES (?, ?, 1, ?, ?, ?)')
          .bind(uid, lang, check.resetGen, payload, now)
          .run();
        return jsonResp(
          { ok: true, ver: 1, reset_gen: check.resetGen, lang, updated_at: now },
          200,
          Object.assign({ ETag: '"v1"', 'X-Reset-Gen': String(check.resetGen), 'X-Sync-Lang': lang }, cors)
        );
      }

      // 禁止对已存在记录执行盲覆盖（包括 If-Match: *）
      if (expectedVer === null || expectedVer !== existing.ver) {
        return jsonResp(
          {
            error: 'Conflict',
            ver: existing.ver,
            reset_gen: existing.reset_gen || 0,
            lang,
            payload: existing.payload,
            updated_at: existing.updated_at,
          },
          409,
          Object.assign({ ETag: `"v${existing.ver}"`, 'X-Reset-Gen': String(existing.reset_gen || 0), 'X-Sync-Lang': lang }, cors)
        );
      }

      // 重置代次保护：拒绝旧设备把已清空的进度复活
      const existingResetGen = existing.reset_gen || 0;
      if (check.resetGen < existingResetGen) {
        return jsonResp(
          {
            error: 'Reset generation stale',
            staleReset: true,
            ver: existing.ver,
            reset_gen: existingResetGen,
            lang,
            payload: existing.payload,
            updated_at: existing.updated_at,
          },
          409,
          Object.assign({ ETag: `"v${existing.ver}"`, 'X-Reset-Gen': String(existingResetGen), 'X-Sync-Lang': lang }, cors)
        );
      }

      const nextVer = existing.ver + 1;
      const res = await env.DB
        .prepare('UPDATE progress_v3 SET ver = ?, reset_gen = ?, payload = ?, updated_at = ? WHERE uid = ? AND lang = ? AND ver = ?')
        .bind(nextVer, check.resetGen, payload, now, uid, lang, existing.ver)
        .run();

      const changes = (res && res.meta && res.meta.changes) || 0;
      if (changes === 0) {
        const latest = await env.DB
          .prepare('SELECT ver, reset_gen, payload, updated_at FROM progress_v3 WHERE uid = ? AND lang = ?')
          .bind(uid, lang)
          .first();
        return jsonResp(
          {
            error: 'Conflict',
            ver: latest ? latest.ver : existing.ver,
            reset_gen: latest ? (latest.reset_gen || 0) : existingResetGen,
            lang,
            payload: latest ? latest.payload : existing.payload,
            updated_at: latest ? latest.updated_at : existing.updated_at,
          },
          409,
          Object.assign({ ETag: `"v${latest ? latest.ver : existing.ver}"`, 'X-Sync-Lang': lang }, cors)
        );
      }

      return jsonResp(
        { ok: true, ver: nextVer, reset_gen: check.resetGen, lang, updated_at: now },
        200,
        Object.assign({ ETag: `"v${nextVer}"`, 'X-Reset-Gen': String(check.resetGen), 'X-Sync-Lang': lang }, cors)
      );
    }

    return jsonResp({ error: 'Method not allowed' }, 405, cors);
  } catch (err) {
    return jsonResp({ error: 'Server error: ' + (err && err.message ? err.message : 'unknown') }, 500, cors);
  }
}

export const _testResetTableReady = () => { tableReady = false; };
