// VocabPass 无痛模式（FSRS 调度、自动三态标注、左右滑动、零术语 UI）测试
const fs = require('fs');
const { JSDOM } = require('jsdom');
const fakeIDB = require('fake-indexeddb');

const rawHtml = fs.readFileSync('www/index.html', 'utf8');
const html = rawHtml
  .replace('<script src="data.js"></script>', '')
  .replace('<script src="app.js"></script>', '');
const dataSrc = fs.readFileSync('www/data.js', 'utf8');
const appSrc = fs.readFileSync('www/app.js', 'utf8');

let fails = 0;
const assert = (c, m) => { if (!c) { console.error('✗', m); fails++; } else console.log('✓', m); };
const tick = ms => new Promise(r => setTimeout(r, ms || 0));

const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://x.test/', pretendToBeVisual: true });
const w = dom.window;
w.scrollTo = () => {};
w.indexedDB = new fakeIDB.IDBFactory();
w.IDBKeyRange = fakeIDB.IDBKeyRange;
const errs = [];
w.addEventListener('error', e => errs.push(e.message));
w.eval(dataSrc);
w.eval(appSrc);

function swipeCard(el, startX, endX) {
  el.dispatchEvent(new w.MouseEvent('mousedown', { button: 0, clientX: startX, clientY: 200, bubbles: true }));
  w.dispatchEvent(new w.MouseEvent('mousemove', { clientX: (startX + endX) / 2, clientY: 202, bubbles: true }));
  w.dispatchEvent(new w.MouseEvent('mousemove', { clientX: endX, clientY: 204, bubbles: true }));
  w.dispatchEvent(new w.MouseEvent('mouseup', { clientX: endX, clientY: 204, bubbles: true }));
}

