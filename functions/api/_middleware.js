// 单个热实例的短时保护。按同步记录和接口分别计数，避免同一网络的用户互相挤占。
// 实例之间不共享计数，已进入 Pages 的请求仍消耗额度。
const records = new Map();
const routes = new Map();

function exceeded(buckets, key, now, limit) {
  let entry = buckets.get(key);
  if (!entry || now >= entry.until) {
    if (buckets.size >= 2048) buckets.delete(buckets.keys().next().value);
    entry = { until: now + 10000, hits: 0 };
    buckets.set(key, entry);
  }
  return ++entry.hits > limit ? Math.ceil((entry.until - now) / 1000) : 0;
}

export function onRequest({ request, env, next }) {
  const path = new URL(request.url).pathname;
  const isSync = path === '/api/sync-v3/en' || path === '/api/sync-v3/ja';
  const route = isSync ? path : (['/api/bing', '/api/dav'].includes(path) ? path : 'other');
  const uid = isSync && request.headers.get('X-Sync-Uid');
  const configured = Number(env.API_BURST_LIMIT);
  const limit = Number.isSafeInteger(configured) && configured > 0 ? configured : 60;
  const now = Date.now();
  // 先拦截单条记录的异常流量，再限制轮换凭证和匿名请求的总量。
  const retry = (uid && /^[a-f0-9]{32,64}$/i.test(uid) &&
    exceeded(records, uid.slice(0, 24).toLowerCase(), now, limit)) ||
    exceeded(routes, route, now, limit * 10);
  if (!retry) return next();
  return Response.json({ error: 'API_RATE_LIMIT' }, { status: 429, headers: {
    'Retry-After': String(retry),
    'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Retry-After',
    'Cache-Control': 'no-store'
  } });
}
