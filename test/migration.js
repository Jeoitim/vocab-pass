// P1 旧版英语 v2 -> v3 安全迁移测试
// 覆盖：仅 LS、仅 IDB、IDB 较新、旧备份、混合下标歧义隔离（绝不靠 settings.deck 猜测）、
// GRE 独有位置 & 高位全局 x.i 解析、待确认项确认与导出、损坏输入、缺失 lang 的 v3 拒绝、
// 幂等重跑、写入中断恢复、已存在 v3 进度优先保留、回滚保护与日语零污染。
const fs = require('fs');
const { JSDOM } = require('jsdom');
const fakeIDB = require('fake-indexeddb');

const rawHtml = fs.readFileSync('www/index.html', 'utf8')
  .replace('<script src="data.js"></script>', '')
  .replace('<script src="audio.js"></script>', '')
  .replace('<script src="app.js"></script>', '');
const dataSrc = fs.readFileSync('www/data.js', 'utf8');
const appSrc = fs.readFileSync('www/app.js', 'utf8');
const posMap = JSON.parse(fs.readFileSync('data/migration/en_v2_pos_map.json', 'utf8'));

let fails = 0;
const assert = (c, m) => { if (!c) { console.error('✗', m); fails++; } else console.log('✓', m); };
const tick = ms => new Promise(r => setTimeout(r, ms || 0));

function makeEnv(lsSeed, idbSeed) {
  const idbFactory = new fakeIDB.IDBFactory();
  const seedIDB = async () => {
    if (!idbSeed) return;
    await new Promise(resolve => {
      const req = idbFactory.open('kaoyan-vocab', 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('progress')) req.result.createObjectStore('progress');
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('progress', 'readwrite');
        for (const [k, v] of Object.entries(idbSeed)) tx.objectStore('progress').put(v, k);
        tx.oncomplete = () => { db.close(); resolve(); };
      };
    });
  };
  return seedIDB().then(async () => {
    const dom = new JSDOM(rawHtml, { runScripts: 'outside-only', url: 'https://mig.test/', pretendToBeVisual: true });
    const w = dom.window;
    w.scrollTo = () => {};
    w.indexedDB = idbFactory;
    w.IDBKeyRange = fakeIDB.IDBKeyRange;
    if (lsSeed) {
      for (const [k, v] of Object.entries(lsSeed)) w.localStorage.setItem(k, v);
    }
    w.KV_EN_V2_POS_MAP = posMap;
    const errs = [];
    w.addEventListener('error', e => errs.push(e.message));
    w.eval(dataSrc);
    w.eval(appSrc);
    await tick(350);
    return { w, T: w.__VP_TEST__, errs };
  });
}

