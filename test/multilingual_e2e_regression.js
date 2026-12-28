// 综合端到端回归测试：全部 6 个英语词库 + 全部 5 个日语词库 + 跨语言数据绝对隔离
const fs = require('fs');
const { JSDOM } = require('jsdom');
const fakeIDB = require('fake-indexeddb');

const rawHtml = fs.readFileSync('www/index.html', 'utf8')
  .replace('<script src="data.js"></script>', '')
  .replace('<script src="audio.js"></script>', '')
  .replace('<script src="app.js"></script>', '');
const dataSrc = fs.readFileSync('www/data.js', 'utf8');
const audioSrc = fs.readFileSync('www/audio.js', 'utf8');
const appSrc = fs.readFileSync('www/app.js', 'utf8');

let fails = 0;
const t = (c, m) => { if (!c) { console.error('✗', m); fails++; } else console.log('✓', m); };
const tick = ms => new Promise(r => setTimeout(r, ms || 0));

function makeEnv() {
  const dom = new JSDOM(rawHtml, { runScripts: 'outside-only', url: 'https://e2e.test/', pretendToBeVisual: true });
  const w = dom.window;
  w.scrollTo = () => {};
  w.confirm = () => true;
  w.indexedDB = new fakeIDB.IDBFactory();
  w.IDBKeyRange = fakeIDB.IDBKeyRange;
  w.speechSynthesis = {
    getVoices: () => [
      { name: 'English US', lang: 'en-US', localService: true },
      { name: 'Haruka JP', lang: 'ja-JP', localService: true }
    ],
    speak: u => { if (u.onend) setTimeout(u.onend, 2); },
    cancel: () => {},
    addEventListener: () => {}
  };
  w.SpeechSynthesisUtterance = function (text) { this.text = text; this.lang = ''; };
  const errs = [];
  w.addEventListener('error', e => errs.push(e.message));
  const origCreate = w.document.createElement.bind(w.document);
  w.document.createElement = function (tag) {
    const el = origCreate(tag);
    if (tag === 'script') {
      Object.defineProperty(el, 'src', {
        set(v) {
          el._src = v;
          setTimeout(() => {
            const f = 'www/' + v.replace('./', '');
            if (fs.existsSync(f)) { w.eval(fs.readFileSync(f, 'utf8')); el.onload && el.onload(); }
            else el.onerror && el.onerror(new Error('404 ' + f));
          }, 3);
        },
        get() { return el._src; }
      });
    }
    return el;
  };
  w.eval(dataSrc);
  w.eval(audioSrc);
  w.eval(appSrc);
  return { w, errs };
}

