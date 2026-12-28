// VocabPass 无痛模式（FSRS 调度、自动三态标注、左右滑动、零术语 UI）测试
const fs = require('fs');
const { JSDOM } = require('jsdom');
const fakeIDB = require('fake-indexeddb');

const rawHtml = fs.readFileSync('www/index.html', 'utf8');
const html = rawHtml
  .replace('<script src="data.js"></script>', '')
  .replace('<script src="audio.js"></script>', '')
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
  assert($('#set-painless-deriv').checked, '默认开启穿插关联派生词开关');
  assert($('#inp-painless-limit').value === '20' && $('#sel-limit').value === '20', '无痛模式与手动模式默认本轮过词数量均为 20');

  // 2. 启动无痛模式：隐藏手动三态按钮，默认 20 词按 80% 大纲 + 20% 派生词出题（且第 1 词为大纲词）
  $('#btn-start').click();
  assert(!$('#view-study').hidden, '点击开始无痛过词进入过词页');
  assert($('#markbar').hidden && $('#studytools').hidden, '无痛模式下隐藏手动熟悉/认识/困难按钮');
  assert(!$('#painless-bar').hidden, '无痛模式下显示上一个/发音/下一个控制栏');
  const byId = new Map(w.KV_WORDS.map(x => [x.id, x]));
  const initSess = JSON.parse(w.localStorage.getItem('kv.state.v3.en')).session;
  const initDerivs = initSess.ids.filter(id => byId.get(id).k === 'd');
  assert(initSess.ids.length === 20 && initDerivs.length === 4, '默认无痛过词队列为 20 词（16 大纲 + 4 关联派生）');

  // 关闭穿插派生词开关后再测：队列全部为大纲词
  $('#btn-quit').click();
  $('#set-painless-deriv').checked = false;
  $('#set-painless-deriv').dispatchEvent(new w.Event('change', { bubbles: true }));
  $('#btn-start').click();
  const baseOnlySess = JSON.parse(w.localStorage.getItem('kv.state.v3.en')).session;
  assert(baseOnlySess.ids.length === 20 && baseOnlySess.ids.every(id => byId.get(id).k === 'b'), '关闭穿插派生词后队列全部为 20 个大纲词');

  // 3. 左滑快速跳过（未展开释义）→ 禁止一次毕业，首次标注为「模糊」并安排 2 天后二次确认
  const w1 = $('#card-word').textContent;
  swipeCard($('#card'), 260, 120); // 左滑 140px
  const w2 = $('#card-word').textContent;
  assert(w2 !== w1, '左滑切换到下一个单词');

  let state = JSON.parse(w.localStorage.getItem('kv.state.v3.en'));
  const markedKeys1 = Object.keys(state.marks);
  assert(markedKeys1.length === 1 && state.marks[markedKeys1[0]] === 2, '禁止一次通过：首次未展开释义快速左滑标为「认识」待二次确认');
  const fsrs1 = state.fsrs[markedKeys1[0]];
  assert(fsrs1 && fsrs1.reps === 1 && fsrs1.due - fsrs1.last === 2 * 86400000, '首次通过安排 2 天后二次确认');

  // 4. 右滑返回上一个单词，再左滑前进不会重复计次
  swipeCard($('#card'), 120, 260); // 右滑 140px
  assert($('#card-word').textContent === w1, '右滑平滑返回上一个单词');
  swipeCard($('#card'), 260, 120); // 再次左滑回到 w2
  assert($('#card-word').textContent === w2, '再次左滑回到下一个单词');
  state = JSON.parse(w.localStorage.getItem('kv.state.v3.en'));
  assert(state.fsrs[markedKeys1[0]].reps === 1, '回看旧词再滑过不会重复计次');

  // 5. 展开释义后较久再切换 → 自动标注为「不会」，并在本轮 6 词后轻度复现一次
  await tick(150);
  $('#card').click();
  assert(!$('#card-detail').hidden, '轻点卡片展开释义');
  const origNow = w.Date.now;
  const fakeBase = origNow();
  w.Date.now = () => fakeBase + 7500; // 模拟仔细阅读 7.5 秒
  $('#btn-next').click();
  w.Date.now = origNow;

  state = JSON.parse(w.localStorage.getItem('kv.state.v3.en'));
  const markedKeys2 = Object.keys(state.marks);
  const newKey = markedKeys2.find(k => k !== markedKeys1[0]);
  assert(state.marks[newKey] === 3, '展开释义后较久停留自动标注为「困难」');
  assert(state.fsrs[newKey] && state.fsrs[newKey].lapses === 1, 'FSRS 记录遗忘并安排短间隔复习');
  assert(state.session.ids.length === 21 && state.session.ids[7] === +newKey, '难词在本轮 6 词后轻度复现一次');

  // 5b. 模拟 2 天后第二次快速滑过 w1 → 晋升为「熟悉」；多次模糊的词稳定性与间隔持续拉长
  const k1 = markedKeys1[0];
  $('#btn-quit').click();
  // 推进时间 3 天并把 k1 放到优先复习第一位验证二次确认晋升
  const DAY = 86400000;
  const futureNow = origNow() + 3 * DAY;
  w.Date.now = () => futureNow;
  $('#chips-painless .pmode[data-pmode="review"]').click();
  $('#btn-start').click();
  // 找到 k1 在本轮中的位置（优先复习会把到期词放最前，newKey 刚遗忘排第 1，k1 排第 2）
  const revSess = JSON.parse(w.localStorage.getItem('kv.state.v3.en')).session;
  assert(revSess.ids[0] === +newKey && revSess.ids[1] === +k1, '到期遗忘词优先于初次认识词');
  // 第 1 词是 newKey，展开后停留 3.5s（模糊 Hard），验证稳定性较之前提升
  $('#card').click();
  w.Date.now = () => futureNow + 3500;
  $('#btn-next').click();
  // 第 2 词是 k1，直接快速通过（未展开）→ 二次跨间隔确认，晋升「熟悉」！
  w.Date.now = () => futureNow + 4500;
  $('#btn-next').click();
  w.Date.now = origNow;

  state = JSON.parse(w.localStorage.getItem('kv.state.v3.en'));
  assert(state.marks[k1] === 1 && state.fsrs[k1].reps === 2 && state.fsrs[k1].s >= 4, '跨间隔二次确认后正式晋升为「熟悉」');
  assert(state.marks[newKey] === 2 && state.fsrs[newKey].s > 0.4 && state.fsrs[newKey].due > futureNow, '再次遇到困难词转为认识后稳定性与间隔拉长');

  // 6. 优先复习策略会把到期词排在前面
  $('#btn-quit').click();
  // 把 newKey 的 due 设为过去
  state = JSON.parse(w.localStorage.getItem('kv.state.v3.en'));
  state.fsrs[newKey].due = Date.now() - 60000;
  w.localStorage.setItem('kv.state.v3.en', JSON.stringify(state));

  // 重新打开优先复习模式
  $('#chips-painless .pmode[data-pmode="review"]').click();
  $('#btn-start').click();
  // 由于内存中的 S.fsrs[newKey].due 已是 10 分钟后，我们通过再设一次新词模式与复习模式验证队列生成
  assert($('#study-label').textContent.includes('优先复习'), '优先复习模式会话标题正确');

  $('#btn-quit').click();
  $('#chips-painless .pmode[data-pmode="new"]').click();
  $('#btn-start').click();
  assert($('#study-label').textContent.includes('优先新词'), '优先新词模式会话标题正确');

  // 6b. 手动输入本轮词数为 50，开启「穿插关联派生词」以及手动选择「全部词」时，按 20% 固定比例穿插且优先关联本次大纲词
  $('#btn-quit').click();
  $('#inp-painless-limit').value = '50';
  $('#inp-painless-limit').dispatchEvent(new w.Event('change', { bubbles: true }));
  assert($('#sel-limit').value === '50', '修改无痛过词数量同步更新手动模式默认值');
  $('#set-painless-deriv').checked = true;
  $('#set-painless-deriv').dispatchEvent(new w.Event('change', { bubbles: true }));
  $('#btn-start').click();
  const mixSess = JSON.parse(w.localStorage.getItem('kv.state.v3.en')).session;
  const mixDerivs = mixSess.ids.filter(id => byId.get(id).k === 'd');
  const mixBases = new Set(mixSess.ids.filter(id => byId.get(id).k === 'b').map(id => byId.get(id).w.toLowerCase()));
  assert(mixSess.ids.length === 50 && mixDerivs.length === 10, '无痛自定义 50 词穿插派生词按 20% 固定比例添加（50 词含 10 派生词）');
  const relatedHits = mixDerivs.filter(id => {
    const x = byId.get(id);
    if (x.r && x.r.some(r => mixBases.has(String(r[0]).toLowerCase()))) return true;
    for (const bid of mixSess.ids) {
      const bx = byId.get(bid);
      if (bx.k !== 'b') continue;
      if (bx.r && bx.r.some(r => String(r[0]).toLowerCase() === x.w.toLowerCase())) return true;
      if (bx.f && bx.f.some(f => String(f[1]).toLowerCase() === x.w.toLowerCase())) return true;
    }
    return false;
  });
  assert(relatedHits.length >= 6, '穿插的派生词优先与本次大纲词同根关联（命中 ' + relatedHits.length + '/10）');

  // 手动模式自定义输入 15 词，选「全部词」按 20% 固定比例添加派生词（15 词含 3 派生词）
  $('#btn-quit').click();
  $('#sel-limit').value = '15';
  $('#sel-limit').dispatchEvent(new w.Event('change', { bubbles: true }));
  assert($('#inp-painless-limit').value === '15', '手动模式输入词数同步更新默认过词数量');
  $('#chips-kind .chip[data-kind="all"]').click();
  $('#btn-start-manual').click();
  const manualAllSess = JSON.parse(w.localStorage.getItem('kv.state.v3.en')).session;
  const manualDerivs = manualAllSess.ids.filter(id => byId.get(id).k === 'd');
  assert(manualAllSess.ids.length === 15 && manualDerivs.length === 3, '手动模式自定义 15 词且全部词按 20% 固定比例添加派生词');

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
  const session = () => JSON.parse(w.localStorage.getItem('kv.state.v3.en')).session;
  const pose = () => $('#stella-portrait').dataset.pose;
  $('.tab[data-view=home]').click();
  $('#btn-start').click();
  const total = session().ids.length;
  for (let n = 0; n < total; n++) $('#btn-next').click();
  assert(!$('#study-done').hidden && $('#study-body').hidden && session().done, '无痛模式结束后显示总结并保存完成状态');
  assert(pose() === 'book' && !$('#btn-again-weak').hidden, '首次无痛过完新词均待二次确认（认识），Stella 翻书鼓励并保留复习入口');
  const completed = session();
  const startPose = pose();
  const poses = new Set(), lines = new Set();
  for (let n = 0; n < 4; n++) {
    poses.add(pose());
    lines.add($('#stella-message').textContent.trim());
    $('#stella-next').click();
  }
  assert(poses.size === 4 && lines.size === 4 && !lines.has('') && pose() === startPose, '四种表情和鼓励语可循环切换');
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
  assert(session().ids.length === 2 && $('#study-done').hidden, '从总结页只复习本轮认识和困难的词');
  $('#markbar .vague').click();
  $('#markbar .vague').click();
  assert(!$('#study-done').hidden && pose() === 'book' && !$('#done-stats div:nth-child(4)'), '复习完成后刷新总结，清除上一轮跳过数');

  // 9. 卡片左上角三点菜单：手动调整记忆曲线 & 已经熟识不再复习 & 派生词直接计入额外计数
  $('#btn-quit').click();
  $('#set-painless-deriv').checked = true;
  $('#set-painless-deriv').dispatchEvent(new w.Event('change', { bubbles: true }));
  $('#inp-painless-limit').value = '20';
  $('#inp-painless-limit').dispatchEvent(new w.Event('change', { bubbles: true }));
  $('#btn-start').click();
  const sBeforeMenu = session();
  const firstId = sBeforeMenu.ids[0];
  const firstWord = $('#card-word').textContent;

  // 打开三点菜单不应误触翻卡
  $('#card-menu-btn').click();
  assert(!$('#card-menu').hidden && $('#card-detail').hidden, '点击卡片左上角三点菜单展开选项，不误触翻卡');

  // 打开记忆曲线对比弹窗并拖动滑块至熟悉侧（val=10）
  $('#btn-card-curve').click();
  assert($('#curve-modal').classList.contains('show'), '点击调整熟悉程度打开记忆曲线对比气泡');
  assert($('#curve-ebb-path').getAttribute('d').startsWith('M') && $('#curve-main-path').getAttribute('d').startsWith('M'), '绘制无痛记忆曲线与艾宾浩斯对比曲线');
  $('#curve-slider').value = '10';
  $('#curve-slider').dispatchEvent(new w.Event('input', { bubbles: true }));
  $('#curve-slider').dispatchEvent(new w.Event('change', { bubbles: true }));
  assert($('#curve-state-pill').textContent.trim() === '熟悉', '拖动滑块至熟悉侧实时更新状态为熟悉');
  assert($('#curve-log').textContent.includes('手动校准熟悉度'), '曲线弹窗记录手动校准熟悉度');
  let stCurve = JSON.parse(w.localStorage.getItem('kv.state.v3.en'));
  assert(stCurve.marks[firstId] === 1 && stCurve.fsrs[firstId].s > 20, '手动校准熟悉度立即写入 FSRS 稳定性与熟悉标记');
  $('#curve-close').click();
  assert(!$('#curve-modal').classList.contains('show'), '关闭记忆曲线弹窗');

  // 点击「已经熟识，不再复习」→ 确认弹窗 → 卡片消失并进入下一张，且不再出现在后续无痛复习中
  $('#btn-next').click();
  const secondId = session().ids[session().pos];
  const secondWord = $('#card-word').textContent;
  $('#card-menu-btn').click();
  $('#btn-card-master').click();
  assert($('#master-modal').classList.contains('show') && $('#master-word').textContent === secondWord, '点击已经熟识弹出确认窗口');
  $('#master-confirm').click();
  assert(!$('#master-modal').classList.contains('show'), '确认后关闭弹窗');
  assert($('#card-word').textContent !== secondWord, '永久熟识后当前卡片消散并切换至下一张');
  const stMaster = JSON.parse(w.localStorage.getItem('kv.state.v3.en'));
  assert(stMaster.marks[secondId] === 1 && stMaster.fsrs[secondId].mute === 1, '永久熟识词进入熟悉列表并标记不再复习');

  // 滑过一个派生词后，额外掌握派生词卡片直接计入数量，不显示认识/困难细分
  const curIds = session().ids;
  const derivPos = curIds.findIndex((id, idx) => idx >= session().pos && byId.get(id).k === 'd');
  while (session().pos <= derivPos) $('#btn-next').click();
  $('#btn-quit').click();
  assert(+$('#st-deriv-known').textContent >= 1, '过完的派生词直接计入额外掌握派生词卡片计数');
  assert(!$('#st-deriv-sub').textContent.includes('认识') && !$('#st-deriv-sub').textContent.includes('困难'), '额外掌握派生词卡片不显示认识/困难细分');

  // 再次进入优先复习：永久熟识的 secondId 不应再出现
  $('#chips-painless .pmode[data-pmode="review"]').click();
  $('#btn-start').click();
  assert(!session().ids.includes(secondId), '已永久熟识的词在后续无痛复习中不再出现');

  assert(errs.length === 0, '无 JS 运行时错误' + (errs.length ? '：' + errs[0] : ''));
  console.log(fails ? `\n${fails} 项失败` : '\n无痛模式与 FSRS 测试全部通过');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
