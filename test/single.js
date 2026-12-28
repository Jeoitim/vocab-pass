const fs=require('fs');
const {JSDOM}=require('jsdom');
const fakeIDB=require('fake-indexeddb');
const src=fs.readFileSync('dist/VocabPass.html','utf8');
const dom=new JSDOM(src,{runScripts:'dangerously',url:'https://x.test/',pretendToBeVisual:true,
  beforeParse(w){ w.scrollTo=()=>{}; w.indexedDB=new fakeIDB.IDBFactory(); w.IDBKeyRange=fakeIDB.IDBKeyRange;
    w.speechSynthesis=undefined; }});
setTimeout(()=>{
  const d=dom.window.document;
  const q=s=>d.querySelector(s);
  const W=dom.window.KV_WORDS||[];
  let ok=0,bad=0;
  const t=(c,m)=>{ if(c){console.log('✓',m);ok++;} else {console.error('✗',m);bad++;} };
  t(W.length>12000,'单文件内联词库 '+W.length+' 词');
  for(const name of ['dawn','day','sunset','night','stella']){
    const img=fs.readFileSync('www/desk/'+name+'.webp');
    t(src.includes('data:image/webp;base64,'+img.toString('base64')),name+' 图片已内联');
    t(img.equals(fs.readFileSync('dist/site/desk/'+name+'.webp')),name+' 图片已复制到部署目录');
  }
  t(q('#home-done').textContent==='0','首页渲染');
  q('#btn-start').click();
  t(!q('#view-study').hidden,'开始过词');
  const w1=q('#card-word').textContent;
  q('#card').click();
  t(!q('#card-detail').hidden,'翻卡显示释义');
  t(q('#card-detail').innerHTML.includes('大纲释义')||q('#card-detail').innerHTML.includes('释义'),'释义区块渲染');
  q('#markbar .mark.unknown').click();
  t(dom.window.localStorage.getItem('kv.state.v3.en').includes('"marks"'),'kv.state.v3.en 已写入');
  // 验证离线单文件版可无损切换至内联的日语词库
  const T=dom.window.__VP_TEST__;
  const n5Deck=(dom.window.KV_DECKS||[]).find(d=>d.id==='jlpt-n5');
  T.switchContext('ja','jlpt-n5',{silent:true}).then(ok=>{
    t(ok && T.getActiveLang()==='ja' && n5Deck && T.getWords().length===n5Deck.count,
      `离线单文件版可切换至内联 JLPT N5（${n5Deck?n5Deck.count:0} 词）`);
    T.setMarkFor('ja',0,3);
    t(dom.window.localStorage.getItem('kv.state.v3.ja').includes('"marks"'),'离线单文件版日语进度独立写入 kv.state.v3.ja');
    console.log(bad?`\n${bad} 项失败`:'\n单文件版全部通过');
    process.exit(bad?1:0);
  });
  return;
},800);
