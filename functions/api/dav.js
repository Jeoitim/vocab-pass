import { readBytes } from '../../lib/body.mjs';
// Cloudflare Pages Function: 坚果云 WebDAV 同源反代（仅作可选手动备份/恢复通道）
// 无状态，不记录任何账号与密码；默认仅允许转发到坚果云域名防滥用。

const ALLOWED_HOSTS = new Set(['dav.jianguoyun.com']);
const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MB

function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '*';
  return {
    'Access-Control-Allow-Origin': origin === 'null' ? '*' : origin,
    'Access-Control-Allow-Methods': 'GET, PUT, MKCOL, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Dav-Url',
    'Access-Control-Max-Age': '86400',
  };
}

function validateTarget(rawUrl) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch (e) {
    return null;
  }
  if (u.protocol !== 'https:' || u.port || u.username || u.password || u.pathname.split('/').length > 12) return null;
  if (!ALLOWED_HOSTS.has(u.hostname.toLowerCase())) return null;
  return u;
}

async function ensureParentDirs(targetUrl, auth) {
  const parts = targetUrl.pathname.split('/').filter(Boolean);
  // 跳过 /dav 根段和最后的文件名，仅对中间子目录依次尝试 MKCOL
  if (parts.length <= 2) return;
  let cur = `${targetUrl.origin}/${parts[0]}`;
  for (let i = 1; i < parts.length - 1; i++) {
    cur += '/' + parts[i];
    try {
      await fetch(cur + '/', {
        method: 'MKCOL', redirect: 'manual',
        headers: auth ? { Authorization: auth } : {},
      });
    } catch (e) {
      // 忽略已存在（405）等情况
    }
  }
}

export async function onRequest(context) {
  const { request } = context;
  const cors = corsHeaders(request);

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors });
  }

  if (!['GET', 'PUT', 'MKCOL'].includes(request.method)) {
    return new Response('Method not allowed', { status: 405, headers: cors });
  }

  const rawTarget = (request.headers.get('X-Dav-Url') || '').trim();
  const target = validateTarget(rawTarget);
  if (!target) {
    return new Response('仅允许代理 https://dav.jianguoyun.com 下的 WebDAV 地址', {
      status: 400,
      headers: Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, cors),
    });
  }

  const auth = request.headers.get('Authorization') || '';
  const fwdHeaders = {};
  if (auth) fwdHeaders['Authorization'] = auth;
  const ct = request.headers.get('Content-Type');
  if (ct && request.method === 'PUT') fwdHeaders['Content-Type'] = ct;

  let bodyBuf = null;
  if (request.method === 'PUT') {
    bodyBuf = await readBytes(request, MAX_BODY_BYTES);
    if (!bodyBuf) {
      return new Response('Backup file too large', { status: 413, headers: cors });
    }
  }

  try {
    let resp = await fetch(target.toString(), {
      method: request.method, redirect: 'manual',
      headers: fwdHeaders,
      body: bodyBuf,
    });

    // 坚果云子目录不存在时 PUT 会返回 409，自动创建父目录后重试一次
    if (request.method === 'PUT' && resp.status === 409) {
      await ensureParentDirs(target, auth);
      resp = await fetch(target.toString(), {
        method: 'PUT', redirect: 'manual',
        headers: fwdHeaders,
        body: bodyBuf,
      });
    }

    const outHeaders = new Headers(cors);
    const respCt = resp.headers.get('Content-Type');
    if (respCt) outHeaders.set('Content-Type', respCt);
    outHeaders.set('Cache-Control', 'no-store');

    return new Response(resp.body, {
      status: resp.status,
      headers: outHeaders,
    });
  } catch (err) {
    return new Response('WebDAV proxy error', {
      status: 502,
      headers: Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, cors),
    });
  }
}
