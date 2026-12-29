// 测试词库切换：加载分片、标记隔离、考试标签
const fs=require('fs');
const {JSDOM}=require('jsdom');
const fakeIDB=require('fake-indexeddb');
const html=fs.readFileSync('www/index.html','utf8')
  .replace('<script src="data.js"></script>','')
  .replace('<script src="audio.js"></script>','')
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
w.eval(fs.readFileSync('www/audio.js','utf8'));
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

  // P3 语言标签预览、取消不改状态、日语 N5 隐藏范围开关、N4 累计去重、失败回退、重开记忆
  $('#deck-pill').click();
  await new Promise(r=>setTimeout(r,40));
  const jaTab=w.document.querySelector('#deck-sheet .lang-tab[data-lang="ja"]');
  t(!!jaTab,'弹窗存在 [日语] 标签');
  jaTab.click();
  await new Promise(r=>setTimeout(r,30));
  const jaItems=[...w.document.querySelectorAll('#deck-sheet .deck-item')];
  t(jaItems.length===5,'日语标签展示 5 个 JLPT 级别');
  t(jaItems[0].textContent.includes('待载入'),'未加载日语词库显示「待载入」');
  t(w.document.querySelector('#deck-sheet .ja-scope-bar').hidden,'N5 下隐藏本级/累计范围开关');
  w.document.querySelector('#deck-sheet .modal-close').click();
  t($('#deck-name').textContent==='考研英语' && w.__VP_TEST__.getActiveLang()==='en','取消预览后原词库和语言完全不变');

  $('#deck-pill').click();
  w.document.querySelector('#deck-sheet .lang-tab[data-lang="ja"]').click();
  w.document.querySelector('#deck-sheet .deck-item[data-id="jlpt-n5"]').click();
  await new Promise(r=>setTimeout(r,200));
  t(w.__VP_TEST__.getActiveLang()==='ja' && $('#deck-name').textContent==='JLPT N5','成功切换到日语 JLPT N5');

  await w.__VP_TEST__.switchContext('ja','jlpt-n4',{scope:'cumulative',silent:true});
  const jaN5=deckOf('jlpt-n5'), jaN4=deckOf('jlpt-n4');
  const cumLen=w.__VP_TEST__.getWords().length;
  const maxCum=jaN5.count+jaN4.count;
  const exactOk=jaN4.trial ? (cumLen>=jaN5.count && cumLen<=maxCum) : (cumLen===maxCum);
  t(exactOk && $('#home-total').textContent.trim()==='/ '+cumLen,
    `N4 累计范围去重合并 N5(${jaN5.count})+N4(${jaN4.count}) → ${cumLen} 个唯一词且首页主分母准确显示 / ${cumLen}`);
  t(w.__VP_TEST__.getState('ja').settings.deck==='jlpt-n4' && w.__VP_TEST__.getState('ja').settings.scope==='cumulative',
    '记忆日语上次所选词库与累计范围');

  $('#deck-pill').click();
  t(w.document.querySelector('#deck-sheet .lang-tab[data-lang="ja"]').getAttribute('aria-selected')==='true',
    '重新打开弹窗默认选中当前语言（日语）');
  t(!w.document.querySelector('#deck-sheet .ja-scope-bar').hidden,'N4 下显示本级/累计范围开关');
  // 直接点击「本级新增」与「含前级复习」应立即生效，无需再次点击词库行
  w.document.querySelector('#deck-sheet .ja-scope-btn[data-scope="level"]').click();
  await new Promise(r=>setTimeout(r,200));
  t(w.__VP_TEST__.getState('ja').settings.scope==='level' && $('#home-total').textContent.trim()==='/ '+jaN4.count && $('#deck-line').textContent.includes('本级新增'),
    `N4 下点击「本级新增」立即生效（/ ${jaN4.count}）`);
  w.document.querySelector('#deck-sheet .ja-scope-btn[data-scope="cumulative"]').click();
  await new Promise(r=>setTimeout(r,200));
  t(w.__VP_TEST__.getState('ja').settings.scope==='cumulative' && $('#home-total').textContent.trim()==='/ '+cumLen && $('#deck-line').textContent.includes('含前级复习'),
    `N4 下点击「含前级复习」立即生效（/ ${cumLen}）`);
  w.document.querySelector('#deck-sheet .modal-close').click();

  // 切回英语后在弹窗内预览日语并切换「含前级复习」，应仅更新预览词数而不改当前英语状态
  await w.__VP_TEST__.switchContext('en','kaoyan',{silent:true});
  $('#deck-pill').click();
  w.document.querySelector('#deck-sheet .lang-tab[data-lang="ja"]').click();
  w.document.querySelector('#deck-sheet .ja-scope-btn[data-scope="level"]').click();
  const n4PreviewLvl=w.document.querySelector('#deck-sheet .deck-item[data-id="jlpt-n4"] .deck-ct').textContent;
  w.document.querySelector('#deck-sheet .ja-scope-btn[data-scope="cumulative"]').click();
  const n4PreviewCum=w.document.querySelector('#deck-sheet .deck-item[data-id="jlpt-n4"] .deck-ct').textContent;
  t(w.__VP_TEST__.getActiveLang()==='en' && n4PreviewLvl.includes(String(jaN4.count)) && n4PreviewCum.includes(String(cumLen)),
    `英语态预览日语切换范围仅更新预览计数 (${n4PreviewLvl} → ${n4PreviewCum})，不改动当前语言`);
  w.document.querySelector('#deck-sheet .modal-close').click();
  await w.__VP_TEST__.switchContext('ja','jlpt-n4',{scope:'cumulative',silent:true});

  const failOk=await w.__VP_TEST__.switchContext('ja','missing-deck',{silent:true});
  t(failOk===false && w.__VP_TEST__.getCurrentDeck()==='jlpt-n4','词库加载失败时留在原词库');

  console.log(fails?`\n${fails} 项失败`:'\n全部通过');
  process.exit(fails?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
