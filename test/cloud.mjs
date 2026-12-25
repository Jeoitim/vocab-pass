import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { onRequest } from '../functions/api/sync.js';
import { onRequest as guard } from '../functions/api/_middleware.js';
import { cleanup } from '../cleanup-worker/index.js';
import { HOUR } from '../lib/policy.mjs';

const sha = x => createHash('sha256').update(x).digest('hex');
const id = key => sha('vocabpass:v1:' + key);
const sql = name => readFileSync('migrations/' + name + '.sql', 'utf8');

// 用真实 SQLite 运行迁移、SQL 和事务；只适配 D1 的参数/返回格式。
function fixture(old = 0) {
  const db = new DatabaseSync(':memory:');
  db.exec(sql('0001_progress'));
  const insert = db.prepare('INSERT INTO progress VALUES (?, 4, ?, 1)');
  for (let i = 0; i < old; i++) insert.run(id('old' + i), '{"marks":{"1":2}}');
  db.exec(sql('0001_progress'));
  db.exec(sql('0002_lifecycle'));
  const DB = {
    prepare(query) {
      const s = db.prepare(query);
      let args = [];
      return {
        bind(...values) { args = values; return this; },
        first() { return s.get(...args); },
        run() { return { meta: s.run(...args) }; }
      };
    },
    batch(stmts) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const results = stmts.map(s => s.run());
        db.exec('COMMIT');
        return results;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    }
  };
  const env = { DB, TURNSTILE_ENABLED: 'false' };
  function request(key, method, { create = false, ver = 0, token,
      payload = { marks: {} }, proof = key, headers = {}, body } = {}) {
    const req = new Request('https://example.org/api/sync' + (key ? '' : '?capacity'), {
      method, headers: { 'X-Sync-Uid': id(key), 'If-Match': '"v' + ver + '"',
        ...(create ? { 'X-Sync-Create': '1' } : {}), ...headers },
      body: body ?? (method === 'PUT' ? JSON.stringify({ payload, token }) :
        method === 'DELETE' ? JSON.stringify({ key: proof }) : undefined),
      duplex: 'half'
    });
    return guard({ request: req, env, next: () => onRequest({ request: req, env }) });
  }
  const create = (key, opts) => request(key, 'PUT', { create: true, ...opts });
  const count = () => db.prepare('SELECT count(*) AS n FROM progress').get().n;
  return { db, env, request, create, count };
}

test('299/300/301、并发抢最后一个名额、满额仍可更新/冲突、删除释放、降低与提高上限', async () => {
  const { request, create, count, env } = fixture(298);
  assert.equal((await create('299')).status, 200);
  const res = await Promise.all(Array.from({ length: 12 }, (_, i) => create('race' + i)));
  assert.equal(res.filter(r => r.ok).length, 1);
  for (const r of res.filter(r => !r.ok)) assert.equal((await r.json()).error, 'SYNC_CAPACITY_FULL');
  assert.equal(count(), 300);
  assert.equal((await request('', 'GET')).status, 200);
  assert.equal((await (await request('', 'GET')).json()).available, false);
  assert.equal((await request('299', 'GET')).status, 200);
  assert.equal((await request('299', 'PUT', { ver: 1 })).status, 200);
  const c = await request('299', 'PUT', { ver: 1 });
  assert.equal(c.status, 409);
  assert.equal((await c.json()).payload, '{"marks":{}}');
  assert.equal((await request('299', 'DELETE', { proof: 'wrong' })).status, 403);
  for (let i = 0; i < 2; i++) assert.equal((await request('299', 'DELETE')).status, 204);
  assert.equal(count(), 299);
  assert.equal((await create('new')).status, 200);
  env.MAX_SYNC_RECORDS = '1';
  assert.equal((await create('301')).status, 507);
  assert.equal(count(), 300);
  env.MAX_SYNC_RECORDS = '301';
  assert.equal((await create('301')).status, 200);
  env.MAX_SYNC_RECORDS = '1.5';
  assert.equal((await create('302')).status, 503);
});

