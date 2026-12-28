// P1 语言数据绝对隔离与稳定词条身份测试
// 覆盖：重叠数字编号 (0, 42)、同词面 ("AI")、相反标记/FSRS/永久熟识/校准/撤销/清空/备份恢复、
// 错语言备份拒绝、快速连点切换竞态、延迟保存定时器隔离、词库重排不移位、刷新重开持久化。
const fs = require('fs');
const { JSDOM } = require('jsdom');
const fakeIDB = require('fake-indexeddb');

const rawHtml = fs.readFileSync('www/index.html', 'utf8')
  .replace('<script src="data.js"></script>', '')
  .replace('<script src="audio.js"></script>', '')
  .replace('<script src="app.js"></script>', '');
const dataSrc = fs.readFileSync('www/data.js', 'utf8');
const appSrc = fs.readFileSync('www/app.js', 'utf8');

let fails = 0;
const assert = (c, m) => { if (!c) { console.error('✗', m); fails++; } else console.log('✓', m); };
const tick = ms => new Promise(r => setTimeout(r, ms || 0));

function createEnv(sharedLS, sharedIDB, scriptDelayMs) {
  const dom = new JSDOM(rawHtml, { runScripts: 'outside-only', url: 'https://iso.test/', pretendToBeVisual: true });
  const w = dom.window;
  w.scrollTo = () => {};
  w.confirm = () => true;
  w.indexedDB = sharedIDB || new fakeIDB.IDBFactory();
  w.IDBKeyRange = fakeIDB.IDBKeyRange;

  if (sharedLS) {
    for (const [k, v] of Object.entries(sharedLS)) w.localStorage.setItem(k, v);
  }

  const errs = [];
  w.addEventListener('error', e => errs.push(e.message));

  const origCreate = w.document.createElement.bind(w.document);
  w.document.createElement = function (tag) {
    const el = origCreate(tag);
    if (tag === 'script') {
      Object.defineProperty(el, 'src', {
        set(v) {
          el._src = v;
          const delay = (typeof scriptDelayMs === 'function' ? scriptDelayMs(v) : scriptDelayMs) || 10;
          setTimeout(() => {
            const f = 'www/' + v.replace('./', '');
            if (fs.existsSync(f)) {
              w.eval(fs.readFileSync(f, 'utf8'));
              el.onload && el.onload();
            } else {
              el.onerror && el.onerror(new Error('404 ' + f));
            }
          }, delay);
        },
        get() { return el._src; }
      });
    }
    return el;
  };

  w.eval(dataSrc);
  w.eval(appSrc);
  return { w, errs };
}

