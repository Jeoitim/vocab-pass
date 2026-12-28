// 性能与包体积基准测试（实测数值）
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');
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

(async function () {
  const loadedScripts = [];
  const dom = new JSDOM(rawHtml, { runScripts: 'outside-only', url: 'https://perf.test/', pretendToBeVisual: true });
  const w = dom.window;
  w.scrollTo = () => {};
  w.indexedDB = new fakeIDB.IDBFactory();
  w.IDBKeyRange = fakeIDB.IDBKeyRange;
  const origCreate = w.document.createElement.bind(w.document);
  w.document.createElement = function (tag) {
    const el = origCreate(tag);
    if (tag === 'script') {
      Object.defineProperty(el, 'src', {
        set(v) {
          el._src = v;
          loadedScripts.push(v);
          setTimeout(() => {
            const f = 'www/' + v.replace('./', '');
            if (fs.existsSync(f)) { w.eval(fs.readFileSync(f, 'utf8')); el.onload && el.onload(); }
            else el.onerror && el.onerror(new Error('404 ' + f));
          }, 1);
        },
        get() { return el._src; }
      });
    }
    return el;
  };

  // 1. 英语首屏启动耗时 & 零日语分片加载检查
  const t0 = performance.now();
  w.eval(dataSrc);
  w.eval(audioSrc);
  w.eval(appSrc);
  await tick(250);
  const bootMs = (performance.now() - t0).toFixed(1);
  const jaBootScripts = loadedScripts.filter(s => s.includes('jlpt-') || s.includes('ja_audio_manifest'));
  console.log(`  [Perf] English boot (incl. JSDOM settle): ${bootMs} ms | Extra scripts loaded: ${loadedScripts.length}`);
  t(jaBootScripts.length === 0, `英语首屏零日语分片与音频清单请求 (loaded=${jaBootScripts.length})`);

  const T = w.__VP_TEST__;
  const $ = s => w.document.querySelector(s);

  // 2. 语言切换耗时：EN -> JA N5；N5 -> N1 累计（7,808 词）
  const tN5 = performance.now();
  await T.switchContext('ja', 'jlpt-n5', { scope: 'level', silent: true });
  const n5Ms = (performance.now() - tN5).toFixed(1);
  console.log(`  [Perf] Switch EN -> JA N5 (674): ${n5Ms} ms`);
  t(T.getWords().length === 674, 'EN -> JA N5 切换成功');

  const tCum = performance.now();
  await T.switchContext('ja', 'jlpt-n1', { scope: 'cumulative', silent: true });
  const cumMs = (performance.now() - tCum).toFixed(1);
  console.log(`  [Perf] Switch N5 -> N1 cumulative (7,808): ${cumMs} ms`);
  t(T.getWords().length === 7808, 'N5 -> N1 累计载入全部 7,808 词');

  // 3. 大规模搜索（7,808 词汉字 + 平假名转片假名）
  w.document.querySelector('.tab[data-view="list"]').click();
  const sEl = $('#list-search');
  const tSearch = performance.now();
  for (const q of ['見送る', 'みおくる', 'あぱーと', '問題', 'こうじょう', 'あいさつ']) {
    sEl.value = q;
    sEl.dispatchEvent(new w.Event('input', { bubbles: true }));
  }
  const searchMs = (performance.now() - tSearch).toFixed(1);
  console.log(`  [Perf] 6x full-corpus (7,808) search: ${searchMs} ms (${(searchMs / 6).toFixed(1)} ms/query)`);
  t(parseFloat(searchMs) < 3000, `大规模检索响应正常 (${searchMs} ms)`);

  // 4. 200 张连续过词耗时与堆内存增量
  w.document.querySelector('.tab[data-view="home"]').click();
  $('#inp-painless-limit').value = '200';
  $('#inp-painless-limit').dispatchEvent(new w.Event('change', { bubbles: true }));
  const memBefore = process.memoryUsage().heapUsed;
  const tStudy = performance.now();
  $('#btn-start').click();
  for (let i = 0; i < 200; i++) {
    $('#card').click();
    $('#btn-next').click();
  }
  const studyMs = (performance.now() - tStudy).toFixed(1);
  const memDeltaMB = ((process.memoryUsage().heapUsed - memBefore) / (1024 * 1024)).toFixed(2);
  console.log(`  [Perf] 200-card continuous study: ${studyMs} ms (${(studyMs / 200).toFixed(2)} ms/card) | Heap delta: ${memDeltaMB} MB`);
  t(!$('#study-done').hidden, '200 张连续过词顺利完成并结算');

  // 5. 全量 b16 同步载荷字节测量（EN 20,169 vs JA 7,808）
  const enFsrs = {}, jaFsrs = {};
  for (let i = 0; i < 20169; i++) enFsrs[i] = { s: 12, d: 5, due: 1735400000000, last: 1735300000000, reps: 3, lapses: 1, st: 2 };
  for (let i = 0; i < 7808; i++) jaFsrs[i] = { s: 12, d: 5, due: 1735400000000, last: 1735300000000, reps: 3, lapses: 1, st: 2, weakReading: i % 5 === 0 ? 1 : 0 };
  const enBytes = Buffer.byteLength(T.encodeFsrsBinaryV3(enFsrs), 'utf8');
  const jaBytes = Buffer.byteLength(T.encodeFsrsBinaryV3(jaFsrs), 'utf8');
  console.log(`  [Size] Full b16 FSRS: EN (20,169)=${(enBytes / 1024).toFixed(1)} KiB | JA (7,808)=${(jaBytes / 1024).toFixed(1)} KiB`);
  t(enBytes < 512 * 1024 && jaBytes < 512 * 1024, '全量英语与日语 b16 编码均小于 512 KiB');

  // 6. 构建产物体积统计
  const singleMB = (fs.statSync('dist/VocabPass.html').size / (1024 * 1024)).toFixed(2);
  console.log(`  [Size] dist/VocabPass.html = ${singleMB} MiB`);
  const jaShards = ['jlpt-n5.js', 'jlpt-n4.js', 'jlpt-n3.js', 'jlpt-n2.js', 'jlpt-n1.js', 'ja_audio_manifest.js'];
  let jaTotalKB = 0;
  for (const f of jaShards) {
    const kb = fs.statSync(path.join('dist/site/decks', f)).size / 1024;
    jaTotalKB += kb;
    console.log(`  [Size] dist/site/decks/${f} = ${kb.toFixed(1)} KiB`);
  }
  console.log(`  [Size] Total Japanese shards + audio manifest = ${(jaTotalKB / 1024).toFixed(2)} MiB`);
  t(fs.statSync('dist/VocabPass.html').size > 10 * 1024 * 1024, '离线单文件包生成完整');

  console.log(fails ? `\n性能基准测试 ${fails} 项失败` : '\n性能与体积基准测试全部通过');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