test('默认拒绝未配置验证、校验域名/用途/绑定、网络异常、重放、已有记录免验证', async t => {
  const { env, create, request, count } = fixture();
  delete env.TURNSTILE_ENABLED;
  assert.equal((await create('a')).status, 503);
  env.TURNSTILE_SITE_KEY = 'fixture';
  env.TURNSTILE_SECRET = 'fixture';
  assert.equal((await create('a')).status, 403);
  let calls = 0;
  let bad = {};
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    calls++;
    assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
    assert.equal(opts.body.get('response'), 'fixture-token');
    assert.equal(opts.body.has('remoteip'), false);
    if (!bad) throw new Error('offline');
    return Response.json({ success: true, hostname: 'example.org', action: 'sync_create',
      cdata: sha('create:' + id('a')), ...bad });
  });
  const apply = key => create(key, { token: 'fixture-token' });
  assert.equal((await apply('b')).status, 403);
  for (bad of [{hostname:'other.org'}, {action:'other'}, {success:false,'error-codes':['timeout-or-duplicate']}]) {
    assert.equal((await apply('a')).status, 403);
  }
  bad = null;
  assert.equal((await apply('a')).status, 503);
  bad = {};
  const concurrent = await Promise.all([apply('a'), apply('a')]);
  assert.equal(concurrent.filter(r => r.status === 200).length, 1);
  assert.equal(count(), 1);
  const before = calls;
  assert.equal((await request('a','PUT',{ver:1})).status, 200);
  assert.equal(calls, before);
  await request('a','DELETE');
  assert.equal((await apply('a')).status, 403);
  assert.equal(count(), 0);
  assert.equal((await request('a','PUT',{headers:{'If-Match':'*'}})).status, 404);
  assert.equal((await request('a','PUT')).status, 404);
  assert.match((await request('a','OPTIONS')).headers.get('Access-Control-Allow-Methods'), /DELETE/);
});

test('同一校园网可连续申请不同记录，无来源头也能创建，验证凭证仍只能用一次', async t => {
  const { env, create, db, count } = fixture();
  Object.assign(env, { TURNSTILE_ENABLED: 'true', TURNSTILE_SECRET: 'fixture', TURNSTILE_SITE_KEY: 'fixture' });
  t.mock.method(globalThis, 'fetch', async (_, opts) => {
    assert.equal(opts.body.has('remoteip'), false);
    return Response.json({ success: true, hostname: 'example.org', action: 'sync_create',
      cdata: sha('create:' + id(opts.body.get('response'))) });
  });
  const headers = { 'CF-Connecting-IP': '192.0.2.1' };
  const responses = await Promise.all(Array.from({length: 80}, (_, i) => {
    const token = 'campus-' + i;
    return create(token, { headers, token });
  }));
  assert.ok(responses.every(r => r.status === 200));
  assert.equal((await create('other', { token: 'other' })).status, 200);
  assert.equal((await create('wrong', { token: 'campus-1', headers })).status, 403);
  assert.equal(count(), 81);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sync_creations WHERE source <> ''").get().n, 0);
});

test('创建失败回滚验证事件，旧的防重放记录可正常回收', async () => {
  const { create, db, count } = fixture();
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON progress BEGIN SELECT RAISE(ABORT, 'fixture'); END");
  assert.equal((await create('x')).status, 503);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_creations').get().n, 0);
  db.exec('DROP TRIGGER fail');
  assert.equal((await create('x')).status, 200);
  db.exec('UPDATE sync_creations SET created_at = created_at - 3600001');
  assert.equal((await create('z')).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_creations').get().n, 1);
  assert.equal(count(), 2);
});

test('突发保护隔离不同记录和接口，单条记录换网络仍受保护', async () => {
  const { onRequest: protect } = await import('../functions/api/_middleware.js?burst-test');
  function send(path, key, ip = '192.0.2.1') {
    const headers = { 'CF-Connecting-IP': ip };
    if (key) headers['X-Sync-Uid'] = id(key);
    return protect({ request: new Request('https://example.org/api/' + path, { headers }),
      env: { API_BURST_LIMIT: 2 }, next: () => new Response() });
  }
  assert.equal(send('sync','one').status, 200);
  assert.equal(send('sync','one').status, 200);
  const limited = send('sync','one','192.0.2.2');
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('Retry-After')) > 0);
  assert.equal(send('sync','two').status, 200);
  for (let i=0; i<17; i++) assert.equal(send('sync','key-'+i).status, 200);
  assert.equal(send('sync','another').status, 429);
  for (const path of ['dav','bing']) {
    for (let i=0; i<20; i++) assert.equal(send(path).status, 200);
    assert.equal(send(path).status, 429);
  }
});

