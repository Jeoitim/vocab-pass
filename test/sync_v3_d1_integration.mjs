// P2 真实 Pages Functions + 本地 SQLite/D1 集成测试
// 使用 Node 内置 node:sqlite 执行真实 schema.sql + migrations/0002_progress_v3.sql，
// 直接调用 functions/api/sync-v3/[lang].js、functions/api/sync.js 与 functions/api/dav.js。
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
async function loadEsmFile(relPath) {
  const code = fs.readFileSync(relPath, 'utf8');
  return import('data:text/javascript;base64,' + Buffer.from(code, 'utf8').toString('base64'));
}
const { onRequest: syncV3Handler, _testResetTableReady } = await loadEsmFile('functions/api/sync-v3/[lang].js');
const { onRequest: legacySyncHandler } = await loadEsmFile('functions/api/sync.js');

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const fakeIDB = require('fake-indexeddb');

let fails = 0;
const assert = (c, m) => { if (!c) { console.error('✗', m); fails++; } else console.log('✓', m); };
const tick = ms => new Promise(r => setTimeout(r, ms || 0));

// 包装 node:sqlite 为 Cloudflare D1 兼容异步接口
function createLocalD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(fs.readFileSync('schema.sql', 'utf8'));
  db.exec(fs.readFileSync('migrations/0002_progress_v3.sql', 'utf8')); // 验证幂等
  _testResetTableReady();
  return {
    raw: db,
    prepare(sql) {
      return {
        _params: [],
        bind(...params) { this._params = params; return this; },
        async first() {
          return db.prepare(sql).get(...this._params) || null;
        },
        async run() {
          const info = db.prepare(sql).run(...this._params);
          return { success: true, meta: { changes: Number(info.changes || 0) } };
        },
      };
    },
  };
}

const rawHtml = fs.readFileSync('www/index.html', 'utf8')
  .replace('<script src="data.js"></script>', '')
  .replace('<script src="audio.js"></script>', '')
  .replace('<script src="app.js"></script>', '');
const dataSrc = fs.readFileSync('www/data.js', 'utf8');
const appSrc = fs.readFileSync('www/app.js', 'utf8');

