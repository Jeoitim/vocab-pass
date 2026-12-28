// P0 基线验证：
// 1) 校验冻结的英语 v2 映射清单与 www/decks/*.js 分片完全一致（SHA-256、词数、大纲/派生数、边界与抽样位置）
// 2) 复现并确认现有 v2 的数组下标混用缺陷，为 P1 稳定词条身份改造提供可验证依据
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');

let fails = 0;
const assert = (c, m) => { if (!c) { console.error('✗', m); fails++; } else console.log('✓', m); };

const root = path.resolve(__dirname, '..');
const manifestPath = path.join(root, 'data/migration/en_v2_legacy_manifest.json');
const posMapPath = path.join(root, 'data/migration/en_v2_pos_map.json');

assert(fs.existsSync(manifestPath), '存在 en_v2_legacy_manifest.json');
assert(fs.existsSync(posMapPath), '存在 en_v2_pos_map.json');

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const posMap = JSON.parse(fs.readFileSync(posMapPath, 'utf8'));

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function loadDeckShard(deckId) {
  const src = fs.readFileSync(path.join(root, 'www/decks', deckId + '.js'), 'utf8');
  const w = {};
  new Function('window', src)(w);
  return w.KV_DECK_WORDS;
}

// 1. 校验 data.js 与六个分片
assert(manifest.baselineCommit === '45c8265', '基线提交为 45c8265');
assert(manifest.decks.length === 6, '冻结清单包含 6 个英语词库');
assert(sha256(path.join(root, 'www/data.js')) === manifest.dataJsSha256, 'www/data.js SHA-256 与冻结清单一致');
assert(fs.statSync(posMapPath).size < 1.5 * 1024 * 1024, 'en_v2_pos_map.json 体积小于 1.5 MB');

const shards = {};
for (const dm of manifest.decks) {
  const fp = path.join(root, 'www/decks', dm.id + '.js');
  assert(sha256(fp) === dm.sha256, `分片 ${dm.id}.js SHA-256 一致`);
  const words = loadDeckShard(dm.id);
  shards[dm.id] = words;

  const baseCnt = words.filter(x => x.k === 'b').length;
  const derivCnt = words.filter(x => x.k === 'd').length;
  assert(words.length === dm.count && baseCnt === dm.base && derivCnt === dm.deriv,
    `分片 ${dm.id} 词数一致 (${dm.base} 大纲 + ${dm.deriv} 派生 = ${dm.count})`);

  const idxs = posMap.decks[dm.id];
  const kinds = posMap.kinds[dm.id];
  const [gStart, gEnd] = posMap.globalRanges[dm.id];
  assert(idxs.length === words.length && kinds.length === words.length && gEnd - gStart + 1 === words.length,
    `pos_map 覆盖 ${dm.id} 全量位置`);

  // 校验首尾与抽样位置可无损还原
  const checkPositions = [0, 1, 42, Math.floor(words.length / 2), words.length - 2, words.length - 1];
  let sampleOk = true;
  for (const pos of checkPositions) {
    const x = words[pos];
    if (posMap.vocab[idxs[pos]] !== x.w.trim().toLowerCase() || kinds[pos] !== x.k || gStart + pos !== x.i) {
      sampleOk = false;
      console.error(`  mismatch at ${dm.id}[${pos}]:`, x.w, x.i, x.k);
    }
  }
  assert(sampleOk, `pos_map 抽样无损还原 ${dm.id}（含首尾与 pos 42）`);
}

// 2. 复现 v2 数组下标混用缺陷（供 P1 解决）
const kaoyan0 = shards.kaoyan[0];
const cet40 = shards.cet4[0];
assert(kaoyan0.w === 'due' && kaoyan0.i === 0, 'kaoyan[0] 为 due (global i=0)');
assert(cet40.w === 'a' && cet40.i === 12818, 'cet4[0] 为 a (global i=12818, 与数组下标 0 不一致)');
assert(kaoyan0.w !== cet40.w, '复现跨词库位置下标冲突：pos 0 在 kaoyan 是 due，在 cet4 是 a');

// 验证 www/app.js 确实存在位置下标键与 global i 索引混用（在 P1 前基线确认）
const appSrc = fs.readFileSync(path.join(root, 'www/app.js'), 'utf8');
assert(manifest.stats.positionalIndexCollisions > 15000,
  `检测到跨词库位置下标冲突数：${manifest.stats.positionalIndexCollisions} / ${manifest.stats.maxDeckLength}`);
assert(appSrc.includes('wIndex.set(x.w.toLowerCase(), x.i)') && appSrc.includes('for (let i = 0; i < N; i++)'),
  '基线确认：rebuildIndex 使用 x.i 而 buildDeckSet/markOf 使用数组下标 i');

// 确认跨词库同词在 v2 全局范围中编号不同
const cet4Abandon = shards.cet4.findIndex(x => x.w.toLowerCase() === 'abandon');
const kaoyanAbandon = shards.kaoyan.findIndex(x => x.w.toLowerCase() === 'abandon');
assert(cet4Abandon >= 0 && kaoyanAbandon >= 0 && cet4Abandon !== kaoyanAbandon,
  `同词 abandon 在 kaoyan[${kaoyanAbandon}] 与 cet4[${cet4Abandon}] 位置不同，无法靠位置下标跨库复用进度`);

console.log(fails ? `\nP0 基线测试 ${fails} 项失败` : '\nP0 基线测试全部通过（legacy v2 缺陷已固化复现）');
process.exit(fails ? 1 : 0);
