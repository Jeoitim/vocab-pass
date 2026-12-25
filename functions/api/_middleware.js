// 免费 WAF 在自定义域名前置拦截。这里只为同一热实例提供有限的突发保护，
// 不能跨实例计数，不能节省已进入 Pages 的请求；每小时创建配额由 D1 负责。
const recent = new Map();
export function onRequest({ request, env, next }) {
  const ip = request.headers.get('CF-Connecting-IP');
  if (!ip) return next();
  const now = Date.now();
  let entry = recent.get(ip);
  if (!entry || now >= entry.until) {
    if (recent.size >= 2048) recent.delete(recent.keys().next().value);
    entry = { until: now + 10000, hits: 0 };
    recent.set(ip, entry);
  }
  const limit = Number(env.API_BURST_LIMIT);
  if (++entry.hits <= (Number.isSafeInteger(limit) && limit > 0 ? limit : 60)) return next();
  return Response.json({ error: 'API_RATE_LIMIT' }, { status: 429, headers: {
    'Retry-After': String(Math.ceil((entry.until - now) / 1000)),
    'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Retry-After',
    'Cache-Control': 'no-store'
  } });
}
