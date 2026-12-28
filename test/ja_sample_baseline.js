// P0 日语试验词库与语言现象基线测试
const fs = require('fs');
const path = require('path');

let fails = 0;
const assert = (c, m) => { if (!c) { console.error('✗', m); fails++; } else console.log('✓', m); };

const root = path.resolve(__dirname, '..');
const samplePath = path.join(root, 'data/ja/sample_100.json');
const pronPath = path.join(root, 'data/ja/pronunciation_audit_cases.json');

assert(fs.existsSync(samplePath), '存在 data/ja/sample_100.json');
assert(fs.existsSync(pronPath), '存在 data/ja/pronunciation_audit_cases.json');

const data = JSON.parse(fs.readFileSync(samplePath, 'utf8'));
const items = data.items || [];

assert(items.length >= 100, `试验词条总数 >= 100（实际 ${items.length} 条）`);

const ids = new Set();
const keys = new Set();
const byLevel = { n5: 0, n4: 0, n3: 0, n2: 0, n1: 0 };
const byWord = new Map();
const CJK = /[\u4e00-\u9fff]/;
const KANA = /[\u3040-\u30ff]/;

let readingOk = 0, meaningOk = 0, exampleOk = 0, sourceOk = 0, licenseOk = 0, fakePitch = 0, jmdictLinked = 0;
let polysemous = 0, transPairs = 0, kanaLoanOno = 0, compounds = 0, falseFriends = 0;

for (const it of items) {
  if (ids.has(it.id)) assert(false, `重复 id: ${it.id}`);
  ids.add(it.id);

  const wrKey = `${it.w}|${it.r}`;
  if (keys.has(wrKey)) assert(false, `重复 (w,r): ${wrKey}`);
  keys.add(wrKey);

  if (it.level in byLevel) byLevel[it.level]++;
  else assert(false, `非法级别: ${it.id} -> ${it.level}`);

  if (!byWord.has(it.w)) byWord.set(it.w, []);
  byWord.get(it.w).push(it);

  if (it.r && KANA.test(it.r)) readingOk++;
  if (it.m && CJK.test(it.m)) meaningOk++;
  if (it.source && it.source.headword && it.source.gloss && it.source.example) sourceOk++;
  if (it.license === 'CC BY-SA 4.0') licenseOk++;
  if (it.pitch !== undefined && it.pitch !== null && it.pitch !== '') fakePitch++;
  if (it.jmdictId) jmdictLinked++;

  const hasValidEx = Array.isArray(it.s) && it.s.length > 0 && it.s.every(s =>
    s.c && CJK.test(s.c) && Array.isArray(s.e) && s.e.length > 0 &&
    s.e.every(e => e.ja && e.jaRead && e.zh && CJK.test(e.zh) && e.src && e.license)
  );
  if (hasValidEx) exampleOk++;

  if (Array.isArray(it.s) && it.s.length >= 2) polysemous++;
  if (it.pair && it.pair.w && it.pair.r && it.pair.trans) transPairs++;
  const tags = it.tags || [];
  if (tags.includes('kana_only') || tags.includes('loanword') || tags.includes('onomatopoeia')) kanaLoanOno++;
  if (tags.includes('compound_verb')) compounds++;
  if (tags.includes('false_friend')) falseFriends++;
}

assert(ids.size === items.length, `所有 ${items.length} 条词条拥有唯一 id`);
assert(keys.size === items.length, `所有 ${items.length} 条词条拥有唯一 (w, r) 键`);

for (const lvl of ['n5', 'n4', 'n3', 'n2', 'n1']) {
  assert(byLevel[lvl] >= 18, `等级 ${lvl.toUpperCase()} 样本充足：${byLevel[lvl]} 条（>= 18）`);
}

assert(readingOk === items.length, `假名读音覆盖率 100% (${readingOk}/${items.length})`);
assert(meaningOk === items.length, `自然中文释义覆盖率 100% (${meaningOk}/${items.length})`);
assert(exampleOk === items.length, `双语例句及朗读文本覆盖率 100% (${exampleOk}/${items.length})`);
assert(sourceOk === items.length, `来源字段覆盖率 100% (${sourceOk}/${items.length})`);
assert(licenseOk === items.length, `许可字段覆盖率 100% (${licenseOk}/${items.length})`);
assert(fakePitch === 0, `无编造音调标记 (${fakePitch} 条含未核验 pitch)`);
assert(jmdictLinked >= Math.floor(items.length * 0.8), `JMdict ID 关联充足 (${jmdictLinked}/${items.length})`);

// 六类语言现象测试集检查
const homographGroups = [...byWord.entries()].filter(([, arr]) => arr.length >= 2);
assert(homographGroups.length >= 10, `同形异读对 >= 10 组（实际 ${homographGroups.length} 组）`);

const aku = items.find(x => x.w === '開く' && x.r === 'あく');
const hiraku = items.find(x => x.w === '開く' && x.r === 'ひらく');
assert(aku && hiraku && aku.id !== hiraku.id, '開く(あく) 与 開く(ひらく) 作为独立学习项分开记录');

const ashita = items.find(x => x.w === '明日' && x.r === 'あした');
const asu = items.find(x => x.w === '明日' && x.r === 'あす');
assert(ashita && asu && ashita.id !== asu.id, '明日(あした) 与 明日(あす) 作为独立学习项分开记录');

assert(polysemous >= 12, `多义词（>=2 义项）>= 12 条（实际 ${polysemous} 条）`);
assert(transPairs >= 10, `自他动词对照 >= 10 条（实际 ${transPairs} 条）`);
assert(kanaLoanOno >= 12, `纯假名/外来语/拟声拟态词 >= 12 条（实际 ${kanaLoanOno} 条）`);
assert(compounds >= 10, `复合动词 >= 10 条（实际 ${compounds} 条）`);
assert(falseFriends >= 12, `日中同形异义词 >= 12 条（实际 ${falseFriends} 条）`);

// 发音审计用例检查
const pron = JSON.parse(fs.readFileSync(pronPath, 'utf8'));
assert(Array.isArray(pron.cases) && pron.cases.length >= 10,
  `发音试听审计用例充足（${pron.cases.length} 组）`);
for (const req of ['homograph-aku', 'homograph-hiraku', 'homograph-ashita', 'homograph-asu', 'long-vowel-biru', 'geminate-kitte', 'palatal-byouin', 'homophone-hashi']) {
  assert(pron.cases.some(c => c.id === req), `发音审计覆盖用例: ${req}`);
}

console.log('\n分布:', byLevel, '| 同形异读:', homographGroups.length, '| 多义:', polysemous, '| 自他:', transPairs, '| 假名/外来/拟声:', kanaLoanOno, '| 复合:', compounds, '| 同形异义:', falseFriends);
console.log(fails ? `\n日语试验样本测试 ${fails} 项失败` : '\n日语试验样本基线测试全部通过');
process.exit(fails ? 1 : 0);