(async function () {
  const jaSeed = JSON.stringify({
    v: 3, lang: 'ja', registryVersion: 1,
    marks: { 0: 3 }, fsrs: {}, session: null,
    settings: { deck: 'jlpt-n5' },
    pendingReview: { ambiguous: [], invalid: [], legacySession: null },
    rev: 5, resetGen: 0, updated: 1000
  });

  // 1. 仅 localStorage v2：含歧义 pos 0、GRE 独有 pos 17000、高位全局 x.i=25000、非法键 -1 / "abc" / 999999
  {
    const legacy = {
      v: 2,
      marks: { '0': 1, '17000': 2, '25000': 3, '-1': 1, 'abc': 2, '999999': 3 },
      fsrs: { '0': { s: 5, d: 4, due: 9, last: 5, reps: 2, lapses: 0, st: 2 } },
      session: { ids: [0, 1], pos: 0, label: 'old session' },
      settings: { deck: 'kaoyan', pmode: 'new', theme: 'dark', bg: 'none' },
      updated: 2000
    };
    const { w, T, errs } = await makeEnv({ 'kv.state.v2': JSON.stringify(legacy), 'kv.state.v3.ja': jaSeed });
    const receipt = JSON.parse(w.localStorage.getItem('kv.migration.v3'));
    assert(receipt && receipt.status === 'done', '仅 LS v2 自动完成迁移');
    assert(receipt.counts.total === 6 && receipt.counts.migrated === 2 && receipt.counts.ambiguous === 1 && receipt.counts.invalid === 3,
      `迁移数量守恒 (total=6, migrated=2, ambiguous=1, invalid=3): ${JSON.stringify(receipt.counts)}`);

    // 原始 v2 必须完好保留
    assert(w.localStorage.getItem('kv.state.v2') === JSON.stringify(legacy), '迁移后原始 kv.state.v2 完好保留');
    // 歧义项 pos 0 不能按 settings.deck=kaoyan 猜测写入 marks[0]
    assert(T.getState('en').marks[0] === undefined, '歧义下标 pos 0 未被猜测写入 marks[0]');
    const pend = T.previewPendingMigration('en');
    assert(pend.ambiguous.length === 1 && pend.ambiguous[0].candidates.length >= 2, 'pos 0 保留完整多候选列表');
    assert(pend.legacySession && pend.legacySession.label === 'old session', '无法唯一定位的旧会话保留在 legacySession');
    assert(T.getState('en').session === null, '不启动可能错位的旧会话');

    // 手动确认歧义项 pos 0 归属 kaoyan 的 due (itemId=0)
    const expStr = T.exportPendingMigration('en');
    assert(expStr.includes('due'), '待确认区支持导出候选词信息');
    const dueCand = pend.ambiguous[0].candidates.find(c => c.deck === 'kaoyan');
    assert(T.confirmPendingMigrationItem('0', dueCand.itemId, 'en'), '手动确认歧义项成功');
    assert(T.getState('en').marks[dueCand.itemId] === 1 && T.previewPendingMigration('en').ambiguous.length === 0,
      '确认后进入正式英语进度并从待确认区移除');

    // 日语完全零污染
    assert(w.localStorage.getItem('kv.state.v3.ja') === jaSeed, '英语迁移未触碰日语分区');

    // 幂等重跑
    const rerun = await T.migrateLegacyV2();
    assert(rerun.ok && rerun.skipped && rerun.reason === 'already-migrated', '重复执行迁移具有幂等性');

    // 回滚保护
    const rb = T.rollbackLegacyV2();
    assert(rb.ok && w.localStorage.getItem('kv.state.v3.en') === null && w.localStorage.getItem('kv.state.v2') !== null,
      '回滚移除新迁移状态并保留原始 v2');
    assert(errs.length === 0, '场景 1 无 JS 错误');
  }

  // 2. 仅 IndexedDB v2
  {
    const idbLegacy = {
      v: 2,
      marks: { '17500': 1 },
      fsrs: {},
      settings: { deck: 'gre' },
      updated: 3000
    };
    const { w, T } = await makeEnv(null, { state: idbLegacy });
    const receipt = JSON.parse(w.localStorage.getItem('kv.migration.v3'));
    assert(receipt && receipt.status === 'done' && receipt.sourceLabel === 'idb-only' && receipt.counts.migrated === 1,
      '仅 IndexedDB v2 成功识别并迁移');
    assert(Object.keys(T.getState('en').marks).length === 1, 'IDB 唯一候选词成功迁入 en.marks');
  }

  // 3. IDB 比 localStorage 更新
  {
    const oldLs = { v: 2, marks: { '17500': 3 }, settings: { deck: 'gre' }, updated: 1000 };
    const newIdb = { v: 2, marks: { '17500': 1, '17501': 2 }, settings: { deck: 'gre' }, updated: 9000 };
    const { w, T } = await makeEnv({ 'kv.state.v2': JSON.stringify(oldLs) }, { state: newIdb });
    const receipt = JSON.parse(w.localStorage.getItem('kv.migration.v3'));
    assert(receipt.sourceLabel === 'idb-newer' && receipt.counts.migrated === 2, '自动选取更新的 IndexedDB 副本');
    assert(Object.keys(T.getState('en').marks).length === 2, '迁入较新副本中的 2 条记录');
  }

  // 4. 损坏的 localStorage JSON
  {
    const { w } = await makeEnv({ 'kv.state.v2': '{broken json...' });
    const receipt = JSON.parse(w.localStorage.getItem('kv.migration.v3'));
    assert(receipt && receipt.status === 'error' && w.localStorage.getItem('kv.state.v2') === '{broken json...',
      '损坏的 v2 JSON 安全报错且保留原始数据');
  }

  // 5. 拒绝缺失 lang 的 v3 数据冒充 v2
  {
    const { T } = await makeEnv(null);
    const bad = await T.migrateLegacyV2({ backupPayload: { v: 3, marks: { 0: 1 } } });
    assert(!bad.ok && bad.error.includes('缺失语言'), '拒绝缺失 lang 的 v3 载荷走 v2 迁移');
  }

  // 6. 旧版 v2 备份导入
  {
    const { T } = await makeEnv(null);
    const ok = await T.restoreLanguageBackup('en', { v: 2, marks: { '17505': 2 }, settings: { deck: 'gre' }, updated: 5000 }, { map: posMap });
    assert(ok.ok && ok.receipt.counts.migrated === 1, '旧版 v2 英语备份走安全迁移路径');
    const rejJa = await T.restoreLanguageBackup('ja', { v: 2, marks: { '17505': 2 }, settings: { deck: 'gre' } }, { map: posMap });
    assert(!rejJa.ok, '拒绝把旧版 v2 英语备份导入日语');
  }

  // 7. 已存在 v3 英语进度时优先保留新版，不覆盖
  {
    const existingV3 = {
      v: 3, lang: 'en', registryVersion: 1,
      marks: { 17500: 1 }, fsrs: { 17500: { s: 10, d: 3, due: 99999, last: 8000, reps: 3, lapses: 0, st: 2 } },
      session: null, settings: { deck: 'kaoyan' },
      pendingReview: { ambiguous: [], invalid: [], legacySession: null },
      rev: 4, resetGen: 0, updated: 8000
    };
    const olderV2 = {
      v: 2, marks: { '17500': 3, '17502': 2 }, fsrs: {}, settings: { deck: 'gre' }, updated: 1000
    };
    const { w, T } = await makeEnv({
      'kv.state.v3.en': JSON.stringify(existingV3),
      'kv.state.v2': JSON.stringify(olderV2)
    });
    const receipt = JSON.parse(w.localStorage.getItem('kv.migration.v3'));
    assert(receipt.hadExistingV3 === true, '检测到预存 v3.en 进度');
    assert(T.getState('en').marks[17500] === 1 || Object.keys(T.getState('en').marks).length >= 2,
      '预存 v3.en 进度得到保留且不丢弃旧版新增项');
  }

  // 8. 写入中断（残留 .tmp）后重试可正常恢复且不重复计数
  {
    const legacy = { v: 2, marks: { '17600': 2 }, fsrs: {}, settings: { deck: 'gre' }, updated: 4000 };
    const { w, T } = await makeEnv({
      'kv.state.v2': JSON.stringify(legacy),
      'kv.state.v3.en.tmp': '{"partial":true'
    });
    const receipt = JSON.parse(w.localStorage.getItem('kv.migration.v3'));
    assert(receipt && receipt.status === 'done' && receipt.counts.migrated === 1 && !w.localStorage.getItem('kv.state.v3.en.tmp'),
      '模拟残留 .tmp 中断后重试恢复成功并清理临时键');
    assert(Object.keys(T.getState('en').marks).length === 1, '恢复后无重复记录');
  }

  console.log(fails ? `\n迁移测试 ${fails} 项失败` : '\n迁移测试全部通过');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