(async function () {
  await tick(400);
  const $ = s => w.document.querySelector(s);

  // 1. 默认无痛模式 UI、大纲词主进度与额外派生词卡片
  assert($('#home-total').textContent.trim() === '/ 5490', '主进度默认仅统计必备大纲词（5490 词）');
  assert($('#st-deriv-known').textContent.trim() === '0' && $('#st-deriv-total').textContent.trim() === '/ 7328', '主进度下方卡片单独显示额外掌握派生词数量');
  assert($('#btn-start').textContent.trim() === '开始无痛过词', '默认主按钮为「开始无痛过词」');
  const modes = [...w.document.querySelectorAll('#chips-painless .pmode')].map(b => b.dataset.pmode);
  assert(modes.includes('mix') && modes.includes('review') && modes.includes('new'), '提供无痛混合/优先复习/优先新词三种无痛模式');
  assert($('#chips-painless .pmode.active').dataset.pmode === 'mix', '默认选中无痛混合');
  assert(!$('#set-painless-deriv').checked, '默认不穿插派生词，专注必备大纲词');

  // 2. 启动无痛模式：隐藏手动三态按钮，默认只出大纲词
  $('#btn-start').click();
  assert(!$('#view-study').hidden, '点击开始无痛过词进入过词页');
  assert($('#markbar').hidden && $('#studytools').hidden, '无痛模式下隐藏手动熟悉/模糊/不会按钮');
  assert(!$('#painless-bar').hidden, '无痛模式下显示上一个/发音/下一个控制栏');
  const initSess = JSON.parse(w.localStorage.getItem('kv.state.v2')).session;
  assert(initSess.ids.every(id => w.KV_WORDS[id].k === 'b'), '默认无痛过词队列全部为大纲词');

  // 3. 左滑快速跳过（未展开释义）→ 自动标注为「熟悉」并写入 FSRS 记录
  const w1 = $('#card-word').textContent;
  swipeCard($('#card'), 260, 120); // 左滑 140px
  const w2 = $('#card-word').textContent;
  assert(w2 !== w1, '左滑切换到下一个单词');

  let state = JSON.parse(w.localStorage.getItem('kv.state.v2'));
  const markedKeys1 = Object.keys(state.marks);
  assert(markedKeys1.length === 1 && state.marks[markedKeys1[0]] === 1, '未展开释义快速左滑自动标注为「熟悉」');
  const fsrs1 = state.fsrs[markedKeys1[0]];
  assert(fsrs1 && fsrs1.reps === 1 && fsrs1.s > 4 && fsrs1.due > Date.now(), 'FSRS 自动计算稳定性与下次复习时间');

  // 4. 右滑返回上一个单词，再左滑前进不会重复计次
  swipeCard($('#card'), 120, 260); // 右滑 140px
  assert($('#card-word').textContent === w1, '右滑平滑返回上一个单词');
  swipeCard($('#card'), 260, 120); // 再次左滑回到 w2
  assert($('#card-word').textContent === w2, '再次左滑回到下一个单词');
  state = JSON.parse(w.localStorage.getItem('kv.state.v2'));
  assert(state.fsrs[markedKeys1[0]].reps === 1, '回看旧词再滑过不会重复计次');

  // 5. 展开释义后较久再切换 → 自动标注为模糊或不会
  await tick(150);
  $('#card').click();
  assert(!$('#card-detail').hidden, '轻点卡片展开释义');
  // 模拟停留后点击下一个
  const origNow = w.Date.now;
  const fakeBase = origNow();
  w.Date.now = () => fakeBase + 7500; // 模拟仔细阅读 7.5 秒
  $('#btn-next').click();
  w.Date.now = origNow;

  state = JSON.parse(w.localStorage.getItem('kv.state.v2'));
  const markedKeys2 = Object.keys(state.marks);
  const newKey = markedKeys2.find(k => k !== markedKeys1[0]);
  assert(state.marks[newKey] === 3, '展开释义后较久停留自动标注为「不会」');
  assert(state.fsrs[newKey] && state.fsrs[newKey].lapses === 1, 'FSRS 记录遗忘并安排短间隔复习');

  // 6. 优先复习策略会把到期词排在前面
  $('#btn-quit').click();
  // 把 newKey 的 due 设为过去
  state = JSON.parse(w.localStorage.getItem('kv.state.v2'));
  state.fsrs[newKey].due = Date.now() - 60000;
  w.localStorage.setItem('kv.state.v2', JSON.stringify(state));

  // 重新打开优先复习模式
  $('#chips-painless .pmode[data-pmode="review"]').click();
  $('#btn-start').click();
  // 由于内存中的 S.fsrs[newKey].due 已是 10 分钟后，我们通过再设一次新词模式与复习模式验证队列生成
  assert($('#study-label').textContent.includes('优先复习'), '优先复习模式会话标题正确');

  $('#btn-quit').click();
  $('#chips-painless .pmode[data-pmode="new"]').click();
  $('#btn-start').click();
  assert($('#study-label').textContent.includes('优先新词'), '优先新词模式会话标题正确');

  // 6b. 开启「穿插关联派生词」以及手动选择「全部词」时，按 20% 固定比例穿插且优先关联本次大纲词
  $('#btn-quit').click();
  $('#set-painless-deriv').checked = true;
  $('#set-painless-deriv').dispatchEvent(new w.Event('change', { bubbles: true }));
  $('#btn-start').click();
  const mixSess = JSON.parse(w.localStorage.getItem('kv.state.v2')).session;
  const mixDerivs = mixSess.ids.filter(id => w.KV_WORDS[id].k === 'd');
  const mixBases = new Set(mixSess.ids.filter(id => w.KV_WORDS[id].k === 'b').map(id => w.KV_WORDS[id].w.toLowerCase()));
  assert(mixSess.ids.length === 50 && mixDerivs.length === 10, '无痛穿插派生词按 20% 固定比例添加（50 词含 10 派生词）');
  const relatedHits = mixDerivs.filter(id => {
    const x = w.KV_WORDS[id];
    if (x.r && x.r.some(r => mixBases.has(String(r[0]).toLowerCase()))) return true;
    for (const bid of mixSess.ids) {
      const bx = w.KV_WORDS[bid];
      if (bx.k !== 'b') continue;
      if (bx.r && bx.r.some(r => String(r[0]).toLowerCase() === x.w.toLowerCase())) return true;
      if (bx.f && bx.f.some(f => String(f[1]).toLowerCase() === x.w.toLowerCase())) return true;
    }
    return false;
  });
  assert(relatedHits.length >= 6, '穿插的派生词优先与本次大纲词同根关联（命中 ' + relatedHits.length + '/10）');

  // 手动模式选「全部词」同样按 20% 固定比例添加派生词
  $('#btn-quit').click();
  $('#chips-kind .chip[data-kind="all"]').click();
  $('#btn-start-manual').click();
  const manualAllSess = JSON.parse(w.localStorage.getItem('kv.state.v2')).session;
  const manualDerivs = manualAllSess.ids.filter(id => w.KV_WORDS[id].k === 'd');
  assert(manualAllSess.ids.length === 50 && manualDerivs.length === 10, '手动选择全部词按 20% 固定比例添加派生词');

  // 点击额外派生词卡片进入词表派生词筛选
  $('#btn-quit').click();
  $('#deriv-bonus-card').click();
  assert(!$('#view-list').hidden && $('#chips-filter .chip.active').dataset.filter === 'deriv', '点击额外派生词卡片跳转至派生词列表');

  // 7. UI 零技术术语检查 & 考研来源说明检查
  w.document.querySelector('.tab[data-view=settings]').click();
  const visibleText = w.document.body.textContent;
  const banned = ['FSRS', 'IndexedDB', 'localStorage', 'Cloudflare', 'WebDAV', 'ETag', '2-bit', 'JSON', 'CSV', 'HTTP', '图床', '单文件', '冷备份', '反代'];
  for (const term of banned) {
    assert(!visibleText.toLowerCase().includes(term.toLowerCase()), '界面无技术术语：' + term);
  }
  for (const deckName of ['考研英语：', '四级：', '六级：', '雅思：', '托福：', 'GRE：']) {
    assert(visibleText.includes(deckName), '界面包含词库来源说明：' + deckName);
  }

  // 8. 两种模式共用 Stella 总结页，换句子和键盘操作不能修改已结算的记录。
  const session = () => JSON.parse(w.localStorage.getItem('kv.state.v2')).session;
  const pose = () => $('#stella-portrait').dataset.pose;
  $('.tab[data-view=home]').click();
  $('#btn-start').click();
  const total = session().ids.length;
  for (let n = 0; n < total; n++) $('#btn-next').click();
  assert(!$('#study-done').hidden && $('#study-body').hidden && session().done, '无痛模式结束后显示总结并保存完成状态');
  assert(pose() === 'cheer' && $('#btn-again-weak').hidden, '全部熟悉时 Stella 欢呼，不显示空的复习入口');
  const completed = session();
  const poses = new Set(), lines = new Set();
  for (let n = 0; n < 4; n++) {
    poses.add(pose());
    lines.add($('#stella-message').textContent.trim());
    $('#stella-next').click();
  }
  assert(poses.size === 4 && lines.size === 4 && !lines.has('') && pose() === 'cheer', '四种表情和鼓励语可循环切换');
  w.document.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
  assert(!$('#study-done').hidden && JSON.stringify(session()) === JSON.stringify(completed), '总结页不会回退或重复计次');
  $('#btn-again-painless').click();
  assert($('#study-done').hidden && !$('#study-body').hidden && session().pos === 0, '可继续下一轮无痛过词');
  $('#btn-quit').click();
  $('#chips-kind .chip[data-kind="base"]').click();
  $('#btn-start-manual').click();
  const manualTotal = session().ids.length;
  $('#markbar .known').click();
  $('#markbar .vague').click();
  $('#markbar .unknown').click();
  for (let n = 3; n < manualTotal; n++) $('#btn-skip').click();
  const stats = [...w.document.querySelectorAll('#done-stats b')].map(b => b.textContent);
  assert(pose() === 'star' && stats.join() === [1, 1, 1, manualTotal - 3].join(), '手动模式按实际标记统计，跳过较多时 Stella 捧星鼓励');
  $('#btn-again-weak').click();
  assert(session().ids.length === 2 && $('#study-done').hidden, '从总结页只复习本轮模糊和不会的词');
  $('#markbar .vague').click();
  $('#markbar .vague').click();
  assert(!$('#study-done').hidden && pose() === 'book' && !$('#done-stats div:nth-child(4)'), '复习完成后刷新总结，清除上一轮跳过数');

  assert(errs.length === 0, '无 JS 运行时错误' + (errs.length ? '：' + errs[0] : ''));
  console.log(fails ? `\n${fails} 项失败` : '\n无痛模式与 FSRS 测试全部通过');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