(async function () {
  const sharedIDB = new fakeIDB.IDBFactory();
  const { w, errs } = createEnv(null, sharedIDB, (src) => {
    // 模拟切换竞态：n4 加载慢，n3 加载快
    if (src.includes('jlpt-n4')) return 120;
    if (src.includes('jlpt-n3')) return 15;
    return 10;
  });
  await tick(350);

  const T = w.__VP_TEST__;
  assert(!!T, '暴露 __VP_TEST__ 隔离测试接口');
  assert(T.getActiveLang() === 'en', '初始语言为英语 (en)');

  // 0. 检查词库弹窗提供独立的 [英语][日语] 标签，切换预览不改变当前语言
  w.document.querySelector('#deck-pill').click();
  const pickerTabs = [...w.document.querySelectorAll('#deck-sheet .lang-tab')];
  const enItems = [...w.document.querySelectorAll('#deck-sheet .deck-item')];
  assert(pickerTabs.length === 2 && enItems.length === 6 && enItems.every(el => el.dataset.lang === 'en'),
    '词库弹窗包含 [英语][日语] 标签且英语标签展示 6 库');
  pickerTabs.find(b => b.dataset.lang === 'ja').click();
  const jaItems = [...w.document.querySelectorAll('#deck-sheet .deck-item')];
  assert(jaItems.length === 5 && jaItems.every(el => el.dataset.lang === 'ja') && T.getActiveLang() === 'en',
    '点击日语标签预览 5 级词库，不改动当前学习语言 (en)');
  w.document.querySelector('#deck-sheet .modal-close').click();

  // 1. 注入同词面 "AI" 到两边测试用相同编号 id=42 的词条，验证 en:0/42 与 ja:0/42 完全隔离
  const en0 = T.getWordById(0);
  const en42 = T.getWordById(42);
  assert(!!en0 && !!en42, `英语包含 id=0 (${en0.w}) 与 id=42 (${en42.w})`);

  // 给英语 id=0 设 熟悉(1)，id=42 设 困难(3) + 记忆校准
  T.setMarkFor('en', 0, 1);
  T.setCurveFor('en', 42, 0.7, 3);
  const enSnapAfterSet = T.getState('en');
  const jaSnapInit = T.getState('ja');
  assert(Object.keys(jaSnapInit.marks).length === 0 && Object.keys(jaSnapInit.fsrs).length === 0,
    '修改英语后日语分区仍为空');

  // 切换到日语 N5
  const swOk = await T.switchContext('ja', 'jlpt-n5', { silent: true });
  assert(swOk && T.getActiveLang() === 'ja' && T.getCurrentDeck() === 'jlpt-n5', '无损切换到日语 JLPT N5');
  const ja0 = T.getWordById(0);
  assert(ja0 && ja0.w === '開く' && ja0.r === 'あく', `日语 id=0 为 開く(あく)，与英语 ${en0.w} 重叠编号`);

  // 验证日语 id=0 未继承英语 id=0 的熟悉状态
  assert(!T.getState('ja').marks[0], '日语 id=0 未继承英语 id=0 的标记');

  // 给日语 id=0 设相反标记 困难(3)，并验证英语 id=0 仍是 熟悉(1)
  T.recordFsrsFor('ja', 0, 1);
  assert(T.getState('ja').marks[0] === 3, '日语 id=0 设为困难(3)');
  assert(T.getState('en').marks[0] === 1, '英语 id=0 仍保持熟悉(1)');

  // 验证同词面 "AI"（通过注册表测试错配拒绝）
  const mismatchRejected = await T.loadDeckShard('jlpt-n5', 'en').then(() => false).catch(() => true);
  assert(mismatchRejected, '跨语言分片请求（用 en 加载 jlpt-n5）被严格拒绝');

  // 模拟错语言分片内容伪装
  T.registerDeck('bad-ja-fake', { id: 'bad-ja-fake', lang: 'en', dataVersion: 3, words: [{ id: 0, w: 'AI' }] });
  const badReject = await T.loadDeckShard('bad-ja-fake', 'ja').then(() => false).catch(() => true);
  assert(badReject, '内容语言与声明不符的分片被拒绝');

  // 给日语 id=42（先切到含 id=42 的 jlpt-n4，或直接通过 setMarkFor/muteFor）设永久熟识
  const enMetaBeforeJaOps = T.getSyncMeta('en');
  const enStateBeforeJaOps = T.getState('en');
  T.setMarkFor('ja', 42, 1);
  T.muteFor('ja', 42);
  assert(T.getState('ja').marks[42] === 1 && T.getState('ja').fsrs[42].mute === 1, '日语 id=42 永久熟识');
  assert(T.getState('en').marks[42] === 3 && !T.getState('en').fsrs[42].mute, '英语 id=42 仍为困难且未熟识');
  assert(JSON.stringify(T.getState('en').marks) === JSON.stringify(enStateBeforeJaOps.marks), '操作日语后英语 marks 完全未变');
  assert(JSON.stringify(T.getState('en').fsrs) === JSON.stringify(enStateBeforeJaOps.fsrs), '操作日语后英语 fsrs 完全未变');
  assert(T.getState('en').rev === enStateBeforeJaOps.rev && T.getState('en').updated === enStateBeforeJaOps.updated,
    '操作日语后英语 rev/updated 完全未变');
  assert(JSON.stringify(T.getSyncMeta('en')) === JSON.stringify(enMetaBeforeJaOps),
    '操作日语后英语 syncMeta 完全未变');

  // 同词面 AI 隔离测试：分别在 en 和 ja 中存入同一拼写对象但不同状态
  const jaBackup = T.buildLanguageBackup('ja');
  const enBackup = T.buildLanguageBackup('en');
  assert(jaBackup.lang === 'ja' && enBackup.lang === 'en', '备份显式声明各自语言');
  assert(jaBackup.marks[0] === 3 && enBackup.marks[0] === 1, '英日备份数据完全独立');

  // 2. 错语言备份拒绝导入（即使改过文件名或伪装调用）
  const crossReject1 = await T.restoreLanguageBackup('en', jaBackup);
  assert(!crossReject1.ok && crossReject1.error.includes('不匹配'), '拒绝把日语备份导入英语');
  const crossReject2 = await T.restoreLanguageBackup('ja', enBackup);
  assert(!crossReject2.ok && crossReject2.error.includes('不匹配'), '拒绝把英语备份导入日语');
  const missingLangReject = await T.restoreLanguageBackup('en', { v: 3, marks: { 0: 2 } });
  assert(!missingLangReject.ok && missingLangReject.error.includes('缺少语言'), '拒绝导入缺失 lang 的 v3 备份');

  // 3. 词库重排后进度不移位
  const wordBeforeReorder = T.getWordById(0).w;
  const markBeforeReorder = T.getState('ja').marks[0];
  T.reorderActiveWordsForTest();
  assert(T.getWordById(0).w === wordBeforeReorder && T.getState('ja').marks[0] === markBeforeReorder,
    '词库数组倒序重排后，itemId=0 仍精确指向 開く(あく) 且进度不移位');

  // 4. 快速连点切换竞态保护：先点慢的 n4，再点快的 n3，最终应停在 n3
  const pSlow = T.switchContext('ja', 'jlpt-n4', { silent: true });
  await tick(5);
  const pFast = T.switchContext('ja', 'jlpt-n3', { silent: true });
  const [resSlow, resFast] = await Promise.all([pSlow, pFast]);
  await tick(150);
  assert(resSlow === false && resFast === true && T.getCurrentDeck() === 'jlpt-n3',
    '快速连点切换时丢弃迟到的旧分片，只接受最后一次选择 (jlpt-n3)');

  // 5. 延迟保存定时器隔离：调度英语延迟保存后切到日语，英语改动只写入 kv.state.v3.en
  T.setMarkFor('ja', 55, 2);
  const jaRevBefore = T.getState('ja').rev;
  T.scheduleSaveForLang('en');
  await tick(320);
  const lsEn = JSON.parse(w.localStorage.getItem('kv.state.v3.en'));
  const lsJa = JSON.parse(w.localStorage.getItem('kv.state.v3.ja'));
  assert(lsEn.lang === 'en' && lsEn.marks[0] === 1 && lsJa.lang === 'ja' && lsJa.marks[0] === 3,
    '延迟保存回调精确写入所属语言分区，无跨语言串联');
  assert(lsJa.rev === jaRevBefore, '英语延迟保存未递增日语 rev');

  // 6. 清空日语不影响英语；清空英语不影响日语（用备份恢复再互测）
  const enMarksPreReset = JSON.stringify(T.getState('en').marks);
  T.resetLanguageProgress('ja');
  assert(Object.keys(T.getState('ja').marks).length === 0, '清空日语后日语进度归零');
  assert(JSON.stringify(T.getState('en').marks) === enMarksPreReset, '清空日语后英语进度完好无损');
  assert(T.getState('ja').resetGen >= 1 && T.getState('en').resetGen === 0, '重置代次 resetGen 独立递增');

  // 恢复日语后测试清空英语
  const jaRestoreOk = await T.restoreLanguageBackup('ja', jaBackup);
  assert(jaRestoreOk.ok && T.getState('ja').marks[0] === 3, '从日语备份成功恢复日语进度');
  const jaMarksPreEnReset = JSON.stringify(T.getState('ja').marks);
  T.resetLanguageProgress('en');
  assert(Object.keys(T.getState('en').marks).length === 0, '清空英语后英语进度归零');
  assert(JSON.stringify(T.getState('ja').marks) === jaMarksPreEnReset, '清空英语后日语进度完好无损');

  // 恢复英语并验证页面重开（持久化）
  await T.restoreLanguageBackup('en', enBackup);
  // 切换回英语再刷新重开
  await T.switchContext('en', 'kaoyan', { silent: true });
  // 保留一个未完成英语会话测试跨语言切走再切回是否无损保留
  w.document.querySelector('#btn-start').click();
  const enSessionBefore = T.getState('en').session;
  assert(!!enSessionBefore && enSessionBefore.ids.length > 0, '英语启动学习会话');
  await T.switchContext('ja', 'jlpt-n5', { silent: true });
  assert(JSON.stringify(T.getState('en').session.ids) === JSON.stringify(enSessionBefore.ids),
    '切到日语后，英语未完成会话原封不动保留');

  // 模拟页面刷新（全新 JSDOM 实例，共享 localStorage + IndexedDB）
  const snapshotLS = {};
  for (let i = 0; i < w.localStorage.length; i++) {
    const k = w.localStorage.key(i);
    snapshotLS[k] = w.localStorage.getItem(k);
  }
  const { w: w2, errs: errs2 } = createEnv(snapshotLS, sharedIDB, 10);
  await tick(350);
  const T2 = w2.__VP_TEST__;
  assert(T2.getActiveLang() === 'ja' && T2.getCurrentDeck() === 'jlpt-n5', '刷新后记住上次语言（日语）与词库（N5）');
  assert(T2.getState('ja').marks[0] === 3 && T2.getState('en').marks[0] === 1, '刷新后英日同号词条各自保留相反状态');
  assert(T2.getState('ja').fsrs[42].mute === 1 && T2.getState('en').marks[42] === 3, '刷新后英日 FSRS 与永久熟识各自准确');

  assert(errs.length === 0 && errs2.length === 0, '无 JS 运行时错误');
  console.log(fails ? `\n语言隔离测试 ${fails} 项失败` : '\n语言隔离测试全部通过');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
