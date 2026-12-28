// VocabPass 同步引擎与主题/背景自适应测试
const fs = require('fs');
const { JSDOM } = require('jsdom');
const fakeIDB = require('fake-indexeddb');

const html = fs.readFileSync('www/index.html', 'utf8')
  .replace('<script src="data.js"></script>', '')
  .replace('<script src="audio.js"></script>', '')
  .replace('<script src="app.js"></script>', '');
const dataSrc = fs.readFileSync('www/data.js', 'utf8');
const appSrc = fs.readFileSync('www/app.js', 'utf8');

let fails = 0;
const assert = (c, m) => { if (!c) { console.error('✗', m); fails++; } else console.log('✓', m); };
const tick = ms => new Promise(r => setTimeout(r, ms || 0));

// 模拟系统主题 + 云端 D1 存储 + 坚果云反代
let sysDark = false;
const cloudDB = new Map();
const fetchLog = [];

const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://vocab.example.com/', pretendToBeVisual: true });
const w = dom.window;
w.scrollTo = () => {};
w.indexedDB = new fakeIDB.IDBFactory();
w.IDBKeyRange = fakeIDB.IDBKeyRange;
w.confirm = () => true;
w.matchMedia = (q) => ({
  get matches() { return q.includes('dark') ? sysDark : !sysDark; },
  addEventListener: () => {},
  removeEventListener: () => {}
});

w.fetch = async (url, init = {}) => {
  const method = (init.method || 'GET').toUpperCase();
  const headers = init.headers || {};
  fetchLog.push({ url, method, headers, body: init.body });

  if (url === '/api/sync-v3/en') {
    const uid = headers['X-Sync-Uid'];
    const row = cloudDB.get(uid);
    if (method === 'GET') {
      if (!row) return { ok: false, status: 404, json: async () => ({ error: 'Not found', ver: 0, reset_gen: 0, lang: 'en' }) };
      if (headers['If-None-Match'] === `"v${row.ver}"`) {
        return { ok: false, status: 304, json: async () => null };
      }
      return { ok: true, status: 200, json: async () => ({ ver: row.ver, reset_gen: 0, lang: 'en', payload: row.payload, updated_at: row.updated_at }) };
    }
    if (method === 'PUT') {
      const body = JSON.parse(init.body);
      const ifMatch = headers['If-Match'] || '';
      if (!row) {
        const next = { ver: 1, payload: body.payload, updated_at: Date.now() };
        cloudDB.set(uid, next);
        return { ok: true, status: 200, json: async () => ({ ok: true, ver: 1, reset_gen: 0, lang: 'en' }) };
      }
      if (ifMatch !== `"v${row.ver}"`) {
        return { ok: false, status: 409, json: async () => ({ error: 'Conflict', ver: row.ver, reset_gen: 0, lang: 'en', payload: row.payload, updated_at: row.updated_at }) };
      }
      row.ver += 1;
      row.payload = body.payload;
      row.updated_at = Date.now();
      return { ok: true, status: 200, json: async () => ({ ok: true, ver: row.ver, reset_gen: 0, lang: 'en' }) };
    }
  }

  if (url === '/api/dav') {
    return { ok: true, status: 200, text: async () => JSON.stringify({ v: 3, lang: 'en', marks: { 5: 2 }, settings: {}, updated: Date.now() }) };
  }

  return { ok: false, status: 404, json: async () => ({}) };
};

const errs = [];
w.addEventListener('error', e => errs.push(e.message));
w.eval(dataSrc);
w.eval(appSrc);