test('UTF-8 字节、包装开销、错误 Content-Length、流式早停和历史格式', async () => {
  const { create, request } = fixture();
  const valid = '{"marks":{},"settings":{"deck":"汉"}}';
  const exact = valid.padEnd(524288 - (Buffer.byteLength(valid) - valid.length));
  assert.equal((await create('a',{payload:exact})).status, 200);
  assert.equal((await create('b',{payload:exact+' '})).status, 413);
  let chunks = 0, cancelled = false;
  const body = new ReadableStream({
    pull(c) { chunks++; c.enqueue(new Uint8Array(65536)); },
    cancel() { cancelled = true; }
  });
  assert.equal((await create('b',{body,headers:{'Content-Length':'2'}})).status, 413);
  assert.ok(chunks < 20 && cancelled);
  for (const payload of [{},null,[],{marks:{'-1':1}},{mf:'b2',n:999999,m:'AA=='},
    {mf:'sp',m:{},ff:'b10',f:'AAAA'},{marks:{},fsrs:{1:['bad']}},{marks:{},mf:'bad'}]) {
    assert.equal((await create('b',{payload})).status,400);
  }
  let ver = 1;
  for (const payload of [{marks:{1:2},fsrs:{1:{reps:1,d:4,s:1}}},
    {mf:'sp',m:{2:1},f:{2:[1,3,123,122,1,0,2]}},
    {mf:'b2',n:4,m:'AQ==',ff:'b10',f:Buffer.alloc(10).toString('base64')}]) {
    assert.equal((await request('a','PUT',{ver:ver++,payload})).status,200);
  }
});

test('迁移宽限、GET/304 节流、条件更新、PUT、过期边界、dry-run、批次和复活', async () => {
  const { env, db, request, count } = fixture(6);
  const now = Date.now();
  const row = () => db.prepare('SELECT * FROM progress WHERE uid = ?').get(id('old0'));
  assert.equal(row().updated_at, 1);
  assert.equal(row().ver, 4);
  assert.equal(row().payload, '{"marks":{"1":2}}');
  assert.ok(row().last_accessed_at >= now - 1000);
  const set = ts => db.prepare('UPDATE progress SET last_accessed_at = ?').run(ts);
  set(now - 25 * HOUR);
  assert.equal((await request('old0','GET')).status,200);
  assert.ok(row().last_accessed_at >= now);
  const writes = () => db.prepare('SELECT total_changes() AS n').get().n;
  const before = writes();
  const conditional = () => request('old0','GET',{headers:{'If-None-Match':'"v4"'}});
  for (let i=0;i<10;i++) assert.equal((await conditional()).status,304);
  assert.equal(writes(),before);
  set(now - 25 * HOUR);
  assert.equal((await conditional()).status,304);
  assert.ok(row().last_accessed_at >= now);
  set(now - 365.9 * 24 * HOUR);
  assert.equal((await cleanup(env,now)).count,0);
  set(now - 367 * 24 * HOUR);
  assert.deepEqual(await cleanup(env,now),{dryRun:true,count:6});
  assert.equal(count(),6);
  assert.equal((await request('old0','PUT',{ver:4})).status,200);
  assert.ok(row().last_accessed_at >= now);
  env.CLEANUP_DRY_RUN = 'false';
  env.CLEANUP_BATCH_SIZE = '2';
  env.CLEANUP_MAX_BATCHES = '2';
  assert.equal((await cleanup(env,now)).count,4);
  assert.equal((await cleanup(env,now)).count,1);
  assert.equal((await cleanup(env,now)).count,0);
  assert.equal(row().ver,5);
  assert.match(db.prepare('EXPLAIN QUERY PLAN SELECT rowid FROM progress WHERE last_accessed_at < 1 ORDER BY last_accessed_at LIMIT 100').get().detail,/progress_access/);
});