(async function () {
  const { w, errs } = makeEnv();
  await tick(350);
  const $ = s => w.document.querySelector(s);
  const T = w.__VP_TEST__;

  // 1. 全部 6 个英语词库均可无损切换，且首页分母匹配 KV_DECKS.base
  const enDecks = w.KV_DECKS.filter(d => (d.lang || 'en') === 'en');
  t(enDecks.length === 6, '英语清单包含 6 个词库');
  for (const d of enDecks) {
    const ok = await T.switchContext('en', d.id, { silent: true });
    const homeTotal = $('#home-total').textContent.trim();
    t(ok && homeTotal === '/ ' + d.base, `英语词库 ${d.name} (${d.id}) 切换成功，首页分母 ${homeTotal}`);
  }
  await T.switchContext('en', 'kaoyan', { silent: true });
  T.setMarkFor('en', 0, 1);
  T.setMarkFor('en', 42, 3);
  T.setFsrsFor('en', 42, { s: 12, d: 5, due: Date.now() + 86400000, last: Date.now(), reps: 2, lapses: 1, st: 2, mute: 0, calibrated: 1 });

  // 2. 全部 5 个日语词库均可无损切换，累计 N1 = 7,808 唯一学习项
  const jaDecks = w.KV_DECKS.filter(d => d.lang === 'ja');
  t(jaDecks.length === 5, '日语清单包含 5 个 JLPT 级别');
  let jaSum = 0;
  for (const d of jaDecks) {
    jaSum += d.count;
    const ok = await T.switchContext('ja', d.id, { scope: 'level', silent: true });
    t(ok && $('#home-total').textContent.trim() === '/ ' + d.count,
      `日语词库 ${d.name} (${d.id}) 本级切换成功，分母 / ${d.count}`);
  }
  const okCum = await T.switchContext('ja', 'jlpt-n1', { scope: 'cumulative', silent: true });
  t(okCum && T.getWords().length === jaSum && jaSum === 7808,
    `日语 N1 累计模式无重合并全部 ${T.getWords().length} 条参考词`);

  // 3. 同编号 (0, 42) 跨语言设置完全相反状态并互不污染
  T.setMarkFor('ja', 0, 3);
  T.setMarkFor('ja', 42, 1);
  T.setFsrsFor('ja', 42, { s: 3600, d: 2, due: Date.now() + 9e9, last: Date.now(), reps: 6, lapses: 0, st: 2, mute: 1, weakReading: 1 });
  t(T.getState('en').marks[0] === 1 && T.getState('ja').marks[0] === 3, '同号 itemId=0 英日标记严格隔离 (1 vs 3)');
  t(T.getState('en').marks[42] === 3 && T.getState('ja').marks[42] === 1, '同号 itemId=42 英日标记严格隔离 (3 vs 1)');
  t(!T.getState('en').fsrs[42].mute && T.getState('ja').fsrs[42].mute === 1, '永久熟识归档跨语言隔离');
  t(T.getState('en').fsrs[42].calibrated === 1 && !T.getState('ja').fsrs[42].calibrated, '记忆曲线校准跨语言隔离');

  // 4. 分语言备份/恢复与错语言拒绝
  const enBak = T.buildLanguageBackup('en');
  const jaBak = T.buildLanguageBackup('ja');
  t(enBak.lang === 'en' && jaBak.lang === 'ja', '备份显式声明各自 lang');
  const badImport1 = await T.restoreLanguageBackup('ja', enBak);
  const badImport2 = await T.restoreLanguageBackup('en', jaBak);
  t(!badImport1.ok && !badImport2.ok, '双向拒绝错误语言备份导入');

  // 5. 清空日语不影响英语；清空英语不影响日语（恢复验证）
  const enSnap = JSON.stringify(T.getState('en').marks);
  await T.resetLanguageProgress('ja');
  t(Object.keys(T.getState('ja').marks).length === 0 && JSON.stringify(T.getState('en').marks) === enSnap,
    '清空日语后英语进度 100% 完整保留');
  const restoreJa = await T.restoreLanguageBackup('ja', jaBak);
  t(restoreJa.ok && T.getState('ja').marks[0] === 3, '日语备份恢复成功');

  const jaSnap = JSON.stringify(T.getState('ja').marks);
  await T.resetLanguageProgress('en');
  t(Object.keys(T.getState('en').marks).length === 0 && JSON.stringify(T.getState('ja').marks) === jaSnap,
    '清空英语后日语进度 100% 完整保留');
  const restoreEn = await T.restoreLanguageBackup('en', enBak);
  t(restoreEn.ok && T.getState('en').marks[0] === 1, '英语备份恢复成功');

  // 6. 词表搜索 + 无痛学习 + Stella 总结在 N1 累计模式下无崩溃
  w.document.querySelector('.tab[data-view="list"]').click();
  $('#list-search').value = '見送る';
  $('#list-search').dispatchEvent(new w.Event('input', { bubbles: true }));
  t($('#list-body').textContent.includes('見送る'), 'N1 全量 7,808 词汉字检索命中');
  $('#list-search').value = 'みおくる';
  $('#list-search').dispatchEvent(new w.Event('input', { bubbles: true }));
  t($('#list-body').textContent.includes('見送る'), 'N1 全量 7,808 词假名检索命中');

  w.document.querySelector('.tab[data-view="home"]').click();
  $('#inp-painless-limit').value = '5';
  $('#inp-painless-limit').dispatchEvent(new w.Event('change', { bubbles: true }));
  $('#btn-start').click();
  for (let s = 0; s < 5; s++) { $('#card').click(); $('#btn-next').click(); }
  t(!$('#study-done').hidden, '日语全量词库无痛过词完整走通并展示 Stella 总结');

  // 7. 导出与设置检查
  w.document.querySelector('.tab[data-view="export"]').click();
  w.document.querySelector('#chips-export .chip[data-set="marked"]').click();
  t($('#export-preview').textContent.includes('日语参考词汇'), '日语导出格式正确');
  t(errs.length === 0, '全程无 JS 运行时错误' + (errs.length ? ': ' + errs[0] : ''));

  console.log(fails ? `\n端到端回归测试 ${fails} 项失败` : '\n全部 6 英 + 5 日词库端到端回归测试全部通过');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
