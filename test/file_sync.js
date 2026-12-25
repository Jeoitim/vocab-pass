// file: 没有可用的 jsdom 原生存储，显式提供浏览器存储替身。
const { JSDOM } = require('jsdom');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const sha = text => createHash('sha256').update(text).digest('hex');
const tick = () => new Promise(resolve => setTimeout(resolve, 100));
const dom = new JSDOM(fs.readFileSync('www/index.html','utf8'), {
  runScripts:'outside-only', url:'file:///VocabPass.html', pretendToBeVisual:true
});
const w = dom.window;
const storage = new Map();
Object.defineProperty(w, 'localStorage', {
  value: { getItem:k=>storage.get(k), setItem:(k,v)=>storage.set(k,v) }
});
w.scrollTo = () => {};
w.confirm = () => true;
const $ = s => w.document.querySelector(s);
const origin = 'https://sync.example.org';
const key = 'legacy-fixture';
const uid = sha('vocabpass:v1:' + key);
let sent = 0, requests = 0;
w.open = url => {
  const popup = {closed:false};
  const u = new URL(url);
  assert.equal(u.origin,origin);
  assert.equal(u.pathname,'/verify');
  const params = new URLSearchParams(u.hash.slice(1));
  assert.equal(params.get('origin'),'null');
  const binding = params.get('binding');
  assert.equal(binding,sha('create:' + uid));
  assert(!url.includes(uid) && !url.includes(key));
  setTimeout(() => {
    for (const [from,token] of [['https://other.example.org','bad'],[origin,'good']]) {
      w.dispatchEvent(new w.MessageEvent('message',{ source:popup, origin:from, data:{binding,token} }));
    }
  }, 0);
  return popup;
};
w.fetch = async (url, opts) => {
  requests++;
  if (url === origin + '/api/sync?capacity') return Response.json({
    siteKey:'fixture',turnstile:true,used:0,total:1,retentionDays:60,available:true
  });
  assert.equal(url,origin+'/api/sync');
  assert.equal(opts.headers['X-Sync-Uid'],uid);
  if (opts.method === 'GET') return Response.json({error:'SYNC_NOT_FOUND'},{status:404});
  assert.equal(opts.headers['X-Sync-Create'],'1');
  assert.equal(JSON.parse(opts.body).token,'good');
  sent++;
  return Response.json({ok:true,ver:1});
};
w.eval(fs.readFileSync('www/data.js','utf8'));
w.eval(fs.readFileSync('www/app.js','utf8'));
(async () => {
  await tick();
  $('[data-view=settings]').click();
  $('#sync-key').value = key;
  $('#sync-endpoint').value = 'http://unsafe.example.org';
  $('#btn-sync-save').click();
  await tick();
  assert.equal(requests,0);
  $('#sync-endpoint').value = origin;
  $('#btn-sync-save').click();
  await tick();
  assert.equal(sent,0);
  $('#btn-sync-apply').click();
  await tick();
  assert.equal(sent,1,$('#sync-msg').textContent);
  assert.equal($('#sync-pill').dataset.state,'ok');
  const manifest = JSON.parse(fs.readFileSync('dist/site/manifest.webmanifest','utf8'));
  assert.equal(manifest.display,'standalone');
  assert(fs.existsSync('dist/site/' + manifest.start_url));
  for (const icon of manifest.icons) assert(fs.existsSync('dist/site/' + icon.src));
  console.log('✓ 本地文件自定义地址、验证窗口来源与创建绑定、安装清单');
})().finally(() => w.close());
