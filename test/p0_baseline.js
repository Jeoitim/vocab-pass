// v3 词库分片与稳定词条身份基线验证
const fs = require('fs');
const path = require('path');

let fails = 0;
const assert = (c, m) => { if (!c) { console.error('✗', m); fails++; } else console.log('✓', m); };

const root = path.resolve(__dirname, '..');
const enRegPath = path.join(root, 'data/en/item_registry.json');
assert(fs.existsSync(enRegPath), '存在 data/en/item_registry.json');
const enReg = JSON.parse(fs.readFileSync(enRegPath, 'utf8'));

const expectedDecks = ['kaoyan', 'cet4', 'cet6', 'ielts', 'toefl', 'gre'];
function loadDeckShard(deckId) {
  const src = fs.readFileSync(path.join(root, 'www/decks', deckId + '.js'), 'utf8');
  const w = { KV_DECK_SHARDS: {} };
  new Function('window', src)(w);
  return w.KV_DECK_SHARDS[deckId];
}

assert(fs.existsSync(path.join(root, 'www/data.js')), '存在 www/data.js');
const shards = {};
for (const id of expectedDecks) {
  const sh = loadDeckShard(id);
  assert(sh && sh.lang === 'en' && sh.dataVersion === 3 && Array.isArray(sh.words), `分片 ${id} 为 v3 英语分片`);
  shards[id] = sh.words;
  const badId = sh.words.find(x => !Number.isInteger(x.id) || enReg.items[x.w.trim().toLowerCase()] !== x.id);
  assert(!badId, `分片 ${id} 全部词条 id 与 data/en/item_registry.json 一致`);
}

const kaoyan0 = shards.kaoyan[0];
const cet40 = shards.cet4[0];
assert(kaoyan0.w === 'due' && kaoyan0.id === 0, 'kaoyan[0] 为 due (稳定 id=0)');
assert(cet40.w === 'a' && cet40.id === 3346, `cet4[0] 为 a (稳定 id=${cet40.id}，不再与 kaoyan due id=0 冲突)`);

const cet4Abandon = shards.cet4.find(x => x.w.toLowerCase() === 'abandon');
const kaoyanAbandon = shards.kaoyan.find(x => x.w.toLowerCase() === 'abandon');
assert(cet4Abandon && kaoyanAbandon && cet4Abandon.id === kaoyanAbandon.id && kaoyanAbandon.id === 988,
  `同词 abandon 在 kaoyan 与 cet4 共享稳定 itemId=${kaoyanAbandon.id}`);

console.log(fails ? `\nv3 英语身份基线测试 ${fails} 项失败` : '\nv3 英语身份基线测试全部通过');
process.exit(fails ? 1 : 0);