(async function () {
  await tick(300);
  const $ = s => w.document.querySelector(s);

  // 1. 默认背景为动态书桌 + 自动主题
  assert(w.document.body.dataset.bg === 'desk', '默认背景为动态书桌 (desk)');
  assert($('#set-theme').value === 'auto', '默认主题为自动 (auto)');
  const pill = $('#sync-pill');
  assert(pill.dataset.state === 'off' && pill.getAttribute('aria-label').includes('设置'), '未开启云同步时按钮提示前往设置');

  // 2. 动态书桌分时段光照自动切换深浅模式
  const setTod = (val) => {
    $('#set-desk-tod').value = val;
    $('#set-desk-tod').dispatchEvent(new w.Event('change', { bubbles: true }));
  };
  setTod('dawn');
  assert(w.document.body.dataset.tod === 'dawn' && w.document.documentElement.dataset.theme === 'light', '清晨时段自动切为浅色模式');
  setTod('day');
  assert(w.document.body.dataset.tod === 'day' && w.document.documentElement.dataset.theme === 'light', '白天时段自动切为浅色模式');
  setTod('sunset');
  assert(w.document.body.dataset.tod === 'sunset' && w.document.documentElement.dataset.theme === 'dark', '黄昏时段自动切为深色模式');
  setTod('night');
  assert(w.document.body.dataset.tod === 'night' && w.document.documentElement.dataset.theme === 'dark', '夜晚时段自动切为深色模式');

  // 3. 切到图床或无背景时默认跟随系统深浅模式
  sysDark = false;
  $('#chips-bg .chip[data-bg="acg"]').click();
  assert(w.document.body.dataset.bg === 'acg', '切换到二次元图床背景');
  assert(w.document.documentElement.dataset.theme === 'light', '图床背景在系统浅色下跟随浅色');

  const scrim = $('#bg-scrim').style;
  const effect = name => scrim.getPropertyValue('--bg-' + name);
  assert(effect('filter') === 'none' && effect('shade') === '30%', '默认不模糊壁纸且遮罩不透明度为 30%');
  for (const [name, value] of [['blur', 6], ['shade', 35]]) {
    const slider = $('#set-bg-' + name);
    slider.value = value;
    slider.dispatchEvent(new w.Event('input', { bubbles: true }));
    assert(effect(name === 'blur' ? 'filter' : 'shade') === (name === 'blur' ? 'blur(6px)' : '35%'), '实时预览 ' + name);
    slider.dispatchEvent(new w.Event('change', { bubbles: true }));
  }
  const savedDev = JSON.parse(w.localStorage.getItem('kv.device.v3'));
  assert(savedDev.bgBlur === 6 && savedDev.bgShade === 35, '保存壁纸模糊和遮罩不透明度到设备设置');
  $('#chips-bg .chip[data-bg="bing"]').click();
  assert(effect('filter') === 'blur(6px)' && effect('shade') === '35%', '切换壁纸来源保留显示设置');

  sysDark = true;
  $('#chips-bg .chip[data-bg="none"]').click();
  assert($('#bg-effects').hidden, '关闭背景时隐藏壁纸调节项');
  assert(w.document.body.dataset.bg === 'none', '切换到关闭背景');
  assert(w.document.documentElement.dataset.theme === 'dark', '无背景在系统深色下跟随深色');

  // 手动锁定主题
  $('#set-theme').value = 'light';
  $('#set-theme').dispatchEvent(new w.Event('change', { bubbles: true }));
  assert(w.document.documentElement.dataset.theme === 'light', '手动锁定浅色模式生效');

  // 4. Cloudflare D1 云同步：生成同步码 -> 推送 -> 304 零流量 -> 409 冲突自动无损合并
  $('#btn-sync-gen').click();
  const key = $('#sync-key').value;
  assert(/^VP-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(key), '生成高熵同步码：' + key);

  // 先标记一个词（手动模式）
  $('#btn-start-manual').click();
  $('#card').click();
  $('#markbar .mark.known').click(); // 标记第 1 个词

  fetchLog.length = 0;
  $('#btn-sync-save').click();
  await tick(200);
  if (cloudDB.size !== 1) console.error('sync-msg:', $('#sync-msg').textContent, 'fetchLog:', fetchLog);
  assert(cloudDB.size === 1, 'D1 首次同步成功写入云端');
  const [uid, rec] = [...cloudDB.entries()][0];
  assert(rec.ver === 1, '云端版本号初始化为 v1');
  const uploaded = JSON.parse(rec.payload);
  assert(uploaded.settings.deck === 'kaoyan' && uploaded.settings.pmode === 'mix' && uploaded.settings.kind === 'base', '云同步包含词库与过词范围设置');
  assert(uploaded.settings.theme === undefined && uploaded.settings.bg === undefined && uploaded.settings.bgShade === undefined, '云同步不包含主题与外观设置');
  assert(uploaded.v === 3 && uploaded.lang === 'en', '云同步载荷声明 v=3 且 lang=en');
  assert(uploaded.ff === 'b16' && typeof uploaded.f === 'string' && Buffer.from(uploaded.f, 'base64').length === 16, 'FSRS 状态采用 16 字节定长二进制编码（b16，32位编号）');

  // 再次同步：应触发 If-None-Match 304，不执行 PUT
  fetchLog.length = 0;
  $('#btn-sync-now').click();
  assert(pill.dataset.state === 'syncing', '发起请求时显示同步中');
  await tick(100);
  assert(pill.dataset.state === 'ok', '同步完成后显示已同步');
  assert(fetchLog.length === 1 && fetchLog[0].method === 'GET' && fetchLog[0].headers['If-None-Match'] === '"v1"', '无变更时带 If-None-Match 命中 304 零流量');

  // 模拟另一台设备修改了过词范围（pmode=review, kind=sense）并尝试带入 theme=dark
  const parsedScope = JSON.parse(rec.payload);
  parsedScope.settings = { deck: 'kaoyan', pmode: 'review', kind: 'sense', round: 'weak', limit: 100, order: 'seq', skipKnown: false, theme: 'dark', bg: 'desk', bgShade: 80 };
  parsedScope.updated = Date.now() + 5000;
  rec.payload = JSON.stringify(parsedScope);
  rec.ver = 2;

  $('#btn-sync-now').click();
  await tick(150);
  const lsScope = JSON.parse(w.localStorage.getItem('kv.state.v3.en'));
  const devScope = JSON.parse(w.localStorage.getItem('kv.device.v3'));
  assert(lsScope.settings.pmode === 'review' && lsScope.settings.kind === 'sense' && lsScope.settings.round === 'weak', '远端同步会更新本机词库与过词范围');
  assert(devScope.theme === 'light' && devScope.bg === 'none' && devScope.bgShade === 35, '远端同步不会覆盖本机主题与背景设置');

  // 模拟另一台设备写入了词 999 = 3，使云端升级到 v3；本机离线标记了下一张词
  const parsed = JSON.parse(rec.payload);
  parsed.m['999'] = 3;
  rec.payload = JSON.stringify(parsed);
  rec.ver = 3;

  $('#card').click();
  $('#markbar .mark.unknown').click(); // 本机离线标了一个新词
  assert(pill.dataset.state === 'dirty', '本地有新标记时显示待同步');

  fetchLog.length = 0;
  $('#btn-sync-now').click();
  await tick(150);
  const ls = JSON.parse(w.localStorage.getItem('kv.state.v3.en'));
  assert(ls.marks['999'] === 3, '多端合并保留了远端标记（词 999）');
  assert(Object.keys(ls.marks).length >= 3, '多端合并同时保留了本机离线标记');
  assert(cloudDB.get(uid).ver === 4, '合并后成功推送至云端 v4');

  const normalFetch = w.fetch;
  w.fetch = async () => ({ ok: false, status: 503 });
  pill.click();
  await tick(100);
  assert(pill.dataset.state === 'err' && pill.getAttribute('aria-label').includes('重试'), '请求结束后保留失败状态并提示重试');
  w.fetch = normalFetch;
  pill.click();
  await tick(100);
  assert(pill.dataset.state === 'ok', '点击状态图标重试成功后恢复已同步');

  // 5. 坚果云 WebDAV 反代备份测试
  $('#dav-url').value = 'https://dav.jianguoyun.com/dav/考研词汇/';
  $('#dav-user').value = 'demo@example.com';
  $('#dav-pass').value = 'app-pass';
  $('#btn-dav-save').click();
  fetchLog.length = 0;
  $('#btn-dav-push').click();
  await tick(80);
  assert(fetchLog.some(f => f.url === '/api/dav' && f.method === 'PUT' && f.headers['X-Dav-Url'].includes('%E8%80%83%E7%A0%94') && f.headers['X-Dav-Url'].includes('vocabpass-en-v3.json')), '坚果云备份走同源反代 /api/dav 且使用分语言文件名 vocabpass-en-v3.json');

  assert(errs.length === 0, '无 JS 运行时错误' + (errs.length ? '：' + errs[0] : ''));
  console.log(fails ? `\n${fails} 项失败` : '\n同步与外观测试全部通过');
  process.exit(fails ? 1 : 0);
})();
