// P4 JLPT N5/N4 词库数据质量与音频许可审计测试
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
let fails = 0;
const assert = (c, m) => { if (!c) { console.error('✗', m); fails++; } else console.log('✓', m); };

function loadShard(id) {
  const fp = path.join(ROOT, 'www', 'decks', `${id}.js`);
  const raw = fs.readFileSync(fp, 'utf8');
  let captured = null;
  const fakeWin = {
    __VP_REGISTER_DECK__: (k, p) => { captured = p; },
    KV_DECK_SHARDS: {}
  };
  new Function('window', raw)(fakeWin);
  return captured;
}

const CJK_RE = /[\u4e00-\u9fff]/;
const META_RE = /(?:尚未创建|尚未創建|对应的日语汉字有|音节.{0,4}[（(]|年级汉字|表外汉字|新字体汉字|旧字体形式|常用汉字|的另一种写法|的连用形|的命令形|的假设形|的仮定形|的关西写法|的截断形式|\[godan\]|\[ichidan\]|===|【|】)/;
const LATIN_WORD_RE = /[A-Za-z]{3,}/;
const TRAD_RE = /[國學語書買賣說長門開關間時間車馬鳥魚龍東風電頭飯飲館駅驛廣點體邊過還這進達選運鄰郵鐵銀錢鏡鐘響頁題願顔類飛餅餓鮮點齊齒齡誰]/;
const GLOSS_DIRTY_RE = /^(?:形动|动|名|形|副|代|叹|连|介|助|量|接|数|拟)\s|。\s+|\[|\]|[①②③④⑤]|^\d+[.．、]\s/;

const checkLevels = process.argv.slice(2).length ? process.argv.slice(2) : ['n5', 'n4', 'n3', 'n2', 'n1'];
const globalSeen = new Map();

const EXPECTED_MIN = { n5: 674, n4: 630, n3: 1658, n2: 1776, n1: 3070 };
for (const lvl of checkLevels) {
  const id = `jlpt-${lvl}`;
  const shard = loadShard(id);
  const words = (shard && shard.words) || [];
  const expectedMin = EXPECTED_MIN[lvl] || 1;

  assert(shard && shard.lang === 'ja' && shard.dataVersion === 3, `${id} 为 v3 日语分片`);
  assert(words.length >= expectedMin, `${id} 词条数量达标: ${words.length} >= ${expectedMin}`);

  const ids = new Set();
  const keys = new Set();
  let readingOk = 0, zhOk = 0, exOk = 0, jaReadOk = 0, srcOk = 0, metaBad = 0, enBad = 0, tradBad = 0, fakePitch = 0, dupKeys = 0, dupIds = 0, glossDirty = 0;

  for (const x of words) {
    if (ids.has(x.id)) dupIds++;
    ids.add(x.id);
    const k = `${x.w}|${x.r}`;
    if (keys.has(k)) dupKeys++;
    keys.add(k);
    if (globalSeen.has(k)) {
      console.error(`  cross-level dup: ${k} in ${globalSeen.get(k)} and ${lvl}`);
    } else {
      globalSeen.set(k, lvl);
    }
    if (x.r && x.r.trim()) readingOk++;
    const m = (x.m || '').trim();
    if (m && CJK_RE.test(m)) zhOk++;
    if (META_RE.test(m)) { metaBad++; console.error(`  meta noise: ${k} -> ${m}`); }
    if (LATIN_WORD_RE.test(m)) { enBad++; console.error(`  en leak: ${k} -> ${m}`); }
    if (TRAD_RE.test(m)) { tradBad++; console.error(`  trad char: ${k} -> ${m}`); }
    const allTexts = [m, ...((x.s || []).map(sn => (sn && sn.c) || ''))];
    const dirtyTxt = allTexts.find(t => GLOSS_DIRTY_RE.test((t || '').trim()));
    if (dirtyTxt) { glossDirty++; console.error(`  gloss dirty: ${k} -> ${dirtyTxt}`); }
    if (x.pitch !== undefined && x.pitch !== null && x.pitch !== '') fakePitch++;
    const exs = (x.s || []).flatMap(s => s.e || []);
    if (exs.length > 0 && exs.some(e => e.ja && e.zh)) exOk++;
    if (exs.length > 0 && exs.some(e => e.jaRead)) jaReadOk++;
    if (x.source && x.source.headword && x.source.gloss && x.source.example && x.license) srcOk++;
  }

  const n = words.length;
  assert(dupIds === 0 && dupKeys === 0, `${id} 无重复 ID / (w,r) 键`);
  assert(readingOk === n, `${id} 读音覆盖率 100% (${readingOk}/${n})`);
  assert(zhOk === n, `${id} 简体中文释义覆盖率 100% (${zhOk}/${n})`);
  assert(exOk === n, `${id} 双语例句覆盖率 100% (${exOk}/${n})`);
  assert(jaReadOk === n, `${id} 例句 jaRead 读音覆盖率 100% (${jaReadOk}/${n})`);
  assert(srcOk === n, `${id} 来源与许可追溯率 100% (${srcOk}/${n})`);
  assert(metaBad === 0, `${id} 无 Wiktionary 元数据噪声 (${metaBad})`);
  assert(enBad === 0, `${id} 无英文释义泄漏 (${enBad})`);
  assert(tradBad === 0, `${id} 无常见繁体字残留 (${tradBad})`);
  assert(glossDirty === 0, `${id} 无 Kaikki 释义脏串 (${glossDirty})`);
  assert(fakePitch === 0, `${id} 未编造音调标记 (${fakePitch})`);

  if (lvl === 'n5') {
    const aku = words.find(x => x.w === '開く' && x.r === 'あく');
    assert(!!aku, 'N5 包含「開く(あく)」学习项');
    const hashi1 = words.find(x => x.w === 'はし' && x.r === 'はし');
    const hashi2 = words.find(x => x.w === '橋' && x.r === 'はし');
    assert(!!hashi1 && !!hashi2 && hashi1.id !== hashi2.id, 'N5 同音词「はし(筷子)/(橋)」独立存在');
    const yuumei = words.find(x => x.w === '有名' && x.r === 'ゆうめい');
    assert(!!yuumei && !/^动\s/.test(yuumei.m || '') && !(yuumei.m || '').includes('有名无实'),
      `N5「有名」释义已清理: ${yuumei && yuumei.m}`);
    const kouban = words.find(x => x.w === '交番' && x.r === 'こうばん');
    assert(!!kouban && (kouban.m || '').includes('派出所'),
      `N5「交番」释义为 N5 核心义（派出所）: ${kouban && kouban.m}`);
  }
}

if (checkLevels.includes('n5') && checkLevels.includes('n4')) {
  const n5Words = loadShard('jlpt-n5').words;
  const n4Words = loadShard('jlpt-n4').words;
  const all = n5Words.concat(n4Words);
  const aku = all.find(x => x.w === '開く' && x.r === 'あく');
  const hiraku = all.find(x => x.w === '開く' && x.r === 'ひらく');
  assert(!!aku && !!hiraku && aku.id !== hiraku.id, 'N5+N4 同形异读「開く(あく)/(ひらく)」独立存在且 ID 不同');
}
// 跨所有检查级别的全局重复 (w,r) 检测
const crossCheck = new Map();
let crossDups = 0;
for (const lvl of checkLevels) {
  for (const x of loadShard(`jlpt-${lvl}`).words) {
    const k = `${x.w}|${x.r}`;
    if (crossCheck.has(k)) {
      crossDups++;
      console.error(`  cross-level dup: ${k} in ${crossCheck.get(k)} and ${lvl}`);
    } else {
      crossCheck.set(k, lvl);
    }
  }
}
assert(crossDups === 0, `${checkLevels.map(s => s.toUpperCase()).join('+')} 全局无跨级重复 (w,r) 键 (${crossDups})`);

// 检查 Tatoeba 音频清单仅含开放许可（无 NC/ND）
const audFp = path.join(ROOT, 'www', 'decks', 'ja_audio_manifest.js');
let audMap = {};
const fakeAudioWin = { VocabAudio: { registerAudioManifest: (lang, m) => { if (lang === 'ja') audMap = m; } } };
new Function('window', fs.readFileSync(audFp, 'utf8'))(fakeAudioWin);
const audEntries = Object.entries(audMap);
const badLic = audEntries.filter(([, v]) => {
  const lic = String((v && v.license) || '').toLowerCase();
  return !lic || lic.includes('nc') || lic.includes('nd');
});
assert(badLic.length === 0, `音频清单 ${audEntries.length} 条全部符合开放许可（0 NC/ND）`);

// 验证 app.js 在日语切换时懒加载 ja_audio_manifest.js 且离线不报错
const appSrc = fs.readFileSync(path.join(ROOT, 'www', 'app.js'), 'utf8');
assert(appSrc.includes("sc.src = 'decks/ja_audio_manifest.js'") && appSrc.includes("if (activeLang === 'ja') loadJaAudioManifest()"),
  'app.js 按需懒加载 ja_audio_manifest.js（英语首屏零额外请求）');
if (audEntries.length > 0) {
  const sampleExKey = audEntries[0][0];
  const sampleTid = Number(sampleExKey.replace(/^ex:/, ''));
  const fakeEnv = { navigator: { onLine: false }, Audio: function () { throw new Error('should not fetch offline'); } };
  new Function('window', fs.readFileSync(path.join(ROOT, 'www', 'audio.js'), 'utf8'))(fakeEnv);
  fakeEnv.VocabAudio.registerAudioManifest('ja', audMap);
  const res = fakeEnv.VocabAudio.speakExample({ ja: 'テスト', jaRead: 'テスト', tatoebaId: sampleTid }, 'ja', { offlineOnly: true });
  assert(!res.ok && res.source === 'unavailable' && res.fallbackText === 'テスト',
    `离线模式跳过远程 Tatoeba 音频 (${sampleExKey}) 并回退至假名文本`);
}

console.log(fails ? `\nJLPT 数据质量测试 ${fails} 项失败` : `\nJLPT ${checkLevels.map(s => s.toUpperCase()).join('+')} 数据质量测试全部通过`);
process.exit(fails ? 1 : 0);
