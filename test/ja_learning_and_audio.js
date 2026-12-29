// P3 日语学习体验、FSRS 适配与多语言发音测试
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
const assert = (c, m) => { if (!c) { console.error('✗', m); fails++; } else console.log('✓', m); };
const tick = ms => new Promise(r => setTimeout(r, ms || 0));

function createEnv() {
  const dom = new JSDOM(rawHtml, { runScripts: 'outside-only', url: 'https://ja.test/', pretendToBeVisual: true });
  const w = dom.window;
  w.scrollTo = () => {};
  w.confirm = () => true;
  w.indexedDB = new fakeIDB.IDBFactory();
  w.IDBKeyRange = fakeIDB.IDBKeyRange;

  // Mock Web Speech API + Audio
  const spoken = [];
  let cancelled = 0;
  let mockVoices = [];
  const voiceListeners = [];
  w.SpeechSynthesisUtterance = function (text) {
    this.text = text;
    this.lang = '';
    this.rate = 1;
    this.voice = null;
    this.onend = null;
    this.onerror = null;
  };
  w.speechSynthesis = {
    getVoices: () => mockVoices,
    speak: u => { spoken.push({ text: u.text, lang: u.lang, voice: u.voice ? u.voice.name : null }); if (u.onend) setTimeout(u.onend, 5); },
    cancel: () => { cancelled++; },
    addEventListener: (ev, fn) => { if (ev === 'voiceschanged') voiceListeners.push(fn); }
  };
  const triggerVoices = (list) => { mockVoices = list; voiceListeners.forEach(fn => fn()); };

  const playedUrls = [];
  w.Audio = function (url) {
    this.url = url;
    this.onended = null;
    this.onerror = null;
    this.pause = () => {};
    this.play = () => { playedUrls.push(url); return Promise.resolve(); };
  };

  let online = true;
  Object.defineProperty(w.navigator, 'onLine', { get: () => online, configurable: true });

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

  w.eval(dataSrc);
  w.eval(audioSrc);
  w.eval(appSrc);
  return { w, spoken, playedUrls, getCancelled: () => cancelled, triggerVoices, setOnline: v => { online = v; }, errs };
}