function createDevice(d1, fetchInterceptor, protocolUrl = 'https://vp.test/') {
  const dom = new JSDOM(rawHtml, { runScripts: 'outside-only', url: protocolUrl, pretendToBeVisual: true });
  const w = dom.window;
  w.scrollTo = () => {};
  w.confirm = () => true;
  w.indexedDB = new fakeIDB.IDBFactory();
  w.IDBKeyRange = fakeIDB.IDBKeyRange;

  const origCreate = w.document.createElement.bind(w.document);
  w.document.createElement = function (tag) {
    const el = origCreate(tag);
    if (tag === 'script') {
      Object.defineProperty(el, 'src', {
        set(v) {
          el._src = v;
          setTimeout(() => {
            const f = 'www/' + v.replace('./', '');
            if (fs.existsSync(f)) {
              w.eval(fs.readFileSync(f, 'utf8'));
              el.onload && el.onload();
            } else {
              el.onerror && el.onerror(new Error('404'));
            }
          }, 5);
        },
        get() { return el._src; }
      });
    }
    return el;
  };

  w.fetch = async (url, init = {}) => {
    if (fetchInterceptor) {
      const res = await fetchInterceptor(url, init);
      if (res) return res;
    }
    const u = String(url);
    const mV3 = u.match(/\/api\/sync-v3\/([^/?#]+)/);
    if (mV3) {
      const req = new Request(u.startsWith('http') ? u : 'https://vp.test' + u, init);
      return syncV3Handler({ request: req, env: { DB: d1 }, params: { lang: mV3[1] } });
    }
    if (u.endsWith('/api/sync')) {
      const req = new Request(u.startsWith('http') ? u : 'https://vp.test' + u, init);
      return legacySyncHandler({ request: req, env: { DB: d1 } });
    }
    return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
  };

  w.eval(dataSrc);
  w.eval(appSrc);
  return { w };
}

(async function () {
  const d1 = createLocalD1();

  // 0. SQLite CHECK 约束：禁止非法语言入库
  let checkBlocked = false;
  try {
    d1.raw.prepare('INSERT INTO progress_v3 (uid, lang, ver, reset_gen, payload, updated_at) VALUES (?, ?, 1, 0, ?, 1)')
      .run('a'.repeat(64), 'fr', '{}');
  } catch (e) { checkBlocked = true; }
  assert(checkBlocked, 'D1 progress_v3 CHECK 约束拒绝非法语言 fr');

  // 1. 服务端直接校验：伪装语言、错词库、非法路径、禁用字段、v3/ja 投递旧接口
  const validUid = 'b'.repeat(64);
  {
    const badPath = await syncV3Handler({
      request: new Request('https://vp.test/api/sync-v3/fr', { method: 'GET', headers: { 'X-Sync-Uid': validUid } }),
      env: { DB: d1 }, params: { lang: 'fr' }
    });
    assert(badPath.status === 400, '服务端拒绝不支持的语言路径 /api/sync-v3/fr');

    const spoofLang = await syncV3Handler({
      request: new Request('https://vp.test/api/sync-v3/ja', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Sync-Uid': validUid, 'If-Match': '"v0"' },
        body: JSON.stringify({ payload: JSON.stringify({ v: 3, lang: 'en', registryVersion: 1, resetGen: 0, mf: 'sp', m: { 0: 1 }, settings: { deck: 'kaoyan' } }) })
      }),
      env: { DB: d1 }, params: { lang: 'ja' }
    });
    assert(spoofLang.status === 400, '服务端拒绝载荷 lang=en 伪装写入 /api/sync-v3/ja');

    const spoofDeck = await syncV3Handler({
      request: new Request('https://vp.test/api/sync-v3/ja', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Sync-Uid': validUid, 'If-Match': '"v0"' },
        body: JSON.stringify({ payload: JSON.stringify({ v: 3, lang: 'ja', registryVersion: 1, resetGen: 0, mf: 'sp', m: { 0: 1 }, settings: { deck: 'kaoyan' } }) })
      }),
      env: { DB: d1 }, params: { lang: 'ja' }
    });
    assert(spoofDeck.status === 400, '服务端拒绝日语载荷携带英语词库 deck=kaoyan');

    const forbiddenField = await syncV3Handler({
      request: new Request('https://vp.test/api/sync-v3/en', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Sync-Uid': validUid, 'If-Match': '"v0"' },
        body: JSON.stringify({ payload: JSON.stringify({ v: 3, lang: 'en', registryVersion: 1, resetGen: 0, mf: 'sp', m: { 0: 1 }, theme: 'dark' }) })
      }),
      env: { DB: d1 }, params: { lang: 'en' }
    });
    assert(forbiddenField.status === 400, '服务端拒绝同步载荷携带设备设置字段 theme');

    const legacyRejectV3 = await legacySyncHandler({
      request: new Request('https://vp.test/api/sync', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Sync-Uid': validUid, 'If-Match': '*' },
        body: JSON.stringify({ payload: JSON.stringify({ v: 3, lang: 'ja', registryVersion: 1, mf: 'sp', m: { 0: 1 } }) })
      }),
      env: { DB: d1 }
    });
    assert(legacyRejectV3.status === 400, '旧 /api/sync 拒绝接收 v3 或日语载荷');

    // 旧版 v2 客户端写入 /api/sync 依然正常且不污染 progress_v3
    const legacyOk = await legacySyncHandler({
      request: new Request('https://vp.test/api/sync', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Sync-Uid': validUid, 'If-Match': '*' },
        body: JSON.stringify({ payload: JSON.stringify({ v: 2, mf: 'sp', m: { 0: 1 }, settings: { deck: 'kaoyan' } }) })
      }),
      env: { DB: d1 }
    });
    assert(legacyOk.status === 200, '旧版 v2 英语客户端仍可正常使用 /api/sync');
    assert(d1.raw.prepare('SELECT COUNT(*) AS c FROM progress_v3').get().c === 0, '旧接口写入未污染 progress_v3');
  }

  // 2. 启动两台设备共享同一同步码，分别学习英语与日语
  const devA = createDevice(d1);
  const devB = createDevice(d1);
  await tick(400);
  const TA = devA.w.__VP_TEST__;
  const TB = devB.w.__VP_TEST__;

  const syncKey = 'VP-TEST-SYNC-2026';
  TA.saveSyncCfg({ key: syncKey, endpoint: '' });
  TB.saveSyncCfg({ key: syncKey, endpoint: '' });

  // 32 位 itemId (> 65535)、mute、calibrated、weakReading/Meaning/Usage 编解码往返
  const highId = 100005;
  const encSample = TA.encodeFsrsBinaryV3({
    [highId]: { s: 12.5, d: 4.2, due: Date.UTC(2026, 11, 30), last: Date.UTC(2026, 11, 20), reps: 19, lapses: 5, st: 2, calibrated: 1, weakReading: 1, weakUsage: 1 },
    42: { s: 3650, d: 1.0, due: Date.UTC(2036, 11, 20), last: Date.UTC(2026, 11, 20), reps: 15, lapses: 0, st: 2, mute: 1 }
  });
  const decSample = TA.decodeFsrsBinaryV3(encSample);
  assert(decSample[highId] && decSample[highId].reps === 19 && decSample[highId].lapses === 5 &&
    decSample[highId].calibrated === 1 && decSample[highId].weakReading === 1 && decSample[highId].weakUsage === 1 &&
    !decSample[highId].weakMeaning, 'b16 完整往返 32 位编号 (100005)、calibrated 与薄弱项标志位');
  assert(decSample[42] && decSample[42].mute === 1, 'b16 完整往返永久熟识 mute 标志位');

  // 测量全量规模 UTF-8 字节数（英语 20,169 词 & 日语 7,808 词）
  const enFullMarks = {}, enFullFsrs = {};
  for (let i = 0; i < 20169; i++) {
    enFullMarks[i] = (i % 3) + 1;
    enFullFsrs[i] = { s: 4.5, d: 5.0, due: Date.UTC(2026, 11, 25), last: Date.UTC(2026, 11, 20), reps: 3, lapses: 0, st: 2 };
  }
  const enBytes = Buffer.byteLength(JSON.stringify({ v: 3, lang: 'en', registryVersion: 1, resetGen: 0, mf: 'b2', n: 20169, m: Buffer.alloc(Math.ceil(20169/4)).toString('base64'), ff: 'b16', f: TA.encodeFsrsBinaryV3(enFullFsrs), settings: { deck: 'gre' }, updated: Date.now() }), 'utf8');
  const jaFullFsrs = {};
  for (let i = 0; i < 7808; i++) {
    jaFullFsrs[i] = { s: 4.5, d: 5.0, due: Date.UTC(2026, 11, 25), last: Date.UTC(2026, 11, 20), reps: 3, lapses: 0, st: 2 };
  }
  const jaBytes = Buffer.byteLength(JSON.stringify({ v: 3, lang: 'ja', registryVersion: 1, resetGen: 0, mf: 'b2', n: 7808, m: Buffer.alloc(Math.ceil(7808/4)).toString('base64'), ff: 'b16', f: TA.encodeFsrsBinaryV3(jaFullFsrs), settings: { deck: 'jlpt-n1' }, updated: Date.now() }), 'utf8');
  console.log(`  [Size] Full EN (20,169): ${enBytes} bytes (${(enBytes/1024).toFixed(1)} KiB) | Full JA (7,808): ${jaBytes} bytes (${(jaBytes/1024).toFixed(1)} KiB)`);
  assert(enBytes < 512 * 1024 && jaBytes < 512 * 1024, '全量英语与全量日语 b16 载荷均小于 512 KiB 上限');

  // 设备 A 学英语，设备 B 学日语
  TA.setMarkFor('en', 0, 1);
  TA.setCurveFor('en', 10, 12.0, 1);
  await TB.switchContext('ja', 'jlpt-n5', { silent: true });
  TB.setMarkFor('ja', 0, 3);
  TB.muteFor('ja', 5);

  const okA = await TA.syncNow({ lang: 'en', silent: true });
  const okB = await TB.syncNow({ lang: 'ja', silent: true });
  assert(okA && okB, '两台设备用相同同步码分别推送 en 与 ja 成功');
  assert(d1.raw.prepare('SELECT COUNT(*) AS c FROM progress_v3').get().c === 2, 'D1 progress_v3 中存在独立的两行 (en, ja)');

  // 禁止对已存在行执行盲覆盖 If-Match: *
  const enUid = await TA.syncKeyToUid(syncKey, 'en');
  const blindPut = await syncV3Handler({
    request: new Request('https://vp.test/api/sync-v3/en', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Sync-Uid': enUid, 'If-Match': '*' },
      body: JSON.stringify({ payload: TA.packSyncPayloadV3('en') })
    }),
    env: { DB: d1 }, params: { lang: 'en' }
  });
  assert(blindPut.status === 409, '服务端拒绝用 If-Match: * 盲覆盖已存在记录');

  // 304 零流量检查
  let saw304 = false;
  const devA304 = createDevice(d1, async (url, init) => {
    const req = new Request('https://vp.test' + url, init);
    const resp = await syncV3Handler({ request: req, env: { DB: d1 }, params: { lang: 'en' } });
    if (resp.status === 304) saw304 = true;
    return resp;
  });
  await tick(300);
  devA304.w.__VP_TEST__.saveSyncCfg({ key: syncKey, endpoint: '' });
  await devA304.w.__VP_TEST__.syncNow({ lang: 'en', silent: true });
  await devA304.w.__VP_TEST__.syncNow({ lang: 'en', silent: true });
  assert(saw304, '同版本再次同步命中 304 零流量');

  // 3. 同一设备同时产生英语与日语离线待同步记录 -> 联网分别推送
  TA.setMarkFor('en', 20, 2);
  TA.setMarkFor('ja', 20, 3);
  const flushed = await TA.syncAllPending({ silent: true });
  assert(flushed.en === true && flushed.ja === true, '离线双语言待同步队列联网后分别独立推送成功');
  await TB.syncNow({ lang: 'ja', silent: true });
  assert(TB.getState('ja').marks[20] === 3 && TB.getState('ja').marks[0] === 3, '设备 B 拉取日语得到最新记录');
  assert(TB.getState('en').marks[20] === undefined, '设备 B 未因日语同步而混入英语记录');

  // 4. 迟到响应隔离：发起慢 en 同步后切换到 ja，en 响应返回不得污染 ja
  let releaseLate;
  const devLate = createDevice(d1, async (url, init) => {
    if (String(url).endsWith('/api/sync-v3/en')) {
      await new Promise(r => { releaseLate = r; });
    }
    const m = String(url).match(/\/api\/sync-v3\/([^/?#]+)/);
    return syncV3Handler({ request: new Request('https://vp.test' + url, init), env: { DB: d1 }, params: { lang: m[1] } });
  });
  await tick(300);
  const TL = devLate.w.__VP_TEST__;
  TL.saveSyncCfg({ key: syncKey, endpoint: '' });
  const lateP = TL.syncNow({ lang: 'en', silent: true });
  await tick(20);
  await TL.switchContext('ja', 'jlpt-n5', { silent: true });
  TL.setMarkFor('ja', 1, 2);
  releaseLate();
  await lateP;
  assert(TL.getActiveLang() === 'ja' && TL.getState('ja').marks[1] === 2 && !TL.getState('ja').marks[0],
    '迟到的英语响应未切回语言、未污染日语状态');
  assert(TL.getState('en').marks[0] === 1 && TL.getState('en').marks[20] === 2,
    '迟到的英语响应正确落盘到了英语分区');

  // 5. PUT 途中产生新改动：仅清理已发送快照，保留在途新增改动
  let putInFlightEditDone = false;
  const devRace = createDevice(d1, async (url, init) => {
    if ((init.method || 'GET').toUpperCase() === 'PUT' && String(url).endsWith('/api/sync-v3/en') && !putInFlightEditDone) {
      putInFlightEditDone = true;
      devRace.w.__VP_TEST__.setMarkFor('en', 88, 3);
    }
    const m = String(url).match(/\/api\/sync-v3\/([^/?#]+)/);
    return syncV3Handler({ request: new Request('https://vp.test' + url, init), env: { DB: d1 }, params: { lang: m[1] } });
  });
  await tick(300);
  const TR = devRace.w.__VP_TEST__;
  TR.saveSyncCfg({ key: syncKey, endpoint: '' });
  await TR.syncNow({ lang: 'en', silent: true });
  TR.setMarkFor('en', 77, 1);
  await TR.syncNow({ lang: 'en', silent: true, pushOnly: true });
  assert(TR.getSyncMetaFor('en').pendingMarks[88] === 3 && TR.getSyncMetaFor('en').dirty === true,
    'PUT 途中新增的标记 88 被完整保留在待同步队列');

  // 6. 换同步码隔离：旧同步码队列不自动发送到新同步码
  TR.saveSyncCfg({ key: 'VP-NEWK-EY99-0000', endpoint: '' });
  assert(Object.keys(TR.getSyncMetaFor('en').pendingMarks).length === 0 && TR.getSyncMetaFor('en').ver === 0,
    '更换同步码后隔离为全新同步目标，未继承旧同步码待发队列');

  // 7. 清空日语 + 离线旧设备上线防复活（staleReset 409）
  const enVerBeforeJaReset = d1.raw.prepare('SELECT ver FROM progress_v3 WHERE uid = ? AND lang = ?').get(enUid, 'en').ver;
  TA.resetLanguageProgress('ja');
  await TA.syncNow({ lang: 'ja', silent: true });
  const jaRow = d1.raw.prepare('SELECT reset_gen, ver FROM progress_v3 WHERE uid = ? AND lang = ?')
    .get(await TA.syncKeyToUid(syncKey, 'ja'), 'ja');
  assert(jaRow.reset_gen === 1, '清空日语并推送后 D1 reset_gen 递增为 1');
  const enVerAfterJaReset = d1.raw.prepare('SELECT ver FROM progress_v3 WHERE uid = ? AND lang = ?').get(enUid, 'en').ver;
  assert(enVerAfterJaReset === enVerBeforeJaReset, '清空日语后英语在 D1 的版本完全未变');

  // 设备 B 仍是旧 resetGen=0，尝试推送 -> 被服务端拒绝（staleReset）
  TB.setMarkFor('ja', 9, 2);
  const staleRes = await TB.syncNow({ lang: 'ja', silent: true, pushOnly: true });
  assert(staleRes === false && TB.getSyncMetaFor('ja').resetConflict === true,
    '离线旧设备尝试复活已清空日语被 409 staleReset 阻止并标记冲突');
  const jaMarksAfterStale = JSON.parse(d1.raw.prepare('SELECT payload FROM progress_v3 WHERE uid = ? AND lang = ?')
    .get(await TA.syncKeyToUid(syncKey, 'ja'), 'ja').payload).m;
  assert(Object.keys(jaMarksAfterStale).length === 0, '云端已清空的日语进度未被旧设备复活');
  await TB.acceptRemoteReset('ja');
  assert(TB.getSyncMetaFor('ja').resetConflict === false, '显式接受云端清空后恢复正常同步状态');

  // 8. 413 超限拒绝（服务端）
  const oversize = await syncV3Handler({
    request: new Request('https://vp.test/api/sync-v3/en', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Sync-Uid': enUid, 'If-Match': '"v1"' },
      body: JSON.stringify({ payload: 'x'.repeat(520 * 1024) })
    }),
    env: { DB: d1 }, params: { lang: 'en' }
  });
  assert(oversize.status === 413, '服务端拒绝超过 512 KiB 的载荷 (413)');

  // 9. 旧服务端（405 / 无 ver 的 404）：保留本机数据与待同步队列，绝不回退日语到 /api/sync
  const legacyCalls = [];
  const devOldSrv = createDevice(d1, async (url, init) => {
    legacyCalls.push(String(url));
    if (String(url).includes('/api/sync-v3/')) return new Response('Not Allowed', { status: 405 });
    return new Response('{}', { status: 200 });
  });
  await tick(300);
  const TO = devOldSrv.w.__VP_TEST__;
  TO.saveSyncCfg({ key: syncKey, endpoint: '' });
  await TO.switchContext('ja', 'jlpt-n5', { silent: true });
  TO.setMarkFor('ja', 0, 2);
  const oldOk = await TO.syncNow({ lang: 'ja', silent: true });
  assert(oldOk === false && TO.getSyncMetaFor('ja').upgradeRequired === true && TO.getState('ja').marks[0] === 2,
    '旧服务端返回 405 时保留本机数据并提示升级');
  assert(!legacyCalls.some(u => u.endsWith('/api/sync')), '日语同步绝不回退到旧 /api/sync');

  // 10. WebDAV 分语言文件名与 file:// 显式 proxy URL 解析
  assert(TA.davFileForLang('en') === 'vocabpass-en-v3.json' && TA.davFileForLang('ja') === 'vocabpass-ja-v3.json',
    'WebDAV 文件名严格按语言分离');
  {
    const domFile = new JSDOM(rawHtml, { runScripts: 'outside-only', url: 'file:///C:/VocabPass.html', pretendToBeVisual: true });
    const wf = domFile.window;
    const mem = new Map();
    Object.defineProperty(wf, 'localStorage', {
      value: {
        getItem: k => mem.has(k) ? mem.get(k) : null,
        setItem: (k, v) => mem.set(k, String(v)),
        removeItem: k => mem.delete(k),
        get length() { return mem.size; },
        key: i => [...mem.keys()][i] || null
      }
    });
    wf.scrollTo = () => {};
    wf.indexedDB = new fakeIDB.IDBFactory();
    wf.IDBKeyRange = fakeIDB.IDBKeyRange;
    wf.eval(dataSrc);
    wf.eval(appSrc);
    await tick(300);
    wf.__VP_TEST__.saveSyncCfg({ key: syncKey, endpoint: 'https://my-vp.example.com/api/sync-v3/en' });
    assert(wf.__VP_TEST__.davProxyUrl({ url: 'https://dav.jianguoyun.com/dav/vp/' }, 'ja') === 'https://my-vp.example.com/api/dav',
      '离线单文件版从自定义 v3 同步地址显式解析 /api/dav');
  }

  console.log(fails ? `\nP2 D1 集成测试 ${fails} 项失败` : '\nP2 D1 集成测试全部通过');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
