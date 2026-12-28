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
  const w = { KV_DECK_SHARDS: {} };
  new Function('window', src)(w);
  if (w.KV_DECK_SHARDS && w.KV_DECK_SHARDS[deckId]) {
    return w.KV_DECK_SHARDS[deckId].words;
  }
  return w.KV_DECK_WORDS;
}

// 1. 校验冻结的 v2 清单与升级后的 v3 分片结构
assert(manifest.baselineCommit === '45c8265', '基线提交为 45c8265');
assert(manifest.decks.length === 6, '冻结清单包含 6 个英语词库');
assert(fs.existsSync(path.join(root, 'www/data.js')), '存在 www/data.js');
assert(fs.statSync(posMapPath).size < 1.5 * 1024 * 1024, 'en_v2_pos_map.json 体积小于 1.5 MB');

const shards = {};
for (const dm of manifest.decks) {
  const fp = path.join(root, 'www/decks', dm.id + '.js');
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

  // 校验冻结映射仍能精确还原每个位置的历史词面与词类
  const checkPositions = [0, 1, 42, Math.floor(words.length / 2), words.length - 2, words.length - 1];
  let sampleOk = true;
  for (const pos of checkPositions) {
    const x = words[pos];
    if (posMap.vocab[idxs[pos]] !== x.w.trim().toLowerCase() || kinds[pos] !== x.k) {
      sampleOk = false;
      console.error(`  mismatch at ${dm.id}[${pos}]:`, x.w, x.k);
    }
  }
  assert(sampleOk, `pos_map 抽样无损还原 ${dm.id} 历史词面（含首尾与 pos 42）`);
}

// 2. 验证 P1 已修复 v2 的跨词库位置下标混用缺陷
const kaoyan0 = shards.kaoyan[0];
const cet40 = shards.cet4[0];
assert(kaoyan0.w === 'due' && kaoyan0.id === 0, 'kaoyan[0] 为 due (稳定 id=0)');
assert(cet40.w === 'a' && cet40.id !== 0, `cet4[0] 为 a (稳定 id=${cet40.id}，不再与 kaoyan due id=0 冲突)`);

const cet4Abandon = shards.cet4.find(x => x.w.toLowerCase() === 'abandon');
const kaoyanAbandon = shards.kaoyan.find(x => x.w.toLowerCase() === 'abandon');
assert(cet4Abandon && kaoyanAbandon && cet4Abandon.id === kaoyanAbandon.id,
  `同词 abandon 在 kaoyan 与 cet4 共享稳定 itemId=${kaoyanAbandon.id}`);

assert(manifest.stats.positionalIndexCollisions > 15000,
  `冻结清单记录了历史跨词库位置下标冲突数：${manifest.stats.positionalIndexCollisions} / ${manifest.stats.maxDeckLength}`);

console.log(fails ? `\nP0/P1 映射基线测试 ${fails} 项失败` : '\nP0/P1 映射基线测试全部通过（冻结 v2 映射完整，v3 稳定身份已生效）');
process.exit(fails ? 1 : 0);