(async function () {
  const { w, spoken, playedUrls, getCancelled, triggerVoices, setOnline, errs } = createEnv();
  await tick(350);
  const $ = s => w.document.querySelector(s);
  const T = w.__VP_TEST__;
  const A = w.VocabAudio;

  // 1. 切换到日语 N1 累计模式并验证 5 个级别累计加载（以 KV_DECKS 清单为准）
  const jaDecks = (w.KV_DECKS || []).filter(d => d.lang === 'ja');
  const expectedTotal = jaDecks.reduce((s, d) => s + d.count, 0);
  const okN1Cum = await T.switchContext('ja', 'jlpt-n1', { scope: 'cumulative', silent: true });
  assert(okN1Cum && T.getWords().length >= jaDecks.find(d => d.id === 'jlpt-n5').count && T.getWords().length <= expectedTotal,
    `日语累计 N1 载入 ${T.getWords().length} 个唯一学习项（清单合计 ${expectedTotal}）`);

  // 验证首页适配：隐藏英语派生卡与穿插派生开关
  assert($('#deriv-bonus-card').hidden, '日语模式隐藏额外掌握派生词卡片');
  assert($('.painless-deriv-switch').hidden, '日语模式隐藏穿插派生词开关');
  assert($('#home-hero-label').textContent.includes('参考词'), '日语首页主标题显示「参考词」');
  assert($('#btn-reset').textContent.includes('清空日语进度'), '设置页清空按钮明确写「清空日语进度」');

  // 2. 验证同形异读「開く(あく)」与「開く(ひらく)」及「明日(あした)/(あす)」均独立存在
  const akuIds = T.findWords('開く');
  assert(akuIds.length === 2, '词面「開く」检索返回 2 个独立学习项');
  const aku = T.getWordById(akuIds[0]);
  const hiraku = T.getWordById(akuIds[1]);
  assert(aku.r !== hiraku.r && new Set([aku.r, hiraku.r]).size === 2, `「開く」两读独立: ${aku.r} / ${hiraku.r}`);

  // 3. 验证单词列表平片假名检索互通（搜 "あぱーと" 命中 "アパート"）
  w.document.querySelector('.tab[data-view="list"]').click();
  $('#list-search').value = 'あぱーと';
  $('#list-search').dispatchEvent(new w.Event('input', { bubbles: true }));
  assert($('#list-body').textContent.includes('アパート'), '日语词表支持平假名检索片假名外来语');
  $('#list-search').value = '';
  $('#list-search').dispatchEvent(new w.Event('input', { bubbles: true }));

  // 4. 验证多语言发音严格规则（默认允许在线日语语音、优先神经音色、voiceschanged 异步重试、拒绝 en/zh 冒充 ja、离线禁用在线音、真人优先与失败回退）
  assert(T.getDevice().jaAllowOnlineVoice === true, '默认允许联网回退至浏览器内置在线日语语音');

  // 4a-0. 初始语音列表为空时等待 voiceschanged 异步重试并回调 onResult
  triggerVoices([]);
  spoken.length = 0;
  let asyncRes = null;
  const pendingRes = A.speakWord(aku, 'ja', { allowOnlineVoice: true, onResult: r => { asyncRes = r; } });
  assert(pendingRes.ok && pendingRes.source === 'pending', '语音列表尚未就绪时进入异步等待而非立刻报错');
  triggerVoices([{ name: 'Microsoft Nanami Online (Natural)', lang: 'ja-JP', localService: false }]);
  assert(!!asyncRes && asyncRes.ok && asyncRes.source === 'online' && spoken[0].text === aku.r,
    'voiceschanged 到达后自动重试朗读并回调结果');

  // 4a. 仅有英语和中文声音 -> 绝不能冒充日语
  triggerVoices([
    { name: 'English US', lang: 'en-US', localService: true },
    { name: 'Chinese CN', lang: 'zh-CN', localService: true }
  ]);
  const resNoJa = A.speakWord(aku, 'ja');
  assert(!resNoJa.ok && resNoJa.source === 'unavailable' && resNoJa.fallbackText === aku.r,
    '无日语声音时拒绝使用英语/中文声音冒充，并回退显示假名读音');

  // 4b. 仅有远程日语声音 -> 关闭开关时禁止，开启且联网时优先选择自然神经语音
  triggerVoices([
    { name: 'Other JA Remote', lang: 'ja-JP', localService: false },
    { name: 'Microsoft Nanami Online (Natural)', lang: 'ja-JP', localService: false },
    { name: 'English US', lang: 'en-US', localService: true }
  ]);
  const resRemoteBlocked = A.speakWord(aku, 'ja', { allowOnlineVoice: false });
  assert(!resRemoteBlocked.ok && resRemoteBlocked.message.includes('在线日语语音'), '显式关闭在线开关时不请求远程日语语音');
  setOnline(false);
  const resOfflineBlocked = A.speakWord(aku, 'ja', { allowOnlineVoice: true });
  assert(!resOfflineBlocked.ok && resOfflineBlocked.message.includes('离线'), '离线状态即使开启在线语音也不发起远程请求');
  setOnline(true);
  spoken.length = 0;
  const resOnlineOk = A.speakWord(aku, 'ja', { allowOnlineVoice: true });
  assert(resOnlineOk.ok && resOnlineOk.source === 'online' && resOnlineOk.voiceName.includes('Nanami') && spoken[0].text === aku.r,
    `允许在线且联网时优先使用自然在线日语语音朗读核定假名 (${resOnlineOk.voiceName})`);

  // 用户手动取消勾选「允许使用在线日语语音」后应记录 jaVoiceUserSet
  const onlineCb = $('#set-ja-online');
  onlineCb.checked = false;
  onlineCb.dispatchEvent(new w.Event('change', { bubbles: true }));
  assert(T.getDevice().jaAllowOnlineVoice === false && T.getDevice().jaVoiceUserSet === true,
    '手动关闭在线日语语音后持久化用户偏好');
  onlineCb.checked = true;
  onlineCb.dispatchEvent(new w.Event('change', { bubbles: true }));

  // 4c. 存在本地日语声音 -> 优先本地且分别正确朗读 あく / ひらく / あした / あす
  triggerVoices([
    { name: 'Google Japanese', lang: 'ja-JP', localService: false },
    { name: 'Microsoft Haruka', lang: 'ja-JP', localService: true }
  ]);
  spoken.length = 0;
  const rAku = A.speakWord(aku, 'ja', { allowOnlineVoice: true });
  const rHiraku = A.speakWord(hiraku, 'ja', { allowOnlineVoice: true });
  assert(rAku.source === 'local' && rAku.voiceName === 'Microsoft Haruka', '本地日语声音优先于远程在线声音');
  assert(spoken[0].text === aku.r && spoken[1].text === hiraku.r, '同形异读朗读分别传入 あく 与 ひらく');

  const ashita = T.getWordById(T.findWords('明日').find(id => T.getWordById(id).r === 'あした'));
  const asu = T.getWordById(T.findWords('明日').find(id => T.getWordById(id).r === 'あす'));
  spoken.length = 0;
  A.speakWord(ashita, 'ja');
  A.speakWord(asu, 'ja');
  assert(spoken[0].text === 'あした' && spoken[1].text === 'あす', '明日两读朗读分别传入 あした 与 あす');

  // 4d. 例句朗读使用 jaRead（保留句中实际读音与活用）
  spoken.length = 0;
  A.speakExample(asu.s[0].e[0], 'ja');
  assert(spoken[0].text === asu.s[0].e[0].jaRead && spoken[0].text.includes('あす'), '例句朗读使用 jaRead 保留句中实际读音');

  // 4e. 已核验真人录音优先于本地 TTS，且录音失败时回退至 TTS 并触发 onResult
  A.registerAudioManifest('ja', {
    [`${aku.id}:${aku.r}`]: { url: '/audio/ja/aku.mp3', kind: 'human', verified: true }
  });
  playedUrls.length = 0;
  const rHuman = A.speakWord(aku, 'ja');
  assert(rHuman.ok && rHuman.source === 'human' && playedUrls[0] === '/audio/ja/aku.mp3',
    '已核验真人录音优先于本地 TTS');
  const origAudio = w.Audio;
  w.Audio = function () {
    this.pause = () => {};
    this.play = () => Promise.reject(new Error('network blocked'));
  };
  let fbResult = null;
  spoken.length = 0;
  A.speakWord(aku, 'ja', { onResult: r => { fbResult = r; } });
  await tick(20);
  assert(!!fbResult && fbResult.ok && fbResult.source === 'local' && spoken[0].text === aku.r,
    '公开录音播放失败时自动回退至 TTS 并回调 onResult');
  w.Audio = origAudio;
  A.clearAudioManifest('ja');
  w.eval(fs.readFileSync('www/decks/ja_audio_manifest.js', 'utf8'));

  // 5. 切到 N5 并测试学习卡渲染、读音独立揭示、纯假名隐藏按钮、折叠暂停计时与 FSRS 适配
  await T.switchContext('ja', 'jlpt-n5', { scope: 'level', silent: true });
  w.document.querySelector('#set-ja-reading').value = 'hide';
  w.document.querySelector('#set-ja-reading').dispatchEvent(new w.Event('change', { bubbles: true }));
  w.document.querySelector('.tab[data-view="home"]').click();
  $('#inp-painless-limit').value = '26';
  $('#inp-painless-limit').dispatchEvent(new w.Event('change', { bubbles: true }));
  $('#btn-start').click();

  assert(!$('#btn-ja-speak'), '日语卡片不再重复放置「听发音」按钮（统一复用底部发音栏）');
  assert($('#btn-quit').querySelector('svg') && $('#btn-quit').getAttribute('aria-label') === '结束本轮',
    '结束本轮按钮使用图形图标并保留无障碍标签');
  assert($('#reveal-hint').textContent === '轻点卡片看释义 · 左右滑动切换单词', '日语与英语卡片底部提示文案一致');
  assert(!$('#card-context').hidden, '日语卡片正面显示短语境提示');

  // 测试看读音不触发翻开释义，支持 R 快捷键，底部发音栏朗读日语假名，且切卡停止旧音频
  const cancelBefore = getCancelled();
  const readBtn = $('#btn-ja-reading');
  assert(readBtn.querySelectorAll('svg').length === 2, '读音切换按钮使用眼睛/隐藏 SVG 双图标');
  const firstJaWord = T.getWordById(T.getState('ja').session.ids[T.getState('ja').session.pos]);
  assert(!!firstJaWord, '日语本轮首卡有效');
  if (!readBtn.hidden) {
    assert(!$('#card-ja-phon').hidden, '含汉字词显示统一音标槽位 #card-ja-phon');
    readBtn.click();
    assert(!$('#card-reading').hidden && $('#card-detail').hidden, '点击「看读音」仅揭示假名，不翻开释义');
    assert(readBtn.getAttribute('aria-pressed') === 'true' && readBtn.getAttribute('aria-label') === '隐藏读音' && readBtn.querySelectorAll('svg').length === 2,
      '切换读音后保留双图标并更新 aria-pressed / aria-label');
    const tr = T.getCardTrack();
    assert(tr.readingRevealed === true, '记录读音揭示状态');
    // 读音揭示但未翻开释义 -> 评分不会判定为词义遗忘 (1)
    const out = T.inferJapanesePainlessRating(tr, tr.shownAt + 2000);
    assert(out.rating === 3 && out.weakReading === 1 && out.weakMeaning === 0,
      '看读音后未看释义：记 weakReading，不误判词义遗忘');
    // 验证 R 快捷键可收起/展开读音
    $('#card').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'r', bubbles: true }));
    assert($('#card-reading').hidden && readBtn.getAttribute('aria-pressed') === 'false', '按 R 键可收起读音');
    $('#card').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'r', bubbles: true }));
    assert(!$('#card-reading').hidden && readBtn.getAttribute('aria-pressed') === 'true', '再次按 R 键可显示读音');
  }
  spoken.length = 0;
  $('#btn-speak-painless').click();
  assert(spoken.length > 0 && spoken[0].text === firstJaWord.r,
    `底部统一发音按钮朗读当前日语词核定假名 (${firstJaWord.r})`);

  // 测试折叠构词区暂停计时 & 统一 .outline / .fold 样式类 & 例句图形朗读按钮
  $('#card').click();
  assert(!$('#card-detail').hidden, '轻点卡片展开日语释义');
  const exSpeakBtn = $('#card-detail .btn-ex-speak');
  assert(!!exSpeakBtn && !!exSpeakBtn.querySelector('svg') && exSpeakBtn.getAttribute('aria-label') === '朗读例句' && !exSpeakBtn.textContent.includes('听例句'),
    '例句朗读按钮改为喇叭图形图标（无「听例句」纯文字）');
  assert($('#card-detail').querySelector('.outline') && $('#card-detail').innerHTML.includes('参考释义'),
    '日语展开释义复用英语 .outline（参考释义）样式');
  assert($('#card-detail').querySelectorAll('details.fold.ja-fold').length >= 1,
    '日语折叠区块复用英语 .fold 样式类');
  assert($('#card-detail').innerHTML.includes('数据来源与许可'),
    '展开释义含可折叠数据来源区块');
  const morphFold = $('#card-detail details[data-fold="morph"]');
  if (morphFold) {
    morphFold.open = true;
    morphFold.dispatchEvent(new w.Event('toggle', { bubbles: false }));
    assert(T.getCardTrack().pauseStartedAt > 0, '展开构词折叠区时暂停评分计时');
    morphFold.open = false;
    morphFold.dispatchEvent(new w.Event('toggle', { bubbles: false }));
    assert(T.getCardTrack().pauseStartedAt === 0, '收起折叠区后恢复计时');
  }

  // 滑到下一张停止旧音频
  $('#btn-next').click();
  assert(getCancelled() > cancelBefore, '切换卡片时停止旧音频');

  // 遍历验证本轮所有 N5 卡片均可正常渲染（无运行时错误）且首次均不能直接毕业为熟悉
  const seenPureKanaHidden = { ok: false };
  for (let step = 0; step < 25; step++) {
    const cw = T.getWords().find(x => x.w === $('#card-word').textContent);
    if (cw && cw.w === cw.r && $('#btn-ja-reading').hidden && $('#card-ja-phon').hidden) seenPureKanaHidden.ok = true;
    $('#btn-next').click();
  }
  assert(seenPureKanaHidden.ok, '纯假名词隐藏重复的「看读音」按钮与音标槽位');
  assert(!$('#study-done').hidden, 'N5 全部 26 词无痛试学完整走通并展示 Stella 总结');

  // 验证没有词条在首次学习就毕业成「熟悉」
  const jaState = T.getState('ja');
  const firstShotKnown = Object.values(jaState.marks).filter(v => v === 1).length;
  assert(firstShotKnown === 0, '新词首次滑过禁止直接判为熟悉（全部待二次确认）');

  // 验证 weakReading 标志位可通过 b16 二进制同步完整往返
  const anyWeak = Object.entries(jaState.fsrs).find(([, c]) => c.weakReading === 1);
  if (anyWeak) {
    const [wid, card] = anyWeak;
    const dec = T.decodeFsrsBinaryV3(T.encodeFsrsBinaryV3({ [wid]: card }));
    assert(dec[wid] && dec[wid].weakReading === 1, 'weakReading 薄弱项通过 b16 完整往返');
  }

  // 导出验证（日语导出包含假名、级别和来源许可）
  w.document.querySelector('.tab[data-view="export"]').click();
  w.document.querySelector('#chips-export .chip[data-set="marked"]').click();
  const expText = $('#export-preview').textContent;
  assert(expText.includes('日语参考词汇') && expText.includes('CC BY-SA 4.0'),
    '日语导出包含级别、读音与数据来源许可信息');

  // 验证 advanced 日语词表筛选芯片与标签展示（易混·同形、复合动词、自他动词、待补读音、多义词）
  await T.switchContext('ja', 'jlpt-n1', { scope: 'cumulative', silent: true });
  // 若本轮随机首卡恰为纯假名词未触发看读音，补一条确定的 weakReading 记录以确保筛选断言稳定
  const hasWeak = Object.values(T.getState('ja').fsrs || {}).some(c => c && c.weakReading === 1);
  if (!hasWeak) {
    const akuId = T.findWords('開く')[0];
    T.setFsrsFor('ja', akuId, { s: 2, d: 5, due: Date.now() + 86400000, last: Date.now(), reps: 1, lapses: 0, st: 1, weakReading: 1 });
  }
  w.document.querySelector('.tab[data-view="list"]').click();
  await tick(30);
  const jaChips = [...w.document.querySelectorAll('#chips-filter .chip')].map(c => c.dataset.filter);
  assert(['weakReading', 'false_friend', 'compound_verb', 'transitivity_pair', 'polysemous'].every(f => jaChips.includes(f)),
    '日语词表包含 待补读音/易混·同形/复合动词/自他动词/多义词 筛选芯片');
  w.document.querySelector('#chips-filter .chip[data-filter="false_friend"]').click();
  assert($('#list-body').textContent.includes('手紙') || $('#list-body').textContent.includes('新聞') || $('#list-body').textContent.includes('娘'),
    '「易混·同形」筛选命中日中同形异义词');
  w.document.querySelector('#chips-filter .chip[data-filter="compound_verb"]').click();
  assert($('#list-body').querySelectorAll('.li').length > 0, '「复合动词」筛选命中复合动词');
  w.document.querySelector('#chips-filter .chip[data-filter="weakReading"]').click();
  assert($('#list-body').querySelectorAll('.li').length > 0, '「待补读音」筛选命中本轮读音薄弱项');
  w.document.querySelector('#chips-filter .chip[data-filter="all"]').click();

  // 验证 Wikimedia Commons 真人词音清单已懒加载并可解析学校(がっこう)
  await tick(40);
  const gakkouId = T.findWords('学校')[0];
  const gakkou = gakkouId !== undefined ? T.getWordById(gakkouId) : null;
  const gMeta = gakkou && A.getWordAudioMeta ? A.getWordAudioMeta(gakkou, 'ja') : null;
  assert(!!gMeta && gMeta.kind === 'human' && /CC BY-SA/i.test(gMeta.license || ''),
    'Wikimedia Commons CC BY-SA 4.0 真人词音可被 VocabAudio 正确解析（学校/がっこう）');

  // 验证详情弹层展示日中同形异义警告提示（不隐藏在折叠区中）
  const tegamiId = T.findWords('手紙').find(id => (T.getWordById(id) || {}).r === 'てがみ');
  if (tegamiId !== undefined) {
    w.document.querySelector('#chips-filter .chip[data-filter="false_friend"]').click();
    const row = w.document.querySelector(`#list-body .li[data-i="${tegamiId}"] .li-main`) || w.document.querySelector(`#list-body .li[data-i="${tegamiId}"]`);
    if (row) row.click();
    await tick(30);
    const allModals = [...w.document.querySelectorAll('.modal')];
    const wm = allModals.find(m => m.innerHTML.includes('modal-word') && m.innerHTML.includes('手紙'));
    const wmHtml = (wm && wm.innerHTML) || '';
    assert(wmHtml.includes('日中同形异义') && wmHtml.includes('ja-note-box'),
      '日中同形异义词详情直接展示标签与提示框');
    const closeWm = wm && wm.querySelector('.modal-close');
    if (closeWm) closeWm.click();
  }

  // 6. 验证英语例句朗读按钮、英语在线自然音色优先、离线/关闭开关回退本地与运行时错误回退
  await T.switchContext('en', 'kaoyan', { silent: true });
  triggerVoices([
    { name: 'Microsoft Zira Desktop', lang: 'en-US', localService: true },
    { name: 'Microsoft Aria Online (Natural)', lang: 'en-US', localService: false }
  ]);
  setOnline(true);
  // 联网+默认允许在线：英语自动优选自然在线音色
  spoken.length = 0;
  const enAutoOnline = A.speakWord({ w: 'hello' }, 'en', { allowOnlineVoice: true });
  assert(enAutoOnline.ok && enAutoOnline.source === 'online' && enAutoOnline.voiceName.includes('Aria'),
    `英语联网时优先选择自然在线音色 (${enAutoOnline.voiceName})`);

  // 关闭在线开关或离线时自动回退到本地语音
  const enOffFallback = A.speakWord({ w: 'hello' }, 'en', { allowOnlineVoice: false });
  assert(enOffFallback.ok && enOffFallback.source === 'local' && enOffFallback.voiceName.includes('Zira'),
    '英语关闭在线开关时自动回退本地语音 (Zira)');
  setOnline(false);
  const enOfflineFallback = A.speakWord({ w: 'hello' }, 'en', { allowOnlineVoice: true });
  assert(enOfflineFallback.ok && enOfflineFallback.source === 'local' && enOfflineFallback.voiceName.includes('Zira'),
    '英语离线时自动回退本地语音 (Zira)');

  // 选中特定在线音色后离线仍自动回退到本地英语语音
  const enVoiceSel = $('#set-en-voice');
  enVoiceSel.value = 'Microsoft Aria Online (Natural)';
  enVoiceSel.dispatchEvent(new w.Event('change', { bubbles: true }));
  assert(T.getDevice().enVoiceName === 'Microsoft Aria Online (Natural)', '英语声音偏好持久化');
  const enSelOffline = A.speakWord({ w: 'hello' }, 'en', { voiceName: T.getDevice().enVoiceName, allowOnlineVoice: true });
  assert(enSelOffline.ok && enSelOffline.source === 'local' && enSelOffline.voiceName.includes('Zira'),
    '已选在线英语音色在离线时自动回退本地语音');
  enVoiceSel.value = '';
  enVoiceSel.dispatchEvent(new w.Event('change', { bubbles: true }));
  setOnline(true);

  // 运行时 online TTS 触发 onerror 自动回退到本地语音并回调 onResult
  const origSpeak = w.speechSynthesis.speak;
  let speakCall = 0;
  w.speechSynthesis.speak = u => {
    speakCall++;
    spoken.push({ text: u.text, lang: u.lang, voice: u.voice ? u.voice.name : null });
    if (speakCall === 1 && u.onerror) setTimeout(() => u.onerror({ error: 'network' }), 5);
    else if (u.onend) setTimeout(u.onend, 5);
  };
  let rtFallbackRes = null;
  spoken.length = 0;
  A.speakWord({ w: 'fallback' }, 'en', { allowOnlineVoice: true, onResult: r => { rtFallbackRes = r; } });
  await tick(30);
  w.speechSynthesis.speak = origSpeak;
  assert(!!rtFallbackRes && rtFallbackRes.ok && rtFallbackRes.source === 'local' && rtFallbackRes.voiceName.includes('Zira'),
    '在线英语语音运行时报错自动回退到本地语音并回调 onResult');

  // 英语卡片展开后例句旁渲染图形朗读按钮并能朗读英文例句
  w.document.querySelector('.tab[data-view="home"]').click();
  $('#btn-start').click();
  $('#card').click();
  const enExBtn = $('#card-detail .btn-ex-speak[data-en]');
  assert(!!enExBtn && !!enExBtn.querySelector('svg') && enExBtn.getAttribute('aria-label') === '朗读例句',
    '英语卡片例句旁渲染图形朗读按钮');
  if (enExBtn) {
    spoken.length = 0;
    enExBtn.click();
    assert(spoken.length > 0 && spoken[0].text === enExBtn.dataset.en && spoken[0].lang === 'en-US',
      '点击英语例句喇叭按钮朗读对应英文例句');
  }
  $('#btn-quit').click();

  // 确认 Stella 与英语完全隔离
  assert(Object.keys(T.getState('en').marks).length === 0, '完成日语试学与英语发音测试后英语进度仍为空');
  assert(errs.length === 0, '无 JS 运行时错误' + (errs.length ? ': ' + errs[0] : ''));

  console.log(fails ? `\nP3 日语学习与发音测试 ${fails} 项失败` : '\nP3 日语学习与发音测试全部通过');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
