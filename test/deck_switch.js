// 测试词库切换：加载分片、标记隔离、考试标签
const fs=require('fs');
const {JSDOM}=require('jsdom');
const fakeIDB=require('fake-indexeddb');
const html=fs.readFileSync('www/index.html','utf8')
  .replace('<script src="data.js"></script>','')
  .replace('<script src="app.js"></script>','');
let fails=0;
const t=(c,m)=>{ if(!c){console.error('✗',m);fails++;} else console.log('✓',m); };

const dom=new JSDOM(html,{runScripts:'outside-only',url:'https://x.test/',pretendToBeVisual:true});
const w=dom.window;
w.scrollTo=()=>{}; w.indexedDB=new fakeIDB.IDBFactory(); w.IDBKeyRange=fakeIDB.IDBKeyRange;
// 模拟脚本加载：decks/xxx.js
const origCreate=w.document.createElement.bind(w.document);
w.document.createElement=function(tag){
  const el=origCreate(tag);
  if(tag==='script'){
    Object.defineProperty(el,'src',{
      set(v){
        el._src=v;
        setTimeout(()=>{
          const f=v.replace('./','');
          if(fs.existsSync('www/'+f)){
            w.eval(fs.readFileSync('www/'+f,'utf8'));
            el.onload && el.onload();
          } else { el.onerror && el.onerror(new Error('404')); }
        },10);
      }, get(){ return el._src; }
    });
  }
  return el;
};
w.eval(fs.readFileSync('www/data.js','utf8'));
w.eval(fs.readFileSync('www/app.js','utf8'));

(async()=>{
  await new Promise(r=>setTimeout(r,600));
  const $=s=>w.document.querySelector(s);
  const deckOf=id=>w.KV_DECKS.find(d=>d.id===id);
  const kaoyan=deckOf('kaoyan');
  const cet4=deckOf('cet4');
  t(kaoyan && kaoyan.base===5490 && kaoyan.deriv===7328 && kaoyan.count===12818,
    '清单校验：考研大纲 5490 + 派生 7328 = 12818');
  t(cet4 && cet4.base===5354 && cet4.deriv===5958 && cet4.count===11312,
    '清单校验：四级大纲 5354 + 派生 5958 = 11312');

  t($('#deck-name').textContent==='考研英语','初始词库为考研');
  t($('#home-total').textContent.trim()==='/ '+kaoyan.base,'考研首页主分母为大纲词: '+$('#home-total').textContent.trim());
  t($('#st-deriv-total').textContent.trim()==='/ '+kaoyan.deriv,'考研额外派生词分母: '+$('#st-deriv-total').textContent.trim());

  // 打开选择器
  $('#deck-pill').click();
  await new Promise(r=>setTimeout(r,50));
  const items=[...w.document.querySelectorAll('#deck-sheet .deck-item')];
  t(items.length===6,`列出 6 个词库`);
  const ready=items.filter(e=>!e.classList.contains('off'));
  t(ready.length===6,'六个词库都可用（没有待扩充）');
  const kaoyanCt=items.find(e=>e.dataset.id==='kaoyan').querySelector('.deck-ct').textContent.trim();
  const cet4Ct=items.find(e=>e.dataset.id==='cet4').querySelector('.deck-ct').textContent.trim();
  t(kaoyanCt===`${kaoyan.count} 词`,'弹窗显示考研总量: '+kaoyanCt);
  t(cet4Ct===`${cet4.count} 词`,'弹窗显示四级总量: '+cet4Ct);

  // 切到四级
  const cet4Item=items.find(e=>e.dataset.id==='cet4');
  cet4Item.dispatchEvent(new w.MouseEvent('click',{bubbles:true}));
  await new Promise(r=>setTimeout(r,500));
  t($('#deck-name').textContent==='四级','切换到四级');
  t($('#home-total').textContent.trim()==='/ '+cet4.base,'四级首页主分母为大纲词: '+$('#home-total').textContent.trim());
  t($('#st-deriv-total').textContent.trim()==='/ '+cet4.deriv,'四级额外派生词分母: '+$('#st-deriv-total').textContent.trim());

  // 过词验证
  $('#btn-start').click();
  await new Promise(r=>setTimeout(r,50));
  t(!$('#view-study').hidden,'四级可开始过词');
  const w1=$('#card-word').textContent;
  t(w1.length>0,'显示单词: '+w1);
  const et=$('#card-exam').textContent.trim();
  t(et.length>0,'显示考试标签: '+et);

  // 标记
  $('#card').click();
  $('#markbar .mark.known').click();
  await new Promise(r=>setTimeout(r,100));
  const ls=JSON.parse(w.localStorage.getItem('kv.state.v3.en'));
  const marked=Object.keys(ls.marks).length;
  t(marked===1,'标记已保存到 kv.state.v3.en');
  t(ls.settings.deck==='cet4','记住了当前词库');

  // 额外验证 P1 稳定 itemId 跨词库继承 & 无位置冲突
  const abandonId=w.__VP_TEST__.findWords('abandon')[0];
  const dueIdInKaoyan=0; // due 在 kaoyan 为 id=0
  t(abandonId===988,'cet4 中 abandon 拥有稳定 itemId=988（而非位置下标 1）');
  w.__VP_TEST__.setMarkFor('en', abandonId, 1);

  // 切回考研，标记应保留且 abandon 跨词库继承、due(id=0) 未被污染
  $('#deck-pill').click();
  await new Promise(r=>setTimeout(r,50));
  const k=[...w.document.querySelectorAll('#deck-sheet .deck-item')].find(e=>e.dataset.id==='kaoyan');
  k.dispatchEvent(new w.MouseEvent('click',{bubbles:true}));
  await new Promise(r=>setTimeout(r,500));
  t($('#deck-name').textContent==='考研英语','切回考研');
  const ls2=JSON.parse(w.localStorage.getItem('kv.state.v3.en'));
  t(ls2.marks[abandonId]===1,'切换回考研后同词 abandon 进度跨词库继承');
  t(w.__VP_TEST__.getWordById(dueIdInKaoyan).w==='due' && !ls2.marks[dueIdInKaoyan],'位置 0 的 due 未被误标（解决 v2 下标冲突）');

  console.log(fails?`\n${fails} 项失败`:'\n全部通过');
  process.exit(fails?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
