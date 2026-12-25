/* 考研词汇 · 过词  ------------------------------------------------------------
   纯前端，无依赖。
   进度存储：localStorage 同步快照（秒开）+ IndexedDB 主副本（大容量、可备份）。
   两者都写在浏览器本机，只要不清理该站点数据就一直在。
   ------------------------------------------------------------------------- */
(function () {
  'use strict';

  const ALL_DECKS = window.KV_DECKS || [];
  const ALL_WORDS = window.KV_WORDS || [];

  // 词库：W 始终是全量（下标 i 全局唯一，标记键不会错位）；
  // 当前词库只是过词/列表/统计的过滤条件。
  const deckOf = id => ALL_DECKS.find(d => d.id === id) || null;
  let curDeck = (ALL_DECKS.find(d => d.ready) || ALL_DECKS[0] || { id: 'kaoyan', name: '考研英语' }).id;
  let W = ALL_WORDS;        // 当前词库的词（切换时重载）
  let N = W.length;
  let deckSet = new Set();      // 当前词库的词下标
  let baseSet = new Set();      // 当前词库的大纲词下标
  let derivSet = new Set();     // 当前词库的派生词下标
  let baseToDerivs = new Map(); // 大纲词下标 -> 关联派生词下标列表
  function buildDeckSet() {
    deckSet = new Set();
    baseSet = new Set();
    derivSet = new Set();
    baseToDerivs = new Map();
    for (let i = 0; i < N; i++) {
      if (W[i].d !== curDeck) continue;
      deckSet.add(i);
      if (W[i].k === 'b') baseSet.add(i); else derivSet.add(i);
    }
    const link = (bi, di) => {
      if (!baseSet.has(bi) || !derivSet.has(di)) return;
      let list = baseToDerivs.get(bi);
      if (!list) { list = []; baseToDerivs.set(bi, list); }
      if (!list.includes(di)) list.push(di);
    };
    for (const bi of baseSet) {
      const x = W[bi];
      if (x.r) for (const r of x.r) { const di = findWord(r[0]); if (di >= 0) link(bi, di); }
      if (x.f) for (const f of x.f) { const di = findWord(f[1]); if (di >= 0) link(bi, di); }
    }
    for (const di of derivSet) {
      const x = W[di];
      if (x.r) for (const r of x.r) { const bi = findWord(r[0]); if (bi >= 0) link(bi, di); }
    }
  }
  const inDeck = i => deckSet.has(i);
  const LS_KEY = 'kv.state.v2';
  const IDB_NAME = 'kaoyan-vocab';
  const IDB_STORE = 'progress';
  const IDB_KEY = 'state';
  const SCHEMA = 2;
  const MARK = { 0: '未学', 1: '熟悉', 2: '认识', 3: '困难' };
  const MARK_CLS = { 1: 'known', 2: 'vague', 3: 'unknown' };

  /* ---------------- 状态 ---------------- */
  const DEF = {
    v: SCHEMA,
    marks: {},                 // i -> 1|2|3
    fsrs: {},                  // i -> {s,d,due,last,reps,lapses,st}
    session: null,             // {ids,pos,results,visited,mode,pmode,label,kind,round,startedAt}
    settings: {
      phon: true, autoSpeak: false, hideEx: false, skipKnown: true,
      font: 22, theme: 'auto', bg: 'desk', deskTod: 'auto', deck: 'kaoyan',
      bgBlur: 0, bgShade: 30, pmode: 'mix', painlessDeriv: true,
      kind: 'base', round: 'fresh', limit: 20, order: 'rand'
    },
    updated: 0
  };
  let saveTimer = null;
  let storageStatus = { ls: false, idb: false, savedAt: 0, bytes: 0, err: '' };

  let S = load();

  /* ---------- IndexedDB ---------- */
  const IDB = {
    db: null,
    ready: null,
    open() {
      if (this.ready) return this.ready;
      this.ready = new Promise(resolve => {
        if (!window.indexedDB) { resolve(null); return; }
        let req;
        try { req = indexedDB.open(IDB_NAME, 1); } catch (e) { resolve(null); return; }
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
        };
        req.onsuccess = () => { this.db = req.result; resolve(this.db); };
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
        setTimeout(() => resolve(this.db), 1500); // 某些隐私模式下会一直挂起
      });
      return this.ready;
    },
    async put(value) {
      const db = await this.open();
      if (!db) return false;
      return new Promise(resolve => {
        try {
          const tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).put(value, IDB_KEY);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
          tx.onabort = () => resolve(false);
        } catch (e) { resolve(false); }
      });
    },
    async get() {
      const db = await this.open();
      if (!db) return null;
      return new Promise(resolve => {
        try {
          const tx = db.transaction(IDB_STORE, 'readonly');
          const r = tx.objectStore(IDB_STORE).get(IDB_KEY);
          r.onsuccess = () => resolve(r.result || null);
          r.onerror = () => resolve(null);
        } catch (e) { resolve(null); }
      });
    }
  };

  function normalize(o) {
    if (!o || typeof o !== 'object') return null;
    const out = JSON.parse(JSON.stringify(DEF));
    out.marks = o.marks && typeof o.marks === 'object' ? o.marks : {};
    out.fsrs = o.fsrs && typeof o.fsrs === 'object' ? o.fsrs : {};
    out.session = o.session || null;
    out.settings = Object.assign({}, DEF.settings, o.settings || {});
    out.updated = o.updated || 0;
    return out;
  }

  function load() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (raw) { storageStatus.ls = true; return normalize(JSON.parse(raw)) || JSON.parse(JSON.stringify(DEF)); }
    } catch (e) { /* 损坏则忽略，后面用 IDB 兜底 */ }
    return JSON.parse(JSON.stringify(DEF));
  }

  // 启动时用 IDB 里的较新副本覆盖内存（localStorage 只是快照）
  async function hydrateFromIDB() {
    const fromIdb = await IDB.get();
    storageStatus.idb = !!(await IDB.open());
    if (!fromIdb) return false;
    const cand = normalize(fromIdb);
    if (!cand) return false;
    if ((cand.updated || 0) > (S.updated || 0)) {
      S = cand;
      persistLS();
      return true;
    }
    return false;
  }

  function persistLS() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(S));
      storageStatus.ls = true;
      return true;
    } catch (e) {
      storageStatus.ls = false;
      storageStatus.err = '本机存储写入失败';
      return false;
    }
  }

  function save(now) {
    if (saveTimer) clearTimeout(saveTimer);
    const doSave = () => {
      S.updated = Date.now();
      const ok = persistLS();
      const json = JSON.stringify(S);
      storageStatus.bytes = json.length;
      storageStatus.savedAt = S.updated;
      IDB.put(S).then(ok2 => {
        storageStatus.idb = ok2;
        if (!ok && !ok2) toast('保存失败：浏览器存储被禁用');
      });
      return ok;
    };
    if (now) return doSave();
    saveTimer = setTimeout(doSave, 220);
  }
  /* ---------------- FSRS-5 记忆调度引擎（无痛模式内核） ---------------- */
  const FSRS_W = [
    0.40255, 1.18385, 3.173, 15.69105,
    7.1949, 0.5345, 1.4604, 0.0046,
    1.54575, 0.1192, 1.01925, 1.9395,
    0.11, 0.29605, 2.2698, 0.2315,
    2.9898, 0.51655, 0.6621
  ];
  const FSRS_DECAY = -0.5;
  const FSRS_FACTOR = 19 / 81;
  const FSRS_RETENTION = 0.9;
  const DAY_MS = 86400000;

  function fsrsClamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
  function fsrsRound2(v) { return Math.round(v * 100) / 100; }

  function fsrsRetrievability(card, now) {
    if (!card || !card.s || !card.last) return 0;
    const elapsedDays = Math.max(0, (now - card.last) / DAY_MS);
    return Math.pow(1 + FSRS_FACTOR * elapsedDays / card.s, FSRS_DECAY);
  }

  function fsrsReview(prevCard, rating, now) {
    const t = now || Date.now();
    const g = fsrsClamp(rating | 0, 1, 4);
    let s, d, reps, lapses, st;

    if (!prevCard || !prevCard.reps) {
      // 禁止一次毕业：首次见到最高按 Good (3) 起步，需经跨间隔二次确认才进入熟悉
      const initG = g === 4 ? 3 : g;
      s = FSRS_W[initG - 1];
      d = fsrsClamp(FSRS_W[4] - Math.exp(FSRS_W[5] * (initG - 1)) + 1, 1, 10);
      reps = 1;
      lapses = initG === 1 ? 1 : 0;
      st = initG === 1 ? 1 : 2;
    } else {
      const elapsedDays = Math.max(0, (t - (prevCard.last || t)) / DAY_MS);
      const oldS = Math.max(0.1, prevCard.s || 0.4);
      const oldD = fsrsClamp(prevCard.d || 5, 1, 10);
      const d0Easy = fsrsClamp(FSRS_W[4] - Math.exp(FSRS_W[5] * 3) + 1, 1, 10);
      d = fsrsClamp(FSRS_W[7] * d0Easy + (1 - FSRS_W[7]) * (oldD - FSRS_W[6] * (g - 3)), 1, 10);

      if (elapsedDays < 1) {
        s = oldS * Math.exp(FSRS_W[17] * (g - 3 + FSRS_W[18]));
        // 多次模糊（Hard）也稳步提升稳定性、拉长间隔，逐渐降低复习权重
        if (g === 2) s = Math.max(s, oldS * 1.2);
      } else {
        const R = Math.pow(1 + FSRS_FACTOR * elapsedDays / oldS, FSRS_DECAY);
        if (g === 1) {
          s = FSRS_W[11] * Math.pow(oldD, -FSRS_W[12]) *
            (Math.pow(oldS + 1, FSRS_W[13]) - 1) * Math.exp(FSRS_W[14] * (1 - R));
        } else {
          const hardPenalty = g === 2 ? FSRS_W[15] : 1;
          const easyBonus = g === 4 ? FSRS_W[16] : 1;
          s = oldS * (1 + Math.exp(FSRS_W[8]) * (11 - oldD) * Math.pow(oldS, -FSRS_W[9]) *
            (Math.exp((1 - R) * FSRS_W[10]) - 1) * hardPenalty * easyBonus);
          if (g === 2) s = Math.max(s, oldS * 1.35);
        }
      }
      s = Math.max(0.1, s);
      reps = (prevCard.reps || 0) + 1;
      lapses = (prevCard.lapses || 0) + (g === 1 ? 1 : 0);
      st = g === 1 ? 3 : 2;
    }

    let due;
    if (g === 1) {
      due = t + 10 * 60 * 1000;
    } else if (reps === 1) {
      // 首次通过统一安排 1~2 天后二次确认（Hard 1 天，Good 2 天）
      const confirmDays = g === 2 ? 1 : 2;
      due = t + confirmDays * DAY_MS;
    } else {
      let intervalDays = Math.max(1, Math.round(s / FSRS_FACTOR * (Math.pow(FSRS_RETENTION, 1 / FSRS_DECAY) - 1)));
      if (g === 2) {
        // 多次模糊的间隔随次数逐步拉长，降低后续复习权重
        const fuzzyFloor = Math.min(21, Math.round(Math.pow(1.65, reps - 1)));
        intervalDays = Math.max(fuzzyFloor, Math.min(intervalDays, Math.round(s * 0.85) || 1));
      }
      due = t + intervalDays * DAY_MS;
    }

    return { s: fsrsRound2(s), d: fsrsRound2(d), due, last: t, reps, lapses, st };
  }

  // 根据 FSRS 状态与复习次数映射三态（1 熟悉 / 2 模糊 / 3 不会）：
  // 禁止一次通过，至少 2 次跨间隔确认（或多次模糊积累高稳定性）才标为熟悉
  function fsrsToMark(card, rating) {
    if (!card) return 0;
    if (rating === 1 || card.st === 3 || card.s < 1.0) return 3;
    if (card.reps < 2) return 2;
    if (rating >= 3 && card.s >= 4.0) return 1;
    if (rating === 2 && card.reps >= 4 && card.s >= 5.0) return 1;
    if (rating == null && card.s >= 4.0) return 1;
    return 2;
  }

  // 根据无痛过词时的自然浏览行为自动推断评分（1~4），并对长时间挂机做截断
  function inferPainlessRating(dwellMs, revealed, afterRevealMs) {
    const total = Math.min(Math.max(0, dwellMs || 0), 20000);
    const after = Math.min(Math.max(0, afterRevealMs || 0), 20000);
    if (!revealed) {
      return total < 3500 ? 4 : 3;
    }
    if (after < 2000 && total < 4500) return 3;
    if (after < 6500) return 2;
    return 1;
  }

  // 计算到期词的复习优先级（越小越优先）：
  // 结合当前记忆保留率 R(t,S)，并对多次模糊/高频复习词施加权重衰减
  function fsrsReviewPriority(card, now) {
    const R = fsrsRetrievability(card, now);
    let score = R;
    if (card.st === 3 || (card.lapses > 0 && card.s < 2)) {
      score -= 0.12; // 遗忘重学词优先巩固
    } else if (card.reps >= 2 && card.s >= 1.2) {
      // 多次模糊或多次复习的词逐步降低复习权重，避免反复霸占复习队列
      const freqDamping = Math.min(0.28, (card.reps - 1) * 0.055 + Math.log2(1 + card.s) * 0.03);
      score += freqDamping;
    }
    return score;
  }

  function recordFsrsReview(i, rating, now) {
    const next = fsrsReview(S.fsrs[i], rating, now || Date.now());
    S.fsrs[i] = next;
    const autoMark = fsrsToMark(next, rating);
    setMark(i, autoMark);
    return { card: next, mark: autoMark };
  }

  const DERIV_RATIO = 0.2; // 含派生词时按固定 20% 比例穿插

  // 按固定比例穿插派生词，并优先选取与本次大纲词同根/相关的派生词
  function mixRelatedDerivs(baseIds, derivPool, totalCap, ratio) {
    const r = ratio || DERIV_RATIO;
    if (!baseIds.length) return totalCap > 0 ? derivPool.slice(0, totalCap) : derivPool.slice();
    if (!derivPool.length) return totalCap > 0 ? baseIds.slice(0, totalCap) : baseIds.slice();

    const targetTotal = totalCap > 0
      ? Math.min(totalCap, baseIds.length + derivPool.length)
      : baseIds.length + Math.min(derivPool.length, Math.round(baseIds.length * r / (1 - r)));
    const derivTarget = targetTotal >= 5 ? Math.min(derivPool.length, Math.max(1, Math.round(targetTotal * r))) : 0;
    const baseTarget = Math.min(baseIds.length, targetTotal - derivTarget);
    const chosenBases = baseIds.slice(0, baseTarget);
    if (!derivTarget) return chosenBases;

    const derivAllowed = new Set(derivPool);
    const pickedSet = new Set();
    const attached = new Map(); // basePos -> [derivId, ...]
    let pickedCount = 0;

    // 第一轮：优先挑与本次大纲词直接关联的派生词（每个大纲词先取 1 个）
    for (let pos = 0; pos < chosenBases.length && pickedCount < derivTarget; pos++) {
      const rels = baseToDerivs.get(chosenBases[pos]);
      if (!rels) continue;
      for (const di of rels) {
        if (derivAllowed.has(di) && !pickedSet.has(di)) {
          pickedSet.add(di);
          attached.set(pos, [di]);
          pickedCount++;
          break;
        }
      }
    }
    // 第二轮：如果关联派生词还不够，允许同一大纲词再补第 2 个关联派生词
    for (let pos = 0; pos < chosenBases.length && pickedCount < derivTarget; pos++) {
      const rels = baseToDerivs.get(chosenBases[pos]);
      if (!rels) continue;
      for (const di of rels) {
        if (derivAllowed.has(di) && !pickedSet.has(di)) {
          pickedSet.add(di);
          const arr = attached.get(pos) || [];
          arr.push(di);
          attached.set(pos, arr);
          pickedCount++;
          break;
        }
      }
    }
    // 兜底：若本次大纲词关联派生词不足目标比例，再从剩余派生池补足
    const fallbackDerivs = [];
    for (const di of derivPool) {
      if (pickedCount >= derivTarget) break;
      if (!pickedSet.has(di)) {
        pickedSet.add(di);
        fallbackDerivs.push(di);
        pickedCount++;
      }
    }

    // 穿插排布：关联派生词紧随对应大纲词后出现，兜底派生词按节奏均匀穿插
    const out = [];
    const stride = fallbackDerivs.length ? Math.max(2, Math.floor(chosenBases.length / fallbackDerivs.length)) : 0;
    let fi = 0;
    for (let pos = 0; pos < chosenBases.length; pos++) {
      out.push(chosenBases[pos]);
      const relList = attached.get(pos);
      if (relList) for (const di of relList) out.push(di);
      if (stride && fi < fallbackDerivs.length && (pos + 1) % stride === 0) {
        out.push(fallbackDerivs[fi++]);
      }
    }
    while (fi < fallbackDerivs.length) out.push(fallbackDerivs[fi++]);
    return out;
  }

  const isPermMastered = fc => !!(fc && (fc.mute || fc.s >= 3000));

  function painlessStats(now) {
    const t = now || Date.now();
    let due = 0, fresh = 0, learned = 0;
    for (const i of baseSet) {
      const fc = S.fsrs[i];
      const m = markOf(i);
      if (!fc && !m) {
        fresh++;
      } else {
        learned++;
        if (isPermMastered(fc)) continue;
        if ((fc && (fc.due <= t || fsrsRetrievability(fc, t) < 0.85)) || (!fc && (m === 2 || m === 3))) due++;
      }
    }
    return { due, fresh, learned };
  }

  function buildOrderedByPmode(idSet, pmode, cap) {
    const now = Date.now();
    const dueList = [];
    const freshList = [];
    const upcomingList = [];

    for (const i of idSet) {
      const fc = S.fsrs[i];
      if (isPermMastered(fc)) continue;
      const m = markOf(i);
      if (!fc && !m) {
        freshList.push(i);
      } else if ((fc && (fc.due <= now || fsrsRetrievability(fc, now) < 0.85)) || (!fc && (m === 2 || m === 3))) {
        const score = fc ? fsrsReviewPriority(fc, now) : (m === 3 ? 0.1 : 0.45);
        dueList.push({ i, score });
      } else {
        const score = fc ? fsrsReviewPriority(fc, now) : 0.95;
        upcomingList.push({ i, score });
      }
    }

    dueList.sort((a, b) => a.score - b.score);
    upcomingList.sort((a, b) => a.score - b.score);
    const dueIds = dueList.map(x => x.i);
    const upcomingIds = upcomingList.map(x => x.i);
    shuffle(freshList);

    let combined;
    if (pmode === 'review') {
      combined = dueIds.concat(freshList, upcomingIds);
    } else if (pmode === 'new') {
      combined = freshList.concat(dueIds, upcomingIds);
    } else {
      combined = [];
      let di = 0, fi = 0;
      const target = cap > 0 ? cap : (dueIds.length + freshList.length);
      while (combined.length < target && (di < dueIds.length || fi < freshList.length)) {
        if (fi < freshList.length) combined.push(freshList[fi++]);
        if (combined.length < target && di < dueIds.length) combined.push(dueIds[di++]);
        if (combined.length < target && fi < freshList.length) combined.push(freshList[fi++]);
      }
      if (combined.length < target) {
        combined = combined.concat(upcomingIds.slice(0, target - combined.length));
      }
    }
    return cap > 0 ? combined.slice(0, cap) : combined;
  }

  function buildPainlessPool(pmode, limit, includeDeriv) {
    const cap = limit > 0 ? limit : 20;
    const basePool = buildOrderedByPmode(baseSet, pmode, cap);
    if (!includeDeriv || !derivSet.size) return basePool;
    const derivPool = buildOrderedByPmode(derivSet, pmode, 0);
    return mixRelatedDerivs(basePool, derivPool, cap, DERIV_RATIO);
  }

  const markOf = i => S.marks[i] || 0;
  function setMark(i, val) {
    const v = val ? (+val) : 0;
    if (v === 0) delete S.marks[i]; else S.marks[i] = v;
    if (typeof syncMarkChanged === 'function') syncMarkChanged(i, v);
  }

  /* ---------------- 工具 ---------------- */
  const $ = s => document.querySelector(s);
  const $$ = s => Array.from(document.querySelectorAll(s));
  const esc = s => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  let toastT = null;
  function toast(msg, action) {
    const el = $('#toast');
    el.innerHTML = esc(msg) + (action ? ' <button>撤销</button>' : '');
    if (action) el.querySelector('button').onclick = () => { action(); el.classList.remove('show'); };
    el.hidden = false;
    requestAnimationFrame(() => el.classList.add('show'));
    clearTimeout(toastT);
    toastT = setTimeout(() => el.classList.remove('show'), action ? 4200 : 1900);
  }

  /* ---------------- 外观、背景与自适应主题 ---------------- */
  const sysDarkMQ = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  let bgSeed = Date.now();
  let bingIdx = 0;
  let lastBgKey = '';
  const TOD_LABEL = { dawn: '清晨 · 晨曦', day: '白天 · 晴光', sunset: '黄昏 · 暮霞', night: '夜晚 · 暖灯' };

  // 全景复用同一个场景，关闭后回到当前学习位置。
  const panorama = $('#desk-panorama');
  const desk = $('#bg-desk');
  $('#desk-preview').addEventListener('click', () => {
    panorama.showModal();
    panorama.append(desk);
  });
  panorama.addEventListener('click', () => panorama.close());
  panorama.addEventListener('close', () => {
    $('#bg-scrim').before(desk);
    if (curView === 'study') $('#card').focus({ preventScroll: true });
  });

  function computeDeskTod(d) {
    const now = d || new Date();
    const h = now.getHours() + now.getMinutes() / 60;
    if (h >= 5.5 && h < 8.5) return 'dawn';
    if (h >= 8.5 && h < 16.5) return 'day';
    if (h >= 16.5 && h < 19.0) return 'sunset';
    return 'night';
  }

  function activeDeskTod() {
    const pref = S.settings.deskTod || 'auto';
    return pref === 'auto' ? computeDeskTod() : pref;
  }

  function resolveTheme() {
    const pref = S.settings.theme || 'auto';
    if (pref === 'light' || pref === 'dark') return pref;
    const bg = S.settings.bg || 'desk';
    if (bg === 'desk') {
      const tod = activeDeskTod();
      return (tod === 'dawn' || tod === 'day') ? 'light' : 'dark';
    }
    // 无背景或普通图床背景：默认跟随系统深浅模式
    return (sysDarkMQ && sysDarkMQ.matches) ? 'dark' : 'light';
  }

  function loadPhotoBg(bg, force) {
    const el = $('#bg-photo');
    if (!el) return;
    const key = bg + ':' + (bg === 'bing' ? bingIdx : bgSeed);
    if (!force && lastBgKey === key && el.classList.contains('ready')) return;
    lastBgKey = key;

    const isFile = location.protocol === 'file:';
    const primaryUrl = bg === 'acg'
      ? `https://www.loliapi.com/acg/?r=${bgSeed}`
      : (isFile
        ? `https://bing.img.run/1920x1080.php?r=${bingIdx}`
        : `/api/bing?idx=${bingIdx}`);
    const fallbackUrl = bg === 'bing' ? 'https://bing.img.run/1920x1080.php' : '';

    const applyImg = (url, canFallback) => {
      const img = new Image();
      img.onload = () => {
        if ((S.settings.bg || 'desk') !== bg) return;
        el.style.backgroundImage = `url("${url}")`;
        el.classList.add('ready');
      };
      img.onerror = () => {
        if (canFallback && fallbackUrl) {
          applyImg(fallbackUrl, false);
        } else {
          el.classList.remove('ready');
        }
      };
      img.src = url;
    };
    applyImg(primaryUrl, true);
  }

  // 只重绘遮罩，拖动滑块时不重新请求图床。
  const bgBlur = $('#set-bg-blur');
  const bgShade = $('#set-bg-shade');
  function previewBgEffects() {
    const style = $('#bg-scrim').style;
    style.setProperty('--bg-filter', bgBlur.valueAsNumber ? `blur(${bgBlur.value}px)` : 'none');
    style.setProperty('--bg-shade', bgShade.value + '%');
    $('#bg-blur-value').value = bgBlur.value;
    $('#bg-shade-value').value = bgShade.value + '%';
  }
  $('#bg-effects').addEventListener('input', previewBgEffects);
  $('#bg-effects').addEventListener('change', () => {
    S.settings.bgBlur = bgBlur.valueAsNumber;
    S.settings.bgShade = bgShade.valueAsNumber;
    save(true);
  });

  function syncTheme(forceBg) {
    const bg = S.settings.bg || 'desk';
    const tod = activeDeskTod();
    const effTheme = resolveTheme();

    document.documentElement.dataset.theme = effTheme;
    document.documentElement.style.setProperty('--fs', (S.settings.font || 22) + 'px');
    document.body.dataset.bg = bg;
    document.body.dataset.tod = tod;
    if (bg !== 'desk' && panorama.open) panorama.close();

    const meta = document.querySelector('meta[name=theme-color]');
    if (meta) meta.content = effTheme === 'light' ? '#eef2f9' : '#0c101b';

    if (bg === 'acg' || bg === 'bing') {
      loadPhotoBg(bg, !!forceBg);
    } else {
      const el = $('#bg-photo');
      if (el) el.classList.remove('ready');
    }

    // 同步设置页背景/主题提示
    const bgStatus = $('#bg-status');
    if (bgStatus) {
      const names = { desk: '动态书桌 · ' + TOD_LABEL[tod], acg: '插画壁纸', bing: '必应每日壁纸', none: '纯色背景' };
      bgStatus.textContent = names[bg] || '动态书桌';
    }
    const todRow = $('#desk-tod-row');
    if (todRow) todRow.hidden = bg !== 'desk';
    const photoRow = $('#bg-photo-row');
    if (photoRow) photoRow.hidden = !(bg === 'acg' || bg === 'bing');
    const srcHint = $('#bg-source-hint');
    if (srcHint) {
      srcHint.textContent = bg === 'acg'
        ? '来源：随机插画壁纸'
        : (bg === 'bing' ? `来源：微软必应每日壁纸（第 ${bingIdx + 1} 天）` : '');
    }
    const autoHint = $('#theme-auto-hint');
    if (autoHint) {
      const modeTxt = effTheme === 'light' ? '浅色' : '深色';
      if ((S.settings.theme || 'auto') === 'auto') {
        autoHint.textContent = bg === 'desk'
          ? `当前为自动模式：动态书桌「${TOD_LABEL[tod]}」已匹配${modeTxt}主题`
          : `当前为自动模式：已跟随系统外观（${modeTxt}）`;
      } else {
        autoHint.textContent = `当前已手动锁定为${modeTxt}主题`;
      }
    }
  }

  if (sysDarkMQ) {
    const onSysChange = () => { if ((S.settings.theme || 'auto') === 'auto') syncTheme(); };
    if (sysDarkMQ.addEventListener) sysDarkMQ.addEventListener('change', onSysChange);
    else if (sysDarkMQ.addListener) sysDarkMQ.addListener(onSysChange);
  }

  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  /* ---------------- 统计（主进度聚焦必备大纲词，派生词单独统计为额外收获） ---------------- */
  function counts() {
    let k = 0, v = 0, u = 0;
    let dk = 0, dv = 0, du = 0;
    for (const key in S.marks) {
      const idx = +key;
      if (!inDeck(idx)) continue;
      const m = S.marks[key];
      if (baseSet.has(idx)) {
        if (m === 1) k++; else if (m === 2) v++; else if (m === 3) u++;
      } else if (derivSet.has(idx)) {
        if (m === 1) dk++; else if (m === 2) dv++; else if (m === 3) du++;
      }
    }
    const total = baseSet.size;
    const derivTotal = derivSet.size;
    return {
      known: k, vague: v, unknown: u, marked: k + v + u, fresh: total - (k + v + u), total,
      derivKnown: dk, derivVague: dv, derivUnknown: du, derivMarked: dk + dv + du, derivTotal
    };
  }

  /* ---------------- 视图切换 ---------------- */
  let curView = 'home';
  function go(view) {
    curView = view;
    $$('.view').forEach(v => { v.hidden = v.id !== 'view-' + view; });
    $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.view === view));
    window.scrollTo(0, 0);
    if (view === 'home') renderHome();
    if (view === 'list') renderList(true);
    if (view === 'export') renderExport();
    if (view === 'settings') renderSettings();
  }
  $('#tabs').addEventListener('click', e => {
    const t = e.target.closest('.tab');
    if (t) go(t.dataset.view);
  });

  /* ---------------- 概览 ---------------- */
  const sel = { kind: 'base', round: 'fresh', limit: 20, order: 'rand', pmode: 'mix', painlessDeriv: true };
  const PMODE_LABEL = { mix: '无痛混合', review: '优先复习', new: '优先新词' };

  function poolFor(kind, round) {
    const out = [];
    for (const i of deckSet) {
      const x = W[i];
      if (kind === 'base' && x.k !== 'b') continue;
      if (kind === 'deriv' && x.k !== 'd') continue;
      if (kind === 'sense' && !(x.k === 'b' && x.y)) continue;
      const m = markOf(i);
      if (round === 'fresh' && m) continue;
      if (round === 'weak' && m !== 2 && m !== 3) continue;
      if (round === 'vague' && m !== 2) continue;
      if (round === 'unknown' && m !== 3) continue;
      if (round === 'review' && S.settings.skipKnown && m === 1) continue;
      out.push(i);
    }
    return out;
  }

  function updateCounts() {
    const c = counts();
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    set('st-known', c.known); set('st-vague', c.vague); set('st-unknown', c.unknown); set('st-fresh', c.fresh);
    set('home-done', c.marked); set('home-total', '/ ' + c.total);
    const bar = document.getElementById('home-bar');
    if (bar) bar.style.width = (c.total ? (c.marked / c.total * 100) : 0).toFixed(2) + '%';
    const sub = document.getElementById('home-sub');
    if (sub) sub.textContent = `熟悉 ${c.known} · 认识 ${c.vague} · 困难 ${c.unknown} · 未学 ${c.fresh}`;
    set('st-deriv-known', c.derivMarked);
    set('st-deriv-total', '/ ' + c.derivTotal);
    const dSub = document.getElementById('st-deriv-sub');
    if (dSub) {
      dSub.textContent = c.derivMarked
        ? '已计入额外掌握派生词，点击查看拓展词表'
        : '不计入必备大纲进度，点击查看拓展词表';
    }
    const bonusCard = document.getElementById('deriv-bonus-card');
    if (bonusCard) bonusCard.hidden = c.derivTotal === 0;
  }

  function syncScopeFromSettings() {
    sel.pmode = S.settings.pmode || 'mix';
    sel.painlessDeriv = S.settings.painlessDeriv !== false;
    sel.kind = S.settings.kind || 'base';
    sel.round = S.settings.round || 'fresh';
    sel.limit = S.settings.limit != null ? +S.settings.limit : 20;
    sel.order = S.settings.order || 'rand';
    $$('#chips-painless .pmode').forEach(b => {
      const on = b.dataset.pmode === sel.pmode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    if ($('#set-painless-deriv')) $('#set-painless-deriv').checked = sel.painlessDeriv;
    if ($('#inp-painless-limit')) $('#inp-painless-limit').value = String(sel.limit > 0 ? sel.limit : 20);
    $$('#chips-kind .chip').forEach(x => x.classList.toggle('active', x.dataset.kind === sel.kind));
    $$('#chips-round .chip').forEach(x => x.classList.toggle('active', x.dataset.round === sel.round));
    if ($('#sel-limit')) $('#sel-limit').value = String(sel.limit);
    if ($('#sel-order')) $('#sel-order').value = sel.order;
  }

  function renderHome() {
    updateCounts();
    syncScopeFromSettings();

    const ps = painlessStats();
    const hintParts = [];
    if (ps.due) hintParts.push(`待巩固大纲 ${ps.due} 词`);
    if (ps.fresh) hintParts.push(`未学大纲 ${ps.fresh} 词`);
    if (sel.painlessDeriv) hintParts.push('穿插关联派生词');
    $('#start-hint').textContent = hintParts.length
      ? `${PMODE_LABEL[sel.pmode]} · ${hintParts.join(' · ')}`
      : '大纲词都过了一遍，随时可以继续轻松复习';

    const mn = poolFor(sel.kind, sel.round).length;
    const mHint = $('#manual-hint');
    if (mHint) {
      mHint.textContent = mn
        ? (sel.kind === 'all' ? `符合条件 ${mn} 个词（将按 80% 大纲 + 20% 关联派生词出题）` : `符合条件 ${mn} 个词`)
        : '这个范围里没有词了，换个范围试试';
    }

    // 继续上一轮
    const s = S.session;
    const box = $('#home-resume');
    if (s && !s.done && s.pos < s.ids.length) {
      box.hidden = false;
      $('#resume-info').textContent =
        `${s.label}　已完成 ${s.pos} / ${s.ids.length}，还剩 ${s.ids.length - s.pos} 个`;
    } else {
      box.hidden = true;
    }
  }

  $('#chips-painless').addEventListener('click', e => {
    const b = e.target.closest('.pmode'); if (!b) return;
    sel.pmode = b.dataset.pmode;
    S.settings.pmode = sel.pmode;
    save();
    syncSettingsChanged();
    renderHome();
  });
  if ($('#set-painless-deriv')) {
    $('#set-painless-deriv').addEventListener('change', e => {
      sel.painlessDeriv = e.target.checked;
      S.settings.painlessDeriv = sel.painlessDeriv;
      save();
      syncSettingsChanged();
      renderHome();
    });
  }
  if ($('#deriv-bonus-card')) {
    $('#deriv-bonus-card').addEventListener('click', () => {
      go('list');
      listState.filter = 'deriv';
      $$('#chips-filter .chip').forEach(x => x.classList.toggle('active', x.dataset.filter === 'deriv'));
      renderList(true);
    });
  }
  $('#chips-kind').addEventListener('click', e => {
    const b = e.target.closest('.chip'); if (!b) return;
    sel.kind = b.dataset.kind;
    S.settings.kind = sel.kind;
    save();
    syncSettingsChanged();
    renderHome();
  });
  $('#chips-round').addEventListener('click', e => {
    const b = e.target.closest('.chip'); if (!b) return;
    sel.round = b.dataset.round;
    S.settings.round = sel.round;
    save();
    syncSettingsChanged();
    renderHome();
  });
  function parseLimitInput(raw, allowZero) {
    const n = parseInt(String(raw || '').trim(), 10);
    if (isNaN(n) || n < 0) return 20;
    if (n === 0) return allowZero ? 0 : 20;
    return Math.min(allowZero ? 5000 : 500, n);
  }
  if ($('#inp-painless-limit')) {
    const onPainlessLimit = e => {
      const val = parseLimitInput(e.target.value, false);
      sel.limit = val;
      S.settings.limit = val;
      if (e.type === 'change') e.target.value = String(val);
      if ($('#sel-limit')) $('#sel-limit').value = String(val);
      save();
      syncSettingsChanged();
    };
    $('#inp-painless-limit').addEventListener('change', onPainlessLimit);
    $('#inp-painless-limit').addEventListener('input', e => {
      const n = parseInt(e.target.value, 10);
      if (n >= 1 && n <= 500) {
        sel.limit = n;
        S.settings.limit = n;
        if ($('#sel-limit')) $('#sel-limit').value = String(n);
      }
    });
  }
  $('#sel-limit').addEventListener('change', e => {
    const val = parseLimitInput(e.target.value, true);
    sel.limit = val;
    S.settings.limit = val;
    e.target.value = String(val);
    if ($('#inp-painless-limit') && val > 0) $('#inp-painless-limit').value = String(Math.min(500, val));
    save();
    syncSettingsChanged();
  });
  $('#sel-limit').addEventListener('input', e => {
    const n = parseInt(e.target.value, 10);
    if (!isNaN(n) && n >= 0 && n <= 5000) {
      sel.limit = n;
      S.settings.limit = n;
      if ($('#inp-painless-limit') && n > 0) $('#inp-painless-limit').value = String(Math.min(500, n));
    }
  });
  $('#sel-order').addEventListener('change', e => {
    sel.order = e.target.value;
    S.settings.order = sel.order;
    save();
    syncSettingsChanged();
  });

  function startPainlessSession(pmode) {
    const mode = pmode || S.settings.pmode || 'mix';
    const withDeriv = S.settings.painlessDeriv !== false;
    const lim = sel.limit > 0 ? Math.min(500, sel.limit) : 20;
    const ids = buildPainlessPool(mode, lim, withDeriv);
    if (!ids.length) { toast('当前词库还没有可过词汇'); return; }
    S.session = {
      ids, pos: 0, results: [], visited: {},
      mode: 'painless', pmode: mode,
      label: '无痛模式 · ' + (PMODE_LABEL[mode] || '无痛混合') + (withDeriv ? '（含关联派生）' : ''),
      startedAt: Date.now()
    };
    save(true);
    go('study');
    renderCard();
  }

  $('#btn-start').addEventListener('click', () => startPainlessSession(sel.pmode));
  $('#btn-start-manual').addEventListener('click', () => {
    const pool = poolFor(sel.kind, sel.round);
    if (!pool.length) { toast('这个范围里没有词了'); return; }
    startSession(pool, {
      mode: 'manual', kind: sel.kind, round: sel.round, limit: sel.limit, order: sel.order,
      label: labelOf(sel.kind) + ' · ' + labelOf2(sel.round)
    });
  });
  $('#btn-resume').addEventListener('click', () => {
    if (!S.session) return;
    go('study'); renderCard();
  });
  $('#btn-drop').addEventListener('click', () => {
    S.session = null; save(true); renderHome(); toast('已丢弃上一轮');
  });

  const labelOf = k => ({ all: '全部词', base: '大纲词', deriv: '派生词', sense: '熟词生义' })[k] || '全部词';
  const labelOf2 = r => ({ fresh: '新词', weak: '认识+困难', vague: '认识', unknown: '困难', review: '重过' })[r] || r;

  function orderPool(arr, order) {
    const ids = arr.slice();
    if (order === 'seq') {
      ids.sort((a, b) => W[a].w.toLowerCase().localeCompare(W[b].w.toLowerCase()));
    } else if (order === 'rand') {
      shuffle(ids);
    } else {
      const fresh = shuffle(ids.filter(i => !markOf(i)));
      const rest = shuffle(ids.filter(i => markOf(i)));
      return fresh.concat(rest);
    }
    return ids;
  }

  function startSession(pool, opt) {
    let ids;
    if (opt.kind === 'all') {
      const basePool = orderPool(pool.filter(i => W[i].k === 'b'), opt.order);
      const derivPool = orderPool(pool.filter(i => W[i].k === 'd'), opt.order);
      ids = mixRelatedDerivs(basePool, derivPool, opt.limit, DERIV_RATIO);
    } else {
      ids = orderPool(pool, opt.order);
      if (opt.limit > 0) ids = ids.slice(0, opt.limit);
    }
    S.session = {
      ids, pos: 0, results: [], visited: {},
      mode: opt.mode || 'manual',
      label: opt.label,
      kind: opt.kind, round: opt.round, startedAt: Date.now()
    };
    save(true);
    go('study');
    renderCard();
  }

  /* ---------------- 卡片与无痛滑动交互 ---------------- */
  let cardTrack = { i: -1, shownAt: 0, revealed: false, revealedAt: 0 };
  const isPainless = () => !!(S.session && S.session.mode === 'painless');

  function renderCard() {
    const s = S.session;
    if (!s) { go('home'); return; }
    if (s.pos >= s.ids.length) { finishSession(); return; }

    $('#study-done').hidden = true;
    $('#study-body').hidden = false;

    const painless = isPainless();
    $('#painless-bar').hidden = !painless;
    $('#markbar').hidden = painless;
    $('#studytools').hidden = painless;
    if ($('#btn-prev')) $('#btn-prev').disabled = s.pos <= 0;

    const i = s.ids[s.pos];
    const x = W[i];
    const card = $('#card');
    closeCardMenu();
    card.classList.remove('revealed', 'swiping', 'dissolving');
    card.style.transform = '';
    card.style.opacity = '';
    document.getElementById('card-detail').hidden = true;

    cardTrack = { i, shownAt: Date.now(), revealed: false, revealedAt: 0 };

    const total = s.ids.length;
    $('#study-bar').style.width = (s.pos / total * 100).toFixed(1) + '%';
    $('#study-count').textContent = (s.pos + 1) + ' / ' + total;
    $('#study-label').textContent = s.label || '';
    const rh = $('#reveal-hint');
    if (rh) rh.textContent = painless ? '轻点卡片看释义 · 左右滑动切换单词' : '轻点卡片 / 空格 显示释义';

    // 徽标
    const badges = [];
    if (x.k === 'd') badges.push('<span class="badge deriv">派生·词形</span>');
    if (x.y) badges.push('<span class="badge rare">含熟词生义</span>');
    const m = markOf(i);
    if (m) {
      const cls = MARK_CLS[m] ? ' st-' + MARK_CLS[m] : '';
      badges.push(`<span class="badge${cls}">${painless ? MARK[m] : '上次：' + MARK[m]}</span>`);
    } else if (painless) {
      badges.push('<span class="badge">新词</span>');
    }
    $('#card-badges').innerHTML = badges.join('');
    // 考试标签（高中/CET4/CET6/考研/IELTS/TOEFL/GRE/GMAT/SAT…）
    const etEl = $('#card-exam');
    if (etEl) etEl.innerHTML = examTagsHTML(x);

    $('#card-word').textContent = x.w;
    $('#card-phon').textContent = S.settings.phon ? (x.p || '') : '';
    $('#card-detail').innerHTML = detailHTML(x);
    if (S.settings.hideEx) card.classList.add('hide-ex'); else card.classList.remove('hide-ex');
    card.focus({ preventScroll: true });
  }

  function revealCard() {
    const card = $('#card');
    if (card.classList.contains('revealed')) return;
    card.classList.add('revealed');
    $('#card-detail').hidden = false;
    if (!cardTrack.revealed) {
      cardTrack.revealed = true;
      cardTrack.revealedAt = Date.now();
    }
    if (S.settings.autoSpeak) speak(currentWord());
  }

  function currentWord() {
    const s = S.session;
    return s ? W[s.ids[s.pos]] : null;
  }

  function painlessNext() {
    const s = S.session;
    if (!s || s.pos >= s.ids.length) return;
    s.visited = s.visited || {};
    const i = s.ids[s.pos];
    if (!s.visited[s.pos]) {
      const now = Date.now();
      const dwellMs = now - (cardTrack.shownAt || now);
      const afterRevealMs = cardTrack.revealed ? (now - (cardTrack.revealedAt || now)) : 0;
      const rating = inferPainlessRating(dwellMs, cardTrack.revealed, afterRevealMs);
      const prev = markOf(i);
      const res = recordFsrsReview(i, rating, now);
      const rec = { i, mark: res.mark, prev, rating };
      s.visited[s.pos] = rec;
      s.results.push(rec);
      // 难词本轮轻度复现：无痛模式下判为「不会」的词在 6 词后再轻度出现一次（每词每轮最多一次）
      if (rating === 1) {
        s.requeued = s.requeued || {};
        if (!s.requeued[i] && s.pos + 3 < s.ids.length) {
          s.requeued[i] = 1;
          const insertAt = Math.min(s.ids.length, s.pos + 6);
          s.ids.splice(insertAt, 0, i);
        }
      }
      updateCounts();
    }
    s.pos++;
    save(true);
    if (s.pos >= s.ids.length) finishSession(); else renderCard();
  }

  function painlessPrev() {
    const s = S.session;
    if (!s) return;
    if (s.pos <= 0) { toast('已经是第一个词了'); return; }
    s.pos--;
    save();
    $('#study-done').hidden = true;
    $('#study-body').hidden = false;
    renderCard();
  }

  function mark(n) {
    const s = S.session;
    if (!s || s.pos >= s.ids.length) return;
    const i = s.ids[s.pos];
    const prev = markOf(i);
    s.results.push({ i, mark: n, prev });
    if (n === 1 || n === 2 || n === 3) {
      const rMap = { 1: 4, 2: 2, 3: 1 };
      S.fsrs[i] = fsrsReview(S.fsrs[i], rMap[n], Date.now());
    }
    setMark(i, n);
    s.pos++;
    save(true);
    updateCounts();
    if (s.pos >= s.ids.length) finishSession(); else renderCard();
  }

  function undo() {
    const s = S.session;
    if (!s || !s.results.length) { toast('没有可撤销的'); return; }
    const r = s.results.pop();
    setMark(r.i, r.prev || 0);
    s.pos = Math.max(0, s.pos - 1);
    save(true);
    $('#study-done').hidden = true;
    $('#study-body').hidden = false;
    renderCard();
    toast('已撤销：' + W[r.i].w);
  }

  // 对应 stella.webp 的四格表情。换一句只更新对话，不重复结算。
  const stellaLines = {
    cheer: { alt: '举起双手欢呼', text: '你坚持到了最后一个词！\n来，和我击个掌！' },
    wink: { alt: '眨眼比耶', text: '又和这些词见了一面！\n下次读到它们，你会更有底气。' },
    star: { alt: '微笑着捧起星星', text: '有些词要多见几面才会熟。\n慢慢来，我陪你。' },
    book: { alt: '拿起书和铅笔', text: '每多认识一个词，\n就离读懂喜欢的那本书近一步。' }
  };

  function showStella(pose) {
    const { alt, text } = stellaLines[pose];
    const portrait = $('#stella-portrait');
    portrait.dataset.pose = pose;
    portrait.setAttribute('aria-label', 'Stella ' + alt);
    $('#stella-message').textContent = text;
  }

  $('#stella-next').addEventListener('click', () => {
    const poses = Object.keys(stellaLines);
    const current = poses.indexOf($('#stella-portrait').dataset.pose);
    showStella(poses[(current + 1) % poses.length]);
  });

  function finishSession() {
    const s = S.session;
    if (!s) return;
    let k = 0, v = 0, u = 0, sk = 0;
    for (const r of s.results) {
      if (r.mark === 1) k++; else if (r.mark === 2) v++; else if (r.mark === 3) u++; else sk++;
    }
    $('#study-body').hidden = true;
    $('#study-done').hidden = false;
    $('#done-title').textContent = '本轮完成 · ' + s.results.length + ' 词';
    $('#done-label').textContent = s.label;
    const weak = v + u;
    let pose = 'book';
    if (k === s.results.length) pose = 'cheer';
    else if (u + sk >= k + v) pose = 'star';
    else if (k > weak + sk) pose = 'wink';
    showStella(pose);
    $('#done-stats').innerHTML =
      `<div class="k"><b>${k}</b>熟悉</div>` +
      `<div class="v"><b>${v}</b>认识</div>` +
      `<div class="u"><b>${u}</b>困难</div>` +
      (sk ? `<div><b>${sk}</b>跳过</div>` : '');
    const painless = s.mode === 'painless';
    $('#btn-again-painless').hidden = !painless;
    $('#btn-again-weak').hidden = !weak;
    $('#btn-again-weak').classList.toggle('primary', !painless);
    $('#btn-again-fresh').classList.toggle('primary', !painless && !weak);
    window.scrollTo(0, 0);
    $('#done-title').focus({ preventScroll: true });
    // 本轮结束后保留一个标记，让「继续」不再提示
    S.session = Object.assign({}, s, { done: true });
    save(true);
    if (typeof syncSchedulePush === 'function') syncSchedulePush(true);
  }

  /* ---------------- 卡片左上角菜单：永久熟识（粒子消散）& 手动记忆曲线校准 ---------------- */
  function closeCardMenu() {
    const m = $('#card-menu');
    const b = $('#card-menu-btn');
    if (m) m.hidden = true;
    if (b) b.setAttribute('aria-expanded', 'false');
  }
  if ($('#card-menu-btn')) {
    $('#card-menu-btn').addEventListener('click', e => {
      e.stopPropagation();
      const m = $('#card-menu');
      const open = m.hidden;
      m.hidden = !open;
      $('#card-menu-btn').setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }
  document.addEventListener('click', e => {
    if (!e.target.closest('#card-menu-wrap')) closeCardMenu();
  });

  // 1. 已经熟识，不再复习（确认弹窗 + 粒子消散动画）
  let masterPendingIdx = -1;
  function openMasterModal() {
    const s = S.session;
    if (!s || s.pos >= s.ids.length) return;
    masterPendingIdx = s.ids[s.pos];
    closeCardMenu();
    if ($('#master-word')) $('#master-word').textContent = W[masterPendingIdx].w;
    const modal = $('#master-modal');
    if (modal) { modal.classList.add('show'); modal.setAttribute('aria-hidden', 'false'); }
  }
  function closeMasterModal() {
    masterPendingIdx = -1;
    const modal = $('#master-modal');
    if (modal) { modal.classList.remove('show'); modal.setAttribute('aria-hidden', 'true'); }
  }
  function spawnDissolveParticles(cardEl) {
    const rect = cardEl.getBoundingClientRect();
    if (!rect || rect.width < 20 || rect.height < 20) return false;
    const colors = ['#34d07d', '#5a95ff', '#82b4ff', '#a78bfa', '#f5b43b'];
    const nodes = [];
    for (let k = 0; k < 30; k++) {
      const p = document.createElement('span');
      p.className = 'card-particle';
      const sz = 4 + Math.random() * 6;
      const px = rect.left + Math.random() * rect.width;
      const py = rect.top + Math.random() * rect.height;
      const dx = (Math.random() - 0.5) * 140;
      const dy = -30 - Math.random() * 110;
      p.style.width = sz + 'px';
      p.style.height = sz + 'px';
      p.style.left = px + 'px';
      p.style.top = py + 'px';
      p.style.background = colors[k % colors.length];
      p.style.color = colors[k % colors.length];
      p.style.setProperty('--dx', dx.toFixed(1) + 'px');
      p.style.setProperty('--dy', dy.toFixed(1) + 'px');
      document.body.appendChild(p);
      nodes.push(p);
    }
    setTimeout(() => nodes.forEach(n => n.remove()), 580);
    return true;
  }
  function confirmPermMaster() {
    const s = S.session;
    const i = masterPendingIdx;
    closeMasterModal();
    if (!s || i < 0 || s.pos >= s.ids.length || s.ids[s.pos] !== i) return;
    const now = Date.now();
    const prev = markOf(i);
    const prevF = S.fsrs[i];
    S.fsrs[i] = {
      s: 3650, d: 1.0, due: now + 3650 * DAY_MS, last: now,
      reps: Math.max((prevF && prevF.reps) || 0, 15), lapses: 0, st: 2, mute: 1
    };
    setMark(i, 1);
    s.visited = s.visited || {};
    const rec = { i, mark: 1, prev, muted: true };
    if (!s.visited[s.pos]) {
      s.visited[s.pos] = rec;
      s.results.push(rec);
    }
    // 如果该词在后续被轻度复现排队过，一并移出本轮剩余队列
    for (let j = s.ids.length - 1; j > s.pos; j--) {
      if (s.ids[j] === i) s.ids.splice(j, 1);
    }
    updateCounts();
    save(true);
    toast('已将「' + W[i].w + '」标为熟识，后续不再复习');

    const card = $('#card');
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const hasVisual = !reduced && spawnDissolveParticles(card);
    const advance = () => {
      card.classList.remove('dissolving');
      s.pos++;
      save(true);
      if (s.pos >= s.ids.length) finishSession(); else renderCard();
    };
    if (hasVisual) {
      card.classList.add('dissolving');
      setTimeout(advance, 440);
    } else {
      advance();
    }
  }
  if ($('#btn-card-master')) $('#btn-card-master').addEventListener('click', openMasterModal);
  if ($('#master-mask')) $('#master-mask').addEventListener('click', closeMasterModal);
  if ($('#master-close')) $('#master-close').addEventListener('click', closeMasterModal);
  if ($('#master-cancel')) $('#master-cancel').addEventListener('click', closeMasterModal);
  if ($('#master-confirm')) $('#master-confirm').addEventListener('click', confirmPermMaster);

  // 2. 手动调整熟悉程度（记忆曲线与艾宾浩斯曲线实时对比）
  let curveIdx = -1;
  let curveLogs = [];
  const CURVE_DAYS = 21;
  const CURVE_MIN_S = 0.4;
  const CURVE_MAX_S = 60;

  function sliderToStability(val) {
    const v = fsrsClamp(+val, 0, 100);
    return fsrsRound2(CURVE_MAX_S * Math.pow(CURVE_MIN_S / CURVE_MAX_S, v / 100));
  }
  function stabilityToSlider(s) {
    const sc = fsrsClamp(s || 2.5, CURVE_MIN_S, CURVE_MAX_S);
    return Math.round(fsrsClamp(100 * Math.log(sc / CURVE_MAX_S) / Math.log(CURVE_MIN_S / CURVE_MAX_S), 0, 100));
  }
  function formatCurveTime(ts) {
    const d = new Date(ts);
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function renderCurveChart(s) {
    const x0 = 38, x1 = 330, y0 = 14, y1 = 148;
    const w = x1 - x0, h = y1 - y0;
    const grid = $('#curve-grid');
    if (grid && !grid.childNodes.length) {
      const lines = [];
      for (let pct = 0; pct <= 100; pct += 20) {
        const y = (y1 - (pct / 100) * h).toFixed(1);
        lines.push(`<text x="32" y="${(+y + 3.5).toFixed(1)}" text-anchor="end">${pct}%</text>`);
        lines.push(`<line x1="${x0}" y1="${y}" x2="${x1}" y2="${y}"/>`);
      }
      grid.innerHTML = lines.join('');
    }
    const steps = 42;
    let ebbD = '', mainD = '';
    for (let k = 0; k <= steps; k++) {
      const t = (k / steps) * CURVE_DAYS;
      const x = (x0 + (k / steps) * w).toFixed(1);
      // 艾宾浩斯经典快速遗忘基线
      const rEbb = 0.02 + 0.98 * Math.exp(-t / 1.1);
      const yEbb = (y1 - rEbb * h).toFixed(1);
      ebbD += (k === 0 ? 'M' : 'L') + x + ' ' + yEbb;

      // 无痛记忆曲线 R(t, S)
      const rMain = Math.pow(1 + FSRS_FACTOR * t / Math.max(0.2, s), FSRS_DECAY);
      const yMain = (y1 - rMain * h).toFixed(1);
      mainD += (k === 0 ? 'M' : 'L') + x + ' ' + yMain;
    }
    if ($('#curve-ebb-path')) $('#curve-ebb-path').setAttribute('d', ebbD);
    if ($('#curve-main-path')) $('#curve-main-path').setAttribute('d', mainD);
    if ($('#curve-area-path')) $('#curve-area-path').setAttribute('d', mainD + `L${x1} ${y1}L${x0} ${y1}Z`);
  }
  function paintCurveUI(val) {
    const s = sliderToStability(val);
    renderCurveChart(s);
    const fc = S.fsrs[curveIdx];
    const reps = (fc && fc.reps) || 0;
    const dueDays = s < 0.9 ? 0 : Math.max(1, Math.round(s / FSRS_FACTOR * (Math.pow(FSRS_RETENTION, 1 / FSRS_DECAY) - 1)));
    const newMark = s < 0.9 ? 3 : (s >= 4.0 ? 1 : 2);
    if ($('#curve-reps-pill')) $('#curve-reps-pill').textContent = `已学 ${reps} 次`;
    if ($('#curve-due-pill')) $('#curve-due-pill').textContent = dueDays === 0 ? '10 分钟后复习' : `${dueDays} 天后复习`;
    if ($('#curve-state-pill')) $('#curve-state-pill').textContent = MARK[newMark];
    return { s, dueDays, newMark };
  }
  function renderCurveLog() {
    const el = $('#curve-log');
    if (!el) return;
    el.innerHTML = curveLogs.slice(0, 3).map(row =>
      `<div class="curve-log-row"><span class="curve-log-time">${esc(row.time)}</span><span>${esc(row.text)}</span></div>`
    ).join('') || '<div class="hint">拖动上方滑块即可实时校准该词的熟悉程度</div>';
  }
  function openCurveModal() {
    const s = S.session;
    if (!s || s.pos >= s.ids.length) return;
    curveIdx = s.ids[s.pos];
    closeCardMenu();
    const x = W[curveIdx];
    const fc = S.fsrs[curveIdx];
    const curS = (fc && fc.s) ? Math.min(CURVE_MAX_S, fc.s) : (markOf(curveIdx) === 1 ? 10 : markOf(curveIdx) === 3 ? 0.5 : 2.5);
    const sliderVal = stabilityToSlider(curS);
    if ($('#curve-word-sub')) $('#curve-word-sub').textContent = x.w + (x.p ? '  ' + x.p : '');
    if ($('#curve-slider')) $('#curve-slider').value = String(sliderVal);

    curveLogs = [];
    if (fc && fc.last) {
      curveLogs.push({ time: formatCurveTime(fc.last), text: `上次学习 · 当前状态「${MARK[markOf(curveIdx)] || '未学'}」` });
    }
    const dwellSec = Math.max(0.1, ((Date.now() - (cardTrack.shownAt || Date.now())) / 1000)).toFixed(1);
    curveLogs.unshift({ time: formatCurveTime(Date.now()), text: `本次停留 ${dwellSec} 秒` });

    paintCurveUI(sliderVal);
    renderCurveLog();
    const modal = $('#curve-modal');
    if (modal) { modal.classList.add('show'); modal.setAttribute('aria-hidden', 'false'); }
  }
  function closeCurveModal() {
    curveIdx = -1;
    const modal = $('#curve-modal');
    if (modal) { modal.classList.remove('show'); modal.setAttribute('aria-hidden', 'true'); }
  }
  function applyCurveCalibration(val) {
    if (curveIdx < 0) return;
    const { s, dueDays, newMark } = paintCurveUI(val);
    const now = Date.now();
    const prev = S.fsrs[curveIdx];
    const d = fsrsRound2(1.5 + (+val / 100) * 7.0);
    const reps = Math.max((prev && prev.reps) || 0, newMark === 1 ? 2 : 1);
    const due = dueDays === 0 ? (now + 10 * 60000) : (now + dueDays * DAY_MS);
    S.fsrs[curveIdx] = {
      s, d, due, last: now, reps,
      lapses: (prev && prev.lapses) || (newMark === 3 ? 1 : 0),
      st: newMark === 3 ? 3 : 2,
      mute: 0
    };
    setMark(curveIdx, newMark);
    // 同步当前卡片顶部状态徽标
    const ses = S.session;
    if (ses && ses.ids[ses.pos] === curveIdx) {
      ses.visited = ses.visited || {};
      const rec = { i: curveIdx, mark: newMark, prev: markOf(curveIdx), calibrated: true };
      if (!ses.visited[ses.pos]) {
        ses.visited[ses.pos] = rec;
        ses.results.push(rec);
      } else {
        ses.visited[ses.pos].mark = newMark;
      }
      const x = W[curveIdx];
      const badges = [];
      if (x.k === 'd') badges.push('<span class="badge deriv">派生·词形</span>');
      if (x.y) badges.push('<span class="badge rare">含熟词生义</span>');
      badges.push(`<span class="badge st-${MARK_CLS[newMark]}">${MARK[newMark]}</span>`);
      if ($('#card-badges')) $('#card-badges').innerHTML = badges.join('');
    }
    updateCounts();
    save(true);
    if (!curveLogs.length || curveLogs[0].text !== '手动校准熟悉度') {
      curveLogs.unshift({ time: formatCurveTime(now), text: '手动校准熟悉度' });
    } else {
      curveLogs[0].time = formatCurveTime(now);
    }
    if ($('#curve-reps-pill')) $('#curve-reps-pill').textContent = `已学 ${reps} 次`;
    renderCurveLog();
  }
  if ($('#btn-card-curve')) $('#btn-card-curve').addEventListener('click', openCurveModal);
  if ($('#curve-mask')) $('#curve-mask').addEventListener('click', closeCurveModal);
  if ($('#curve-close')) $('#curve-close').addEventListener('click', closeCurveModal);
  if ($('#curve-slider')) {
    $('#curve-slider').addEventListener('input', e => paintCurveUI(e.target.value));
    $('#curve-slider').addEventListener('change', e => applyCurveCalibration(e.target.value));
  }

  // 左右滑动切换单词（支持触摸与鼠标拖拽）
  let swipeState = null;
  let justSwiped = false;
  function onSwipeStart(x, y, target) {
    if (target && target.closest('button, a, input, #card-menu-wrap')) return;
    swipeState = { x0: x, y0: y, dx: 0, locked: false, horizontal: false };
  }
  function onSwipeMove(x, y) {
    if (!swipeState) return;
    const dx = x - swipeState.x0;
    const dy = y - swipeState.y0;
    if (!swipeState.locked) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      swipeState.locked = true;
      swipeState.horizontal = Math.abs(dx) > Math.abs(dy) * 1.15;
    }
    if (!swipeState.horizontal) return;
    swipeState.dx = dx;
    const card = $('#card');
    card.classList.add('swiping');
    card.style.transform = `translateX(${dx * 0.48}px)`;
    card.style.opacity = String(Math.max(0.55, 1 - Math.abs(dx) / 420));
  }
  function onSwipeEnd() {
    if (!swipeState) return;
    const st = swipeState;
    swipeState = null;
    const card = $('#card');
    card.classList.remove('swiping');
    card.style.transform = '';
    card.style.opacity = '';
    if (!st.horizontal || Math.abs(st.dx) < 52) return;
    justSwiped = true;
    setTimeout(() => { justSwiped = false; }, 120);
    if (st.dx < -52) {
      if (isPainless()) painlessNext(); else mark(0);
    } else if (st.dx > 52) {
      if (isPainless()) painlessPrev(); else undo();
    }
  }
  $('#card').addEventListener('touchstart', e => {
    if (e.touches.length === 1) onSwipeStart(e.touches[0].clientX, e.touches[0].clientY, e.target);
  }, { passive: true });
  $('#card').addEventListener('touchmove', e => {
    if (e.touches.length === 1) onSwipeMove(e.touches[0].clientX, e.touches[0].clientY);
  }, { passive: true });
  $('#card').addEventListener('touchend', onSwipeEnd, { passive: true });
  $('#card').addEventListener('touchcancel', onSwipeEnd, { passive: true });
  $('#card').addEventListener('mousedown', e => {
    if (e.button === 0) onSwipeStart(e.clientX, e.clientY, e.target);
  });
  window.addEventListener('mousemove', e => { if (swipeState) onSwipeMove(e.clientX, e.clientY); });
  window.addEventListener('mouseup', () => { if (swipeState) onSwipeEnd(); });

  $('#card').addEventListener('click', e => {
    if (justSwiped) return;
    if (e.target.closest('button, #card-menu-wrap')) return;
    revealCard();
  });
  $('#btn-prev').addEventListener('click', painlessPrev);
  $('#btn-next').addEventListener('click', painlessNext);
  $('#btn-speak-painless').addEventListener('click', () => speak(currentWord()));
  $('#markbar').addEventListener('click', e => {
    const b = e.target.closest('.mark');
    if (b) { revealCard(); mark(+b.dataset.mark); }
  });
  $('#btn-undo').addEventListener('click', undo);
  $('#btn-skip').addEventListener('click', () => { mark(0); });
  $('#btn-speak').addEventListener('click', () => speak(currentWord()));
  $('#btn-quit').addEventListener('click', () => {
    if (!S.session) return;
    if (S.session.pos >= S.session.ids.length) { go('home'); return; }
    S.session = null; save(true); if (typeof syncSchedulePush === 'function') syncSchedulePush(true); go('home'); toast('已结束本轮（进度已保存）');
  });
  $('#btn-back-home').addEventListener('click', () => { go('home'); });
  $('#btn-again-painless').addEventListener('click', () => {
    startPainlessSession((S.session && S.session.pmode) || S.settings.pmode || 'mix');
  });
  $('#btn-again-weak').addEventListener('click', () => {
    const ids = (S.session ? S.session.ids : []).filter(i => markOf(i) === 2 || markOf(i) === 3);
    if (!ids.length) { toast('这部分都熟了，没有认识/困难'); return; }
    startSession(ids, { mode: 'manual', kind: 'all', round: 'weak', limit: 0, order: 'rand', label: '认识+困难 · 再过一遍' });
  });
  $('#btn-again-fresh').addEventListener('click', () => {
    const k = sel.kind || 'base';
    const pool = poolFor(k, 'fresh');
    if (!pool.length) { toast('新词都过完了'); return; }
    startSession(pool, { mode: 'manual', kind: k, round: 'fresh', limit: sel.limit, order: 'rand', label: labelOf(k) + ' · 新词' });
  });

  /* ---------------- 释义渲染 ---------------- */
  function detailHTML(x) {
    const out = [];
    // 大纲释义（大纲词）
    if (x.k === 'b' && x.m) {
      out.push(`<div class="outline"><b>大纲释义</b>　${esc(x.m)}</div>`);
    } else if (x.k === 'd' && x.m) {
      out.push(`<div class="outline"><b>词典释义</b>　${esc(x.m)}</div>`);
    }

    if (S.settings.hideEx) {
      out.push(`<button class="btn ghost small ex-toggle" id="ex-toggle">显示例句</button>`);
    }

    const senses = x.s || [];
    if (senses.length) {
      const kindOf = s => (s.g === 0 ? 'core' : s.g === 1 ? 'rare' : 'other');
      const cores = senses.filter(s => kindOf(s) === 'core');
      const rares = senses.filter(s => kindOf(s) === 'rare');
      const others = senses.filter(s => kindOf(s) === 'other');
      if (cores.length) out.push(cores.map(s => senseHTML(s, 'core')).join(''));
      if (rares.length) {
        out.push(`<div class="sense-sep"><span>熟词生义 · 大纲没列、但真题里可能出现</span></div>`);
        out.push(rares.map(s => senseHTML(s, 'rare')).join(''));
      }
      if (others.length) out.push(others.map(s => senseHTML(s, 'other')).join(''));
    } else {
      out.push(`<div class="hint" style="margin:6px 0 10px">该词未收录逐义项释义，以上为词典简释。</div>`);
    }

    // 通用例句
    if (x.g) out.push(exBlock('例句', [x.g]));

    // 真题例句
    if (x.x && x.x.length) {
      out.push(`<div class="extra-block"><h4>真题例句</h4>` +
        x.x.map(e => `<div class="ex"><div class="en">${esc(e[0])}</div><div class="zh">${esc(e[1])}` +
          (e[2] ? `<span class="src">${esc(e[2])}</span>` : '') + `</div></div>`).join('') + `</div>`);
    }

    // 词形变化
    if (x.f && x.f.length) {
      out.push(`<div class="extra-block"><h4>词形变化</h4><div class="forms">` +
        x.f.map(f => `<span class="form">${esc(f[0])} <b>${esc(f[1])}</b></span>`).join('') + `</div></div>`);
    }

    // 同根词
    if (x.r && x.r.length) {
      out.push(`<div class="extra-block"><h4>同根 / 派生</h4>` +
        x.r.map(r => `<div class="kv"><b>${esc(r[0])}</b>${r[1] ? '<span>' + esc(r[1]) + '</span>' : ''}<span>${esc(r[2] || '')}</span></div>`).join('') +
        `</div>`);
    }

    // 短语
    if (x.ph && x.ph.length) {
      out.push(`<div class="extra-block"><h4>常考短语</h4>` +
        x.ph.map(p => `<div class="kv"><b>${esc(p[0])}</b><span>${esc(p[1])}</span></div>`).join('') + `</div>`);
    }

    // 巧记
    if (x.mn) out.push(`<div class="extra-block"><h4>助记</h4><div class="mn">${esc(x.mn)}</div></div>`);

    // 谚语
    if (x.sy) out.push(`<div class="extra-block"><div class="saying">“${esc(x.sy[0])}”<span>${esc(x.sy[1])}</span></div></div>`);

    return out.join('');
  }

  // 考试标签：CET4/CET6 显示成四级/六级，其余原样
  const EXAM_LABEL = {
    'CET4': '四级', 'CET6': '六级', '考研': '考研', 'IELTS': '雅思',
    'TOEFL': '托福', 'GRE': 'GRE', 'GMAT': 'GMAT', 'SAT': 'SAT',
    '高中': '高中', '初中': '初中', '商务英语': '商务'
  };
  function examTagsHTML(x) {
    const tags = x.et || [];
    if (!tags.length) return '';
    // 常见顺序，让视觉稳定
    const ORDER = ['高中', 'CET4', 'CET6', '考研', 'IELTS', 'TOEFL', 'GRE', 'GMAT', 'SAT', '商务英语', '初中'];
    const sorted = tags.slice().sort((a, b) => {
      const ia = ORDER.indexOf(a), ib = ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    return sorted.map(t =>
      `<span class="exam-tag">${esc(EXAM_LABEL[t] || t)}</span>`
    ).join('');
  }

  function senseHTML(s, kind) {
    const rare = kind === 'rare';
    const neutral = kind === 'other';
    const ex = (s.e || []).filter(e => e[0] && e[1]);
    let h = `<div class="sense${rare ? ' rare' : ''}${neutral ? ' neutral' : ''}">`;
    h += `<div class="sense-head">`;
    if (s.p) h += `<span class="pos">${esc(s.p)}</span>`;
    if (rare) h += `<span class="tag-rare">生义</span>`;
    h += `<span class="sense-cn">${esc(s.c)}</span></div>`;
    if (ex.length) {
      h += ex.map(e => `<div class="ex"><div class="en">${esc(e[0])}</div><div class="zh">${esc(e[1])}</div></div>`).join('');
    }
    h += `</div>`;
    return h;
  }

  function exBlock(title, list) {
    return `<div class="extra-block"><h4>${title}</h4>` +
      list.map(e => `<div class="ex"><div class="en">${esc(e[0])}</div><div class="zh">${esc(e[1])}</div></div>`).join('') +
      `</div>`;
  }

  // 例句折叠时展开
  document.addEventListener('click', e => {
    if (e.target.id === 'ex-toggle') {
      const card = $('#card');
      card.classList.remove('hide-ex');
      e.target.remove();
    }
  });

  /* ---------------- 发音 ---------------- */
  let voices = [];
  function loadVoices() {
    try { voices = window.speechSynthesis ? speechSynthesis.getVoices() : []; } catch (e) { voices = []; }
  }
  if (window.speechSynthesis) {
    loadVoices();
    speechSynthesis.onvoiceschanged = loadVoices;
  }
  const LANG_SPEECH = { en: 'en-US', ja: 'ja-JP' };
  function activeDeckLang() {
    const d = deckOf(curDeck);
    return (d && d.lang) || 'en';
  }
  function speak(x) {
    if (!x) return;
    if (!window.speechSynthesis) { toast('这台设备不支持朗读'); return; }
    const langCode = LANG_SPEECH[activeDeckLang()] || 'en-US';
    const langPrefix = langCode.split('-')[0];
    const text = langPrefix === 'en' ? x.w.replace(/-/g, ' ') : (x.p ? x.w : x.w);
    const u = new SpeechSynthesisUtterance(text);
    u.lang = langCode;
    u.rate = 0.92;
    const v = voices.find(v => new RegExp('^' + langCode.replace('-', '[-_]'), 'i').test(v.lang))
      || voices.find(v => new RegExp('^' + langPrefix, 'i').test(v.lang));
    if (v) u.voice = v;
    try { speechSynthesis.cancel(); speechSynthesis.speak(u); } catch (e) { }
  }

  /* ---------------- 词表 ---------------- */
  const listState = { filter: 'all', q: '', shown: 80 };
  let listRows = [];

  function renderList(reset) {
    if (reset) { listState.shown = 80; }
    const q = listState.q.trim().toLowerCase();
    let arr = [];
    const sourceSet = listState.filter === 'deriv' ? derivSet : (q ? deckSet : baseSet);
    for (const i of sourceSet) {
      const x = W[i];
      const m = markOf(i);
      if (listState.filter === 'known' && m !== 1) continue;
      if (listState.filter === 'vague' && m !== 2) continue;
      if (listState.filter === 'unknown' && m !== 3) continue;
      if (listState.filter === 'fresh' && m !== 0) continue;
      if (listState.filter === 'sense' && !x.y) continue;
      if (q) {
        if (!(x.w.toLowerCase().includes(q) || (x.m || '').toLowerCase().includes(q))) continue;
      }
      arr.push(i);
    }
    arr.sort((a, b) => W[a].w.toLowerCase().localeCompare(W[b].w.toLowerCase()));
    listRows = arr;
    $('#list-info').innerHTML = `<span>共 ${arr.length} 个${arr.length > listState.shown ? '（显示前 ' + listState.shown + '）' : ''}</span>` +
      (arr.length ? `<button class="mini" id="list-train">过这一批 →</button>` : '');
    const slice = arr.slice(0, listState.shown);
    $('#list-body').innerHTML = slice.map(i => liHTML(i)).join('') || '<div class="hint" style="padding:24px 0;text-align:center">没有匹配的词</div>';
    $('#btn-more').hidden = arr.length <= listState.shown;
  }

  function liHTML(i) {
    const x = W[i], m = markOf(i);
    return `<div class="li" data-i="${i}">
      <span class="dot ${m ? MARK_CLS[m] : ''}"></span>
      <div class="li-main">
        <div class="li-w">${esc(x.w)}${x.k === 'd' ? '<em>派生</em>' : ''}${x.y ? '<em style="color:var(--warn)">生义</em>' : ''}</div>
        <div class="li-m">${esc(x.m || '')}</div>
      </div>
      <div class="li-act">
        <button data-m="1" class="${m === 1 ? 'on known' : ''}" title="熟悉">熟</button>
        <button data-m="2" class="${m === 2 ? 'on vague' : ''}" title="认识">认</button>
        <button data-m="3" class="${m === 3 ? 'on unknown' : ''}" title="困难">难</button>
      </div>
    </div>`;
  }

  $('#list-search').addEventListener('input', e => { listState.q = e.target.value; renderList(true); });
  $('#chips-filter').addEventListener('click', e => {
    const b = e.target.closest('.chip'); if (!b) return;
    listState.filter = b.dataset.filter;
    $$('#chips-filter .chip').forEach(x => x.classList.toggle('active', x === b));
    renderList(true);
  });
  $('#btn-more').addEventListener('click', () => { listState.shown += 120; renderList(false); });

  // 词表 → 直接拿筛选结果开练
  $('#list-info').addEventListener('click', e => {
    if (e.target.id !== 'list-train') return;
    const ids = listRows.slice();
    if (!ids.length) { toast('列表是空的'); return; }
    startSession(ids, { kind: 'all', round: 'review', limit: 0, order: 'seq',
      label: '词表筛选 · ' + ids.length + ' 词' });
  });

  $('#list-body').addEventListener('click', e => {
    const btn = e.target.closest('.li-act button');
    const row = e.target.closest('.li');
    if (!row) return;
    const i = +row.dataset.i;
    if (btn) {
      e.stopPropagation();
      const m = +btn.dataset.m;
      const cur = markOf(i);
      setMark(i, cur === m ? 0 : m);
      save();
      renderList(false);
      return;
    }
    openWord(i);
  });

  document.querySelectorAll('.stat').forEach(b => {
    b.addEventListener('click', () => {
      const sc = b.dataset.scope;
      go('list');
      listState.filter = sc;
      $$('#chips-filter .chip').forEach(x => x.classList.toggle('active', x.dataset.filter === sc));
      renderList(true);
    });
  });

  /* ---------------- 单词详情弹层 ---------------- */
  let modalEl = null;
  function openWord(i) {
    const x = W[i];
    if (!modalEl) {
      modalEl = document.createElement('div');
      modalEl.className = 'modal';
      modalEl.innerHTML = `<div class="modal-mask"></div><div class="modal-box">
        <div class="modal-head">
          <div class="modal-word"></div>
          <div class="modal-phon"></div>
          <div class="exam-tags modal-exam"></div>
          <button class="modal-close" aria-label="关闭">✕</button>
        </div>
        <div class="modal-body"></div>
        <div class="modal-foot">
          <button class="mark known" data-m="1"><b>熟悉</b></button>
          <button class="mark vague" data-m="2"><b>认识</b></button>
          <button class="mark unknown" data-m="3"><b>困难</b></button>
        </div>
      </div>`;
      document.body.appendChild(modalEl);
      modalEl.querySelector('.modal-mask').addEventListener('click', closeWord);
      modalEl.querySelector('.modal-close').addEventListener('click', closeWord);
      modalEl.querySelector('.modal-foot').addEventListener('click', ev => {
        const b = ev.target.closest('.mark'); if (!b) return;
        const cur = markOf(+modalEl.dataset.i), m = +b.dataset.m;
        setMark(+modalEl.dataset.i, cur === m ? 0 : m);
        save(); closeWord(); renderList(false); renderHome();
        toast(MARK[m] + '：' + W[+modalEl.dataset.i].w);
      });
      modalEl.querySelector('.modal-body').addEventListener('click', ev => {
        const t = ev.target.closest('.rel-link');
        if (t) { ev.stopPropagation(); const w = t.dataset.w; const idx = findWord(w); if (idx >= 0) openWord(idx); }
      });
    }
    // 收起键盘，避免弹层被输入法遮住
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    modalEl.dataset.i = i;
    modalEl.querySelector('.modal-word').textContent = x.w;
    modalEl.querySelector('.modal-phon').textContent = x.p || '';
    const mx = modalEl.querySelector('.modal-exam');
    if (mx) mx.innerHTML = examTagsHTML(x);
    modalEl.querySelector('.modal-body').innerHTML = detailHTML(x);
    const m = markOf(i);
    modalEl.querySelectorAll('.modal-foot .mark').forEach(b => b.classList.toggle('on', +b.dataset.m === m));
    modalEl.classList.add('show');
  }
  function closeWord() { if (modalEl) modalEl.classList.remove('show'); }

  const wIndex = new Map();
  function initIndex() { rebuildIndex(); }
  function findWord(w) { return wIndex.has(w.toLowerCase()) ? wIndex.get(w.toLowerCase()) : -1; }

  /* ---------------- 导出 ---------------- */
  let expSet = 'weak', expFmt = 'detail';

  function exportList(set) {
    const out = [];
    for (const i of deckSet) {
      const m = markOf(i);
      if (set === 'weak' && m !== 2 && m !== 3) continue;
      if (set === 'unknown' && m !== 3) continue;
      if (set === 'vague' && m !== 2) continue;
      if (set === 'known' && m !== 1) continue;
      if (set === 'marked' && !m) continue;
      out.push(i);
    }
    return out;
  }

  function buildText(set, fmt, opt) {
    const ids = exportList(set).sort((a, b) => W[a].w.toLowerCase().localeCompare(W[b].w.toLowerCase()));
    const name = { weak: '认识+困难', unknown: '困难', vague: '认识', known: '熟悉', marked: '已标记' }[set];
    const d = new Date();
    const date = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    if (!ids.length) return '';
    const withRare = opt.rare !== false;
    const withForm = opt.form !== false;

    if (fmt === 'word') return ids.map(i => W[i].w).join('\n');

    const isRare = s => s.g === 1;
    const sensesOf = x => (x.s || []).filter(s => withRare || !isRare(s));

    if (fmt === 'csv') {
      const q = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
      const rows = ['单词,音标,标记,类型,释义,熟词生义,词形变化,例句'];
      for (const i of ids) {
        const x = W[i];
        const cores = (x.s || []).filter(s => s.g !== 1).map(s => (s.p || '') + ' ' + s.c).join('；');
        const rare = withRare ? (x.s || []).filter(s => s.g === 1).map(s => (s.p || '') + ' ' + s.c).join('；') : '';
        const forms = withForm ? (x.f || []).map(f => f[0] + ':' + f[1]).join('；') : '';
        let exs = [];
        for (const s of (x.s || [])) {
          if (!withRare && s.g === 1) continue;
          for (const e of (s.e || [])) { if (e[0] && e[1]) exs.push(e[0] + ' || ' + e[1]); }
        }
        rows.push([x.w, x.p || '', MARK[markOf(i)], x.k === 'b' ? '大纲' : '派生',
          cores || x.m || '', rare, forms, exs.slice(0, 3).join(' / ')].map(q).join(','));
      }
      return '\ufeff' + rows.join('\n');
    }

    const lines = [];
    lines.push(`# 考研词汇 · ${name}（${ids.length} 词）  ${date}`);
    lines.push('');
    let n = 0;
    for (const i of ids) {
      const x = W[i];
      n++;
      const head = `${n}. ${x.w}${x.p ? '  ' + x.p : ''}${x.k === 'd' ? '  [派生]' : ''}`;
      if (fmt === 'brief') {
        lines.push(head);
        lines.push(`   ${x.m || (x.s && x.s[0] && x.s[0].c) || ''}`);
        lines.push('');
        continue;
      }
      lines.push(head);
      if (x.m) lines.push(`   ${x.k === 'b' ? '大纲' : '词典'}：${x.m}`);
      for (const s of sensesOf(x)) {
        const tag = s.g === 1 ? '［生义］' : '';
        lines.push(`   ${tag}${s.p ? s.p + ' ' : ''}${s.c}`);
        for (const e of (s.e || []).slice(0, 1)) {
          if (!e[0] || !e[1]) continue;
          lines.push(`      e.g. ${e[0]}`);
          lines.push(`            ${e[1]}`);
        }
      }
      if (!sensesOf(x).length && x.g) {
        lines.push(`      e.g. ${x.g[0]}`);
        lines.push(`            ${x.g[1]}`);
      }
      if (withForm && x.f && x.f.length) {
        lines.push(`   词形：${x.f.map(f => f[0] + ' ' + f[1]).join(' / ')}`);
      }
      lines.push('');
    }
    return lines.join('\n').trim() + '\n';
  }

  let expOptInit = false;
  function renderExport() {
    if (!expOptInit) {
      expOptInit = true;
      $('#exp-rare').checked = true;
      $('#exp-form').checked = true;
    }
    const ids = exportList(expSet);
    const txt = buildText(expSet, expFmt, { rare: $('#exp-rare').checked, form: $('#exp-form').checked });
    $('#export-info').textContent = ids.length ? `共 ${ids.length} 个词` : '这个分类下还没有词';
    const lines = txt.split('\n');
    $('#export-preview').textContent = txt ? (lines.slice(0, 60).join('\n') + (lines.length > 60 ? '\n…' : '')) : '（还没有可导出的词）';
  }

  $('#chips-export').addEventListener('click', e => {
    const b = e.target.closest('.chip'); if (!b) return;
    expSet = b.dataset.set;
    $$('#chips-export .chip').forEach(x => x.classList.toggle('active', x === b));
    renderExport();
  });
  $('#chips-format').addEventListener('click', e => {
    const b = e.target.closest('.chip'); if (!b) return;
    expFmt = b.dataset.fmt;
    $$('#chips-format .chip').forEach(x => x.classList.toggle('active', x === b));
    renderExport();
  });
  $$('[data-export]').forEach(b => b.addEventListener('click', () => {
    expSet = b.dataset.export;
    go('export');
    $$('#chips-export .chip').forEach(x => x.classList.toggle('active', x.dataset.set === expSet));
    renderExport();
  }));

  $('#exp-rare').addEventListener('change', renderExport);
  $('#exp-form').addEventListener('change', renderExport);
  $('#btn-download').addEventListener('click', () => {
    const txt = buildText(expSet, expFmt, { rare: $('#exp-rare').checked, form: $('#exp-form').checked });
    if (!txt) { toast('没有可导出的词'); return; }
    const name = { weak: '认识困难', unknown: '困难', vague: '认识', known: '熟悉', marked: '已标记' }[expSet];
    const d = new Date();
    const stamp = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
    const ext = expFmt === 'csv' ? 'csv' : 'txt';
    const blob = new Blob([txt], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `考研词汇_${name}_${stamp}.${ext}`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast('已导出 ' + exportList(expSet).length + ' 个词');
  });

  $('#btn-copy').addEventListener('click', async () => {
    const txt = buildText(expSet, expFmt, { rare: $('#exp-rare').checked, form: $('#exp-form').checked });
    if (!txt) { toast('没有可导出的词'); return; }
    try {
      await navigator.clipboard.writeText(txt);
      toast('已复制');
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = txt; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); toast('已复制'); } catch (e2) { toast('复制失败，请用导出文件'); }
      ta.remove();
    }
  });

  /* ---------------- 设置 ---------------- */
  function renderSettings() {
    applySettingsUI();
    const c = counts();
    $('#data-info').innerHTML =
      `当前词库必备大纲 ${c.total} 词 · 拓展派生 ${c.derivTotal} 词<br>` +
      `已学大纲 <b>${c.marked}</b> 词 · 额外过完派生 <b>${c.derivMarked}</b> 词 · 最近保存：${S.updated ? new Date(S.updated).toLocaleTimeString() : '—'}`;
    syncLoadInputs();
    syncPaint();
    showCapacity(syncEndpoint(loadSyncCfg()));
    davPaint();
  }
  $('#set-phon').addEventListener('change', e => { S.settings.phon = e.target.checked; save(true); if (curView === 'study') renderCard(); });
  $('#set-auto-speak').addEventListener('change', e => { S.settings.autoSpeak = e.target.checked; save(true); });
  $('#set-hide-ex').addEventListener('change', e => { S.settings.hideEx = e.target.checked; save(true); });
  $('#set-hide-known').addEventListener('change', e => { S.settings.skipKnown = e.target.checked; save(true); syncSettingsChanged(); renderHome(); });
  $('#set-font').addEventListener('input', e => { S.settings.font = +e.target.value; syncTheme(); save(); });
  $('#set-theme').addEventListener('change', e => { S.settings.theme = e.target.value; syncTheme(); save(true); });
  $('#chips-bg').addEventListener('click', e => {
    const b = e.target.closest('.chip');
    if (!b) return;
    S.settings.bg = b.dataset.bg;
    applySettingsUI();
    syncTheme(true);
    save(true);
  });
  $('#set-desk-tod').addEventListener('change', e => {
    S.settings.deskTod = e.target.value;
    syncTheme();
    save(true);
  });
  $('#btn-bg-refresh').addEventListener('click', () => {
    if (S.settings.bg === 'bing') bingIdx = (bingIdx + 1) % 8;
    else bgSeed = Date.now() + Math.floor(Math.random() * 10000);
    syncTheme(true);
    toast('正在切换壁纸…');
  });

  $('#btn-backup').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(S)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const d = new Date();
    a.download = `考研词汇进度_${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast('已备份');
  });
  $('#btn-restore').addEventListener('click', () => $('#file-restore').click());
  $('#file-restore').addEventListener('change', e => {
    const f = e.target.files[0];
    if (!f) return;
    const r = new FileReader();
    r.onload = () => {
      try {
        const o = JSON.parse(r.result);
        if (!o || typeof o !== 'object' || !o.marks) throw new Error('bad');
        S = {
          v: SCHEMA,
          marks: o.marks,
          fsrs: o.fsrs && typeof o.fsrs === 'object' ? o.fsrs : {},
          session: o.session || null,
          settings: Object.assign({}, DEF.settings, o.settings || {}),
          updated: Date.now()
        };
        curDeck = deckOf(S.settings.deck) ? S.settings.deck : curDeck;
        buildDeckSet(); syncDeckUI();
        save(true); syncTheme(); applySettingsUI(); go('home');
        syncMarkFullDirty();
        toast('进度已恢复');
      } catch (err) { toast('文件格式不对'); }
    };
    r.readAsText(f);
    e.target.value = '';
  });
  $('#btn-reset').addEventListener('click', () => {
    if (!confirm('确定清空所有学习进度？此操作不可恢复（建议先导出备份）。')) return;
    S = JSON.parse(JSON.stringify(DEF));
    save(true); syncTheme(); applySettingsUI(); go('home');
    syncMarkFullDirty();
    toast('已清空');
  });

  function applySettingsUI() {
    $('#set-phon').checked = S.settings.phon;
    $('#set-auto-speak').checked = S.settings.autoSpeak;
    $('#set-hide-ex').checked = S.settings.hideEx;
    $('#set-hide-known').checked = S.settings.skipKnown;
    $('#set-font').value = S.settings.font;
    $('#set-theme').value = S.settings.theme || 'auto';
    if ($('#set-desk-tod')) $('#set-desk-tod').value = S.settings.deskTod || 'auto';
    const bg = S.settings.bg || 'desk';
    $('#bg-effects').hidden = bg === 'none';
    bgBlur.value = S.settings.bgBlur ?? 0;
    bgShade.value = S.settings.bgShade ?? 30;
    previewBgEffects();
    $$('#chips-bg .chip').forEach(c => c.classList.toggle('active', c.dataset.bg === bg));
  }

  /* ---------------- 词库切换 ---------------- */
  // 说明：标记按「单词+词库」分别记录，但熟悉的词在切换后仍保留在词表里。
  // 未过的新词只来自当前选择的词库。

  // 加载某个词库的数据分片（同一词库只加载一次）
  const deckCache = new Map([[curDeck, ALL_WORDS]]);
  function loadDeckScript(id) {
    return new Promise((resolve, reject) => {
      if (deckCache.has(id)) { resolve(deckCache.get(id)); return; }
      const sc = document.createElement('script');
      sc.src = 'decks/' + id + '.js';
      sc.onload = () => {
        const data = window.KV_DECK_WORDS || [];
        deckCache.set(id, data);
        resolve(data);
      };
      sc.onerror = () => reject(new Error('无法加载词库数据'));
      document.head.appendChild(sc);
    });
  }

  async function applyDeck(id, opts) {
    opts = opts || {};
    const d = deckOf(id);
    if (!d || !d.ready) return;
    if (id !== curDeck) {
      if (!opts.silent) toast('正在加载 ' + d.name + '…');
      try {
        W = await loadDeckScript(id);
        N = W.length;
      } catch (e) {
        if (!opts.silent) toast('词库加载失败：' + e.message);
        return;
      }
    }
    curDeck = id;
    S.settings.deck = id;
    rebuildIndex();
    buildDeckSet();
    if (!opts.fromSync) S.session = null;          // 换词库后旧会话作废
    save(true);
    if (!opts.fromSync) syncSettingsChanged();
    syncDeckUI();
    renderHome();
    if (curView === 'list') renderList(true);
  }

  function rebuildIndex() {
    wIndex.clear();
    W.forEach(x => wIndex.set(x.w.toLowerCase(), x.i));
  }

  function syncDeckUI() {
    const d = deckOf(curDeck) || {name: '考研英语'};
    const el = document.getElementById('deck-name');
    if (el) el.textContent = d.name;
    const line = document.getElementById('deck-line');
    if (line) {
      line.innerHTML = `当前词库 <b>${esc(d.name)}</b>　必备大纲 ${baseSet.size} 词 · 拓展派生 ${derivSet.size} 词`;
    }
  }

  function openDeckPicker() {
    let el = document.getElementById('deck-sheet');
    if (!el) {
      el = document.createElement('div');
      el.id = 'deck-sheet';
      el.className = 'modal center';
      el.innerHTML = `<div class="modal-mask"></div><div class="modal-box">
        <div class="modal-head">
          <div class="modal-word" style="font-size:19px">选择词库</div>
          <div class="modal-phon" style="font-family:inherit">切换后，未过的词只来自新词库；已标记的词继续保留</div>
          <button class="modal-close" aria-label="关闭">✕</button>
        </div>
        <div class="modal-body"><div class="deck-list"></div></div>
      </div>`;
      document.body.appendChild(el);
      el.querySelector('.modal-mask').addEventListener('click', () => el.classList.remove('show'));
      el.querySelector('.modal-close').addEventListener('click', () => el.classList.remove('show'));
      el.querySelector('.deck-list').addEventListener('click', ev => {
        const item = ev.target.closest('.deck-item');
        if (!item || item.classList.contains('off')) return;
        const id = item.dataset.id;
        el.classList.remove('show');
        if (id !== curDeck) {
          applyDeck(id).then(() => {
            renderHome();
            if (curView === 'list') renderList(true);
            toast('已切换到 ' + (deckOf(id) || {}).name);
          });
        }
      });
    }
    const list = el.querySelector('.deck-list');
    list.innerHTML = ALL_DECKS.map((d, i) => {
      const on = d.id === curDeck;
      const ini = d.name.slice(0, 1);
      const count = d.ready ? `${d.count} 词` : '即将支持';
      return `<div class="deck-item ${on ? 'on' : ''} ${d.ready ? '' : 'off'}" data-id="${d.id}">
        <div class="deck-ic">${esc(ini)}</div>
        <div class="deck-tx">
          <div class="deck-nm">${esc(d.name)}${d.ready ? '' : '<span class="tag-soon">待扩充</span>'}</div>
          <div class="deck-sb">${esc(d.sub || '')}</div>
        </div>
        <div class="deck-ct">${count}</div>
      </div>`;
    }).join('');
    el.classList.add('show');
  }

  document.getElementById('deck-pill').addEventListener('click', openDeckPicker);

  /* ---------------- 主力多端云同步（Cloudflare D1） ---------------- */
  const SYNC_CFG_KEY = 'kv.sync.cfg.v1';
  const SYNC_META_KEY = 'kv.sync.meta.v1';
  const SYNC_PUSH_DEBOUNCE = 20000;   // 静默 20s 后合并推送，极度省流
  const SYNC_PULL_COOLDOWN = 60000;   // 前台切换拉取冷却 60s

  let syncPushTimer = null;
  let syncBusy = false;
  let syncBackoffUntil = 0;
  let syncLastPullAt = 0;

  function loadSyncCfg() {
    try { return JSON.parse(localStorage.getItem(SYNC_CFG_KEY) || '{}'); } catch (e) { return {}; }
  }
  function saveSyncCfg(cfg) {
    try {
      localStorage.setItem(SYNC_CFG_KEY, JSON.stringify(cfg));
      return true;
    } catch {
      toast('浏览器无法保存同步设置，请检查本机存储权限');
      return false;
    }
  }
  function loadSyncMeta() {
    try {
      const m = JSON.parse(localStorage.getItem(SYNC_META_KEY) || '{}');
      return {
        ver: m.ver || 0,
        fingerprint: m.fingerprint,
        lastSyncAt: m.lastSyncAt || 0,
        dirty: !!m.dirty,
        fullReplace: !!m.fullReplace,
        pendingMarks: m.pendingMarks && typeof m.pendingMarks === 'object' ? m.pendingMarks : {}
      };
    } catch (e) {
      return { ver: 0, lastSyncAt: 0, dirty: false, fullReplace: false, pendingMarks: {} };
    }
  }
  let syncMeta = loadSyncMeta();
  function saveSyncMeta() {
    try { localStorage.setItem(SYNC_META_KEY, JSON.stringify(syncMeta)); } catch (e) { }
  }

  // 纯 JS SHA-256（兜底非安全上下文 / file:// / jsdom）
  function sha256Fallback(ascii) {
    const rightRotate = (v, a) => (v >>> a) | (v << (32 - a));
    const maxWord = Math.pow(2, 32);
    const words = [];
    const bytes = unescape(encodeURIComponent(ascii));
    const bitLen = bytes.length * 8;
    const hash = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const k = [
      0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
      0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
      0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
      0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
      0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
      0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
      0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
      0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
    ];
    for (let i = 0; i < bytes.length; i++) words[i >> 2] |= bytes.charCodeAt(i) << ((3 - (i % 4)) * 8);
    words[bytes.length >> 2] |= 0x80 << ((3 - (bytes.length % 4)) * 8);
    words[(((bytes.length + 8) >> 6) + 1) * 16 - 1] = bitLen;
    words[(((bytes.length + 8) >> 6) + 1) * 16 - 2] = Math.floor(bitLen / maxWord);
    const w = new Array(64);
    for (let j = 0; j < words.length; j += 16) {
      let [a, b, c, d, e, f, g, h] = hash;
      for (let i = 0; i < 64; i++) {
        if (i < 16) w[i] = words[j + i] | 0;
        else {
          const s0 = rightRotate(w[i - 15], 7) ^ rightRotate(w[i - 15], 18) ^ (w[i - 15] >>> 3);
          const s1 = rightRotate(w[i - 2], 17) ^ rightRotate(w[i - 2], 19) ^ (w[i - 2] >>> 10);
          w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
        }
        const t1 = (h + (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) + ((e & f) ^ (~e & g)) + k[i] + w[i]) | 0;
        const t2 = ((rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      hash[0] = (hash[0] + a) | 0; hash[1] = (hash[1] + b) | 0;
      hash[2] = (hash[2] + c) | 0; hash[3] = (hash[3] + d) | 0;
      hash[4] = (hash[4] + e) | 0; hash[5] = (hash[5] + f) | 0;
      hash[6] = (hash[6] + g) | 0; hash[7] = (hash[7] + h) | 0;
    }
    return hash.map(x => ('00000000' + (x >>> 0).toString(16)).slice(-8)).join('');
  }

  // 按语言命名空间派生同步 UID：英语保持 vocabpass:v1:<key> 向下兼容，
  // 未来拓展日语等新语言时自动使用 vocabpass:v1:<lang>:<key>，共用同一同步码且云端分片隔离
  async function syncKeyToUid(key, lang) {
    const ns = (!lang || lang === 'en') ? 'vocabpass:v1:' : ('vocabpass:v1:' + lang + ':');
    const norm = ns + String(key || '').trim();
    try {
      if (window.crypto && crypto.subtle && typeof TextEncoder !== 'undefined') {
        const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(norm));
        return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
      }
    } catch (e) { }
    return sha256Fallback(norm);
  }

  function genSyncKey() {
    const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
    const seg = () => {
      let s = '';
      for (let i = 0; i < 4; i++) s += alphabet[crypto.getRandomValues(new Uint8Array(1))[0] % alphabet.length];
      return s;
    };
    return 'VP-' + Array.from({ length: 6 }, seg).join('-');
  }

  // 紧凑编解码：少于 600 词用稀疏 JSON，多于 600 词自动切 2-bit 打包 + Base64（全量 18k 词仅 ~6 KB）
  function encodeMarksCompact(marks) {
    const keys = Object.keys(marks);
    let maxIdx = -1;
    let count = 0;
    for (const k of keys) {
      const m = marks[k] | 0;
      if (m < 1 || m > 3) continue;
      const idx = +k;
      if (idx > maxIdx) maxIdx = idx;
      count++;
    }
    if (count < 600 || maxIdx < 0) {
      const sp = {};
      for (const k of keys) { const m = marks[k] | 0; if (m >= 1 && m <= 3) sp[k] = m; }
      return { mf: 'sp', m: sp };
    }
    const byteLen = Math.ceil((maxIdx + 1) / 4);
    const arr = new Uint8Array(byteLen);
    for (const k of keys) {
      const m = marks[k] | 0;
      if (m < 1 || m > 3) continue;
      const idx = +k;
      arr[idx >> 2] |= (m & 3) << ((idx & 3) * 2);
    }
    let bin = '';
    for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
    return { mf: 'b2', n: maxIdx + 1, m: btoa(bin) };
  }

  function decodeMarksCompact(obj) {
    if (!obj) return {};
    if (obj.mf === 'b2' && typeof obj.m === 'string') {
      const bin = atob(obj.m);
      const out = {};
      const limit = obj.n ?? bin.length * 4;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 65536 || Math.ceil(limit / 4) !== bin.length) {
        throw new Error('无法识别云端进度');
      }
      for (let idx = 0; idx < limit; idx++) {
        const b = bin.charCodeAt(idx >> 2) || 0;
        const m = (b >> ((idx & 3) * 2)) & 3;
        if (m) out[idx] = m;
      }
      return out;
    }
    if (obj.mf === 'sp' && obj.m && typeof obj.m === 'object') return obj.m;
    if (obj.marks && typeof obj.marks === 'object') return obj.marks;
    return {};
  }

  // FSRS 定长二进制紧凑编码（每词固定 10 字节 + Base64，5490 词仅 ~71 KB，远低于 128 KB 上限）
  // 布局：[0..1] uint16 wordIdx | [2..3] uint16 s*10 | [4] uint8 d*10 |
  //       [5..6] uint16 last(2h units since 2025-01-01) | [7..8] uint16 dueDelta(hours, 0=10m) |
  //       [9] uint8 (reps<<4 | lapses<<2 | st)
  const FSRS_EPOCH_MS = Date.UTC(2025, 0, 1);
  const FSRS_REC_BYTES = 10;

  function encodeFsrsBinary(fsrs) {
    if (!fsrs || typeof fsrs !== 'object') return '';
    const entries = [];
    for (const k in fsrs) {
      const idx = +k;
      const c = fsrs[k];
      if (!c || !c.reps || idx < 0 || idx > 65535) continue;
      entries.push([idx, c]);
    }
    if (!entries.length) return '';
    const buf = new Uint8Array(entries.length * FSRS_REC_BYTES);
    const dv = new DataView(buf.buffer);
    for (let j = 0; j < entries.length; j++) {
      const [idx, c] = entries[j];
      const off = j * FSRS_REC_BYTES;
      const s10 = fsrsClamp(Math.round((c.s || 0.4) * 10), 1, 65535);
      const d10 = fsrsClamp(Math.round((c.d || 5) * 10), 10, 100);
      const lastMs = c.last || Date.now();
      const lastHr2 = fsrsClamp(Math.round((lastMs - FSRS_EPOCH_MS) / 7200000), 0, 65535);
      const deltaMs = Math.max(0, (c.due || lastMs) - lastMs);
      const dueDeltaHr = deltaMs <= 30 * 60000 ? 0 : fsrsClamp(Math.round(deltaMs / 3600000), 1, 65535);
      const reps4 = fsrsClamp(c.reps | 0, 0, 15);
      const lapses2 = fsrsClamp(c.lapses | 0, 0, 3);
      const st2 = (c.st | 0) & 3;
      dv.setUint16(off, idx, false);
      dv.setUint16(off + 2, s10, false);
      dv.setUint8(off + 4, d10);
      dv.setUint16(off + 5, lastHr2, false);
      dv.setUint16(off + 7, dueDeltaHr, false);
      dv.setUint8(off + 9, (reps4 << 4) | (lapses2 << 2) | st2);
    }
    let bin = '';
    for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]);
    return btoa(bin);
  }

  function decodeFsrsBinary(b64) {
    const out = {};
    if (!b64 || typeof b64 !== 'string') return out;
    const bin = atob(b64);
    const count = Math.floor(bin.length / FSRS_REC_BYTES);
    const buf = new Uint8Array(count * FSRS_REC_BYTES);
    for (let i = 0; i < buf.length; i++) buf[i] = bin.charCodeAt(i);
    const dv = new DataView(buf.buffer);
    for (let j = 0; j < count; j++) {
      const off = j * FSRS_REC_BYTES;
      const idx = dv.getUint16(off, false);
      const s = dv.getUint16(off + 2, false) / 10;
      const d = dv.getUint8(off + 4) / 10;
      const lastHr2 = dv.getUint16(off + 5, false);
      const dueDeltaHr = dv.getUint16(off + 7, false);
      const flags = dv.getUint8(off + 9);
      const last = FSRS_EPOCH_MS + lastHr2 * 7200000;
      const reps = (flags >> 4) & 15;
      const lapses = (flags >> 2) & 3;
      const st = flags & 3;
      const mute = (s >= 3000 && reps === 15) ? 1 : 0;
      const due = mute ? (last + 3650 * DAY_MS) : (last + (dueDeltaHr === 0 ? 10 * 60000 : dueDeltaHr * 3600000));
      out[idx] = { s, d, due, last, reps, lapses, st };
      if (mute) out[idx].mute = 1;
    }
    return out;
  }

  function decodeFsrsCompact(obj) {
    const out = {};
    if (!obj || typeof obj !== 'object') return out;
    for (const k in obj) {
      const v = obj[k];
      if (Array.isArray(v) && v.length >= 5) {
        out[k] = { s: v[0], d: v[1], due: v[2] * 60000, last: v[3] * 60000, reps: v[4], lapses: v[5] || 0, st: v[6] || 2 };
      } else if (v && typeof v === 'object' && v.reps) {
        out[k] = v;
      }
    }
    return out;
  }

  // 仅同步词库与过词范围偏好；外观、背景、深浅主题等设备相关设置不同步
  const SYNC_SETTING_KEYS = ['deck', 'pmode', 'painlessDeriv', 'kind', 'round', 'limit', 'order', 'skipKnown'];
  function pickSyncSettings(src) {
    const out = {};
    if (!src || typeof src !== 'object') return out;
    for (const k of SYNC_SETTING_KEYS) {
      if (src[k] !== undefined) out[k] = src[k];
    }
    return out;
  }

  function packSyncPayload() {
    const enc = encodeMarksCompact(S.marks);
    const fBin = encodeFsrsBinary(S.fsrs);
    const payload = {
      v: SCHEMA,
      mf: enc.mf,
      n: enc.n,
      m: enc.m,
      settings: pickSyncSettings(S.settings),
      updated: S.updated || Date.now()
    };
    if (fBin) { payload.ff = 'b10'; payload.f = fBin; }
    return JSON.stringify(payload);
  }

  function unpackSyncPayload(raw) {
    const o = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const marks = o?.mf === 'sp' ? o.m : o?.marks;
    const validMarks = o?.mf === 'b2' ? typeof o.m === 'string'
      : marks && typeof marks === 'object' && !Array.isArray(marks);
    if (!validMarks || (o.ff && o.ff !== 'b10')) throw new Error('无法识别云端进度');
    const fsrs = (o.ff === 'b10' && typeof o.f === 'string')
      ? decodeFsrsBinary(o.f)
      : decodeFsrsCompact(o.f || o.fsrs);
    return {
      marks: decodeMarksCompact(o),
      fsrs,
      settings: pickSyncSettings(o.settings || {}),
      updated: o.updated || 0
    };
  }

  function syncEndpoint(cfg) {
    const raw = (cfg.endpoint || '').trim();
    if (!raw) return location.protocol === 'file:' ? '' : '/api/sync';
    try {
      const url = new URL(raw, location.href);
      if (url.username || url.password || url.search || url.hash) return '';
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname))) return '';
      if (url.pathname === '/') url.pathname = '/api/sync';
      return url.href.replace(/\/$/, '');
    } catch { return ''; }
  }

  const message = text => { $('#sync-msg').textContent = text; };
  const retryKey = 'kv.sync.retry.v1';
  let syncChanges = 0;
  let failures = 0;
  let retryAt = 0;
  let capacity;
  function retryUntil() {
    try { retryAt = Math.max(retryAt, Number(localStorage.getItem(retryKey)) || 0); } catch {}
    return retryAt;
  }
  function markRetry(response) {
    const value = response.headers?.get('Retry-After');
    let until = 0;
    if (value) until = /^\d+$/.test(value) ? Date.now() + Number(value) * 1000 : Date.parse(value);
    if (until > Date.now()) {
      retryAt = Math.max(until, retryUntil());
      try { localStorage.setItem(retryKey, String(retryAt)); } catch {}
    }
  }
  async function syncFetch(url, init = {}) {
    if (retryUntil() > Date.now()) throw new Error('请求过于频繁，请稍后再试');
    const response = await fetch(url, { ...init, redirect: 'error', cache: 'no-store',
      credentials: 'omit', signal: AbortSignal.timeout(20000) });
    markRetry(response);
    return response;
  }
  async function showCapacity(ep, refresh = false) {
    const el = $('#sync-capacity');
    if (!ep) { el.textContent = '请在下方填写同步服务地址。'; return; }
    if (!refresh && capacity?.ep === ep && capacity.until > Date.now()) return capacity.promise;
    const promise = (async () => {
      try {
        const r = await syncFetch(ep + '?capacity');
        if (!r.ok) throw new Error();
        const info = await r.json();
        if (!Number.isInteger(info.total) || !Number.isInteger(info.used) || typeof info.turnstile !== 'boolean') throw new Error();
        if (syncEndpoint(loadSyncCfg()) === ep) el.textContent =
          '当前服务已用 ' + info.used + ' / ' + info.total + ' 个名额 · ' +
          (info.available ? '可申请' : '暂满') + ' · 保留 ' + info.retentionDays + ' 天';
        return info;
      } catch {
        if (syncEndpoint(loadSyncCfg()) === ep) el.textContent = '暂时无法获取名额信息';
      }
    })();
    capacity = { ep, until: Date.now() + 30000, promise };
    return promise;
  }

  // 验证在目标服务的 HTTPS 页面完成，file: 不直接加载第三方脚本。
  function challenge(ep, site, uid) {
    const target = new URL('/verify', new URL(ep, location.href));
    const binding = sha256Fallback('create:' + uid);
    target.hash = new URLSearchParams({ site, binding, origin: location.origin });
    const popup = window.open(target.href, '_blank', 'popup,width=440,height=530');
    return new Promise((resolve, reject) => {
      if (!popup) return reject(new Error('请允许弹出验证窗口后重新申请'));
      const end = Date.now() + 300000;
      const timer = setInterval(() => {
        if (popup.closed || Date.now() >= end) finish('');
      }, 1000);
      function finish(token) {
        clearInterval(timer);
        window.removeEventListener('message', receive);
        if (token) resolve(token);
        else reject(new Error('验证取消或已过期，请重新申请'));
      }
      function receive(e) {
        if (e.origin === target.origin && e.source === popup && e.data?.binding === binding) finish(e.data.token);
      }
      window.addEventListener('message', receive);
    });
  }

  function setSyncPill(state, text) {
    const pill = $('#sync-pill');
    if (!pill) return;
    pill.dataset.state = state;
    const action = state === 'off' ? '打开云同步设置' : state === 'err' ? '重试同步' : '立即同步';
    pill.title = state === 'syncing' ? '云同步进行中' : text + '，' + action;
    pill.setAttribute('aria-label', pill.title);
  }

  function syncLoadInputs() {
    const cfg = loadSyncCfg();
    if ($('#sync-key')) $('#sync-key').value = cfg.key || '';
    if ($('#sync-endpoint')) $('#sync-endpoint').value = cfg.endpoint || '';
  }

  function syncPaint() {
    const cfg = loadSyncCfg();
    const stEl = $('#sync-state');
    const pendingCount = Object.keys(syncMeta.pendingMarks).length;
    $('#btn-sync-delete').hidden = !cfg.key || syncBusy;
    $('#btn-sync-save').disabled = syncBusy;
    $('#btn-sync-apply').hidden = !cfg.paused || syncBusy;
    if (cfg.paused && !syncBusy) {
      stEl.textContent = '自动同步已暂停';
      setSyncPill('off', '同步已暂停');
      if (!$('#sync-msg').textContent) message('云端记录不存在或已过期，本机进度已保留。可重新申请名额。');
    } else if (!cfg.key) {
      if (stEl) stEl.textContent = '未开启';
      setSyncPill('off', '未同步');
    } else if (syncBusy) {
      if (stEl) stEl.textContent = '同步中…';
      setSyncPill('syncing', '同步中');
    } else if (syncBackoffUntil) {
      // 请求失败后保留错误提示，下一次成功会清除退避状态。
      if (stEl) stEl.textContent = '同步失败';
      setSyncPill('err', '同步失败');
    } else if (syncMeta.dirty || pendingCount > 0) {
      if (stEl) stEl.textContent = `待同步 (${pendingCount} 项变更)`;
      setSyncPill('dirty', '待同步');
    } else {
      const t = syncMeta.lastSyncAt ? new Date(syncMeta.lastSyncAt).toLocaleTimeString() : '已连接';
      if (stEl) stEl.textContent = `已同步 · ${t}`;
      setSyncPill('ok', '已同步');
    }
  }

  function syncMarkChanged(i, val) {
    syncChanges++;
    syncMeta.pendingMarks[i] = val;
    syncMeta.dirty = true;
    saveSyncMeta();
    syncPaint();
    syncSchedulePush(false);
  }
  function syncSettingsChanged() {
    syncChanges++;
    syncMeta.dirty = true;
    saveSyncMeta();
    syncPaint();
    syncSchedulePush(false);
  }
  function syncMarkFullDirty() {
    syncChanges++;
    syncMeta.fullReplace = true;
    syncMeta.pendingMarks = {};
    syncMeta.dirty = true;
    saveSyncMeta();
    syncPaint();
    syncSchedulePush(true);
  }

  function syncSchedulePush(soon) {
    const cfg = loadSyncCfg();
    if (!cfg.key || cfg.paused || !syncMeta.dirty || !syncEndpoint(cfg)) return;
    if (syncPushTimer) clearTimeout(syncPushTimer);
    syncPushTimer = setTimeout(() => {
      syncPushTimer = null;
      syncNow({ silent: true, pushOnly: true });
    }, Math.max(soon ? 1200 : SYNC_PUSH_DEBOUNCE, syncBackoffUntil - Date.now() + 20));
  }

  function mergeRemoteIntoLocal(remote) {
    if (!remote) return;
    const base = syncMeta.fullReplace ? S.marks : Object.assign({}, remote.marks);
    if (!syncMeta.fullReplace) {
      // 将本地尚未推送的增量标记覆盖到远端基底，实现无损多端合并
      for (const k in syncMeta.pendingMarks) {
        const v = syncMeta.pendingMarks[k];
        if (v === 0) delete base[k]; else base[k] = v;
      }
      // 合并 FSRS 记录：同一词保留最近一次学习记录
      const mergedFsrs = Object.assign({}, remote.fsrs || {});
      for (const k in S.fsrs) {
        const loc = S.fsrs[k];
        const rem = mergedFsrs[k];
        if (!rem || (loc && (loc.last || 0) >= (rem.last || 0))) mergedFsrs[k] = loc;
      }
      S.fsrs = mergedFsrs;
      // 如果本地没有未推送改动且远端较新，则仅合并词库与过词范围（保留本机外观与主题设置）
      if (!syncMeta.dirty && remote.settings && (remote.updated || 0) > (S.updated || 0)) {
        for (const k of SYNC_SETTING_KEYS) {
          if (remote.settings[k] !== undefined) S.settings[k] = remote.settings[k];
        }
      }
    }
    S.marks = base;
    S.updated = Math.max(S.updated || 0, remote.updated || 0, Date.now());
    const targetDeck = deckOf(S.settings.deck) ? S.settings.deck : curDeck;
    if (targetDeck !== curDeck) {
      applyDeck(targetDeck, { silent: true, fromSync: true });
    } else {
      buildDeckSet();
      syncDeckUI();
      save(true);
      applySettingsUI();
      if (curView === 'home') renderHome();
      else if (curView === 'list') renderList(false);
    }
  }

  function pauseMissing(cfg) {
    clearTimeout(syncPushTimer);
    saveSyncCfg({ ...cfg, paused: true });
    message(syncMeta.ver ? '云端记录可能已过期或被删除。自动同步已暂停，本机进度已保留。'
      : '未找到云端记录。请检查同步码，或用本机进度申请新名额。');
    if (curView === 'settings') showCapacity(syncEndpoint(cfg));
  }

  async function responseError(r) {
    let error;
    try { error = (await r.json()).error; } catch {}
    const messages = {
      SYNC_CAPACITY_FULL: '当前服务名额已满，请稍后再申请。',
      SYNC_CONFIG_ERROR: '服务尚未配置完成，请联系服务提供者。',
      SYNC_DB_ERROR: '云端存储暂时不可用，本机进度已保留。',
      TURNSTILE_REQUIRED: '请先完成人机验证。',
      TURNSTILE_EXPIRED: '验证已过期或已使用，请重新申请。',
      TURNSTILE_INVALID: '验证未通过，请重新申请。',
      TURNSTILE_UNAVAILABLE: '验证服务暂时不可用，请稍后再试。',
      SYNC_CREATE_RATE_LIMIT: '当前网络申请次数过多，请稍后再试。',
      INVALID_PROGRESS: '进度格式不受支持，请先导出备份。'
    };
    if (error === 'SYNC_CAPACITY_FULL') {
      $('#sync-full').hidden = false;
      capacity = null;
    }
    const fallback = r.status === 429 ? '请求过于频繁，请稍后再试。' :
      r.status === 413 ? '进度过大，请导出本地备份。' : '同步服务暂时不可用，本机进度已保留。';
    return Object.assign(new Error(messages[error] || fallback), { status: r.status });
  }

  // 不把本机存盘时间视作进度变化。
  const fingerprint = payload => sha256Fallback((typeof payload === 'string' ? payload : JSON.stringify(payload)).replace(/,"updated":\d+/, ''));

  async function runSync(cfg, ep, opts) {
    const uid = await syncKeyToUid(cfg.key, activeDeckLang());
    const headers = { 'X-Sync-Uid': uid };
    const current = () => {
      const live = loadSyncCfg();
      if (live.key !== cfg.key || live.endpoint !== cfg.endpoint || live.paused !== cfg.paused) throw new Error('同步设置已更改');
    };
    current();
    if (opts.remove) {
      const r = await syncFetch(ep, { method: 'DELETE', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: cfg.key, lang: activeDeckLang() }) });
      if (r.status !== 204) throw await responseError(r);
      current();
      if (!resetSync({ endpoint: cfg.endpoint, key: '' })) {
        message('云端已删除，请检查本机存储权限后清除同步设置。');
        return;
      }
      syncLoadInputs();
      message('云端记录已删除，本机已停止同步，学习进度已保留。');
      return;
    }

    let creating = !!opts.create;
    if (cfg.paused) {
      // 另一设备可能已主动重建，不能复用旧版本或丢弃本机已有的标记。
      syncMeta.pendingMarks = { ...S.marks, ...syncMeta.pendingMarks };
      syncMeta.dirty = true;
    }
    if (!creating && (!opts.pushOnly || !syncMeta.ver)) {
      const getHeaders = { ...headers };
      if (!cfg.paused && syncMeta.ver) getHeaders['If-None-Match'] = '"v' + syncMeta.ver + '"';
      const r = await syncFetch(ep, { method: 'GET', headers: getHeaders });
      syncLastPullAt = Date.now();
      current();
      if (r.status === 404) return pauseMissing(cfg);
      if (r.status !== 304) {
        if (!r.ok) throw await responseError(r);
        const data = await r.json();
        current();
        const remote = unpackSyncPayload(data.payload);
        if (!remote || !data.ver) throw new Error('无法识别云端进度');
        syncMeta.ver = data.ver;
        syncMeta.fingerprint = fingerprint(data.payload);
        mergeRemoteIntoLocal(remote);
      }
    }

    for (let attempt = 0; creating || syncMeta.dirty; attempt++) {
      current();
      const payload = packSyncPayload();
      const stamp = fingerprint(payload);
      const changes = syncChanges;
      if (creating || stamp !== syncMeta.fingerprint) {
        const body = JSON.stringify({ payload, token: creating ? opts.token : undefined });
        const putHeaders = { ...headers, 'Content-Type': 'application/json',
          'If-Match': '"v' + (creating ? 0 : syncMeta.ver) + '"' };
        if (creating) putHeaders['X-Sync-Create'] = '1';
        const r = await syncFetch(ep, { method: 'PUT', headers: putHeaders, body,
          keepalive: !!opts.keepalive && new Blob([body]).size <= 60000 });
        current();
        if (r.status === 404) return pauseMissing(cfg);
        if (r.status === 409) {
          const data = await r.json();
          current();
          if (!data.ver || !data.payload) return pauseMissing(cfg);
          const remote = unpackSyncPayload(data.payload);
          syncMeta.ver = data.ver;
          syncMeta.fingerprint = fingerprint(data.payload);
          mergeRemoteIntoLocal(remote);
          creating = false;
          if (attempt) throw new Error('其他设备正在同步，请稍后重试');
          continue;
        }
        if (!r.ok) throw await responseError(r);
        const data = await r.json();
        current();
        if (!data.ok || !data.ver) throw new Error('未收到保存确认');
        syncMeta.ver = data.ver;
        syncMeta.fingerprint = stamp;
      }
      // 用户在网络请求期间仍可学习，后产生的改动留到下一次推送。
      if (changes === syncChanges) {
        syncMeta.dirty = syncMeta.fullReplace = false;
        syncMeta.pendingMarks = {};
      } else syncSchedulePush(false);
      break;
    }
    if (cfg.paused) {
      saveSyncCfg({ ...cfg, paused: false });
      capacity = null;
      $('#sync-full').hidden = true;
      $('#sync-capacity').textContent = '已连接云端记录';
    }
    syncMeta.lastSyncAt = Date.now();
    saveSyncMeta();
    message('已同步 · ' + new Date().toLocaleTimeString());
    if (!opts.silent) toast('同步完成');
  }

  async function syncNow(opts = {}) {
    const cfg = loadSyncCfg();
    const ep = syncEndpoint(cfg);
    if (syncBusy || (opts.pushOnly && !syncMeta.dirty)) return;
    if (!cfg.key || !ep) {
      if (!opts.silent) message(!cfg.key ? '请先输入或生成同步码' : '请填写可信的同步服务网址');
      return;
    }
    if (cfg.paused && !opts.create && !opts.remove && opts.silent) return;
    if (retryUntil() > Date.now()) {
      if (!opts.silent) message('请求过于频繁，请在 ' + new Date(retryUntil()).toLocaleTimeString() + ' 后再试。');
      return;
    }
    if (opts.silent && (Date.now() < syncBackoffUntil || failures >= 3 || navigator.onLine === false)) return;
    if (!opts.silent) failures = 0;
    syncBusy = true;
    syncPaint();
    clearTimeout(syncPushTimer);
    if (!opts.silent) message('同步中…');
    try {
      const task = async () => {
        // 等待其他标签的锁时，进度可能已经上传。
        if (opts.silent && !syncMeta.dirty &&
            (opts.pushOnly || Date.now() - syncMeta.lastSyncAt < SYNC_PULL_COOLDOWN && opts.resume)) return;
        await runSync(cfg, ep, opts);
        failures = syncBackoffUntil = 0;
      };
      if (navigator.locks) await navigator.locks.request('vocabpass-sync', task);
      else await task();
    } catch (e) {
      const delay = Math.min(900000, 60000 * 2 ** failures * (1 + Math.random() * 0.25));
      failures++;
      syncBackoffUntil = Math.max(Date.now() + delay, retryUntil());
      const text = e.name === 'Error' ? e.message : '网络连接失败，本机进度已保留。';
      message(text);
      if (!opts.silent) toast(text);
      if (!opts.create && !opts.remove && !cfg.paused && failures < 3 &&
          (!e.status || e.status === 429 || e.status >= 500)) {
        clearTimeout(syncPushTimer);
        syncPushTimer = setTimeout(() => syncNow({ silent: true }), Math.min(2147483647, syncBackoffUntil - Date.now() + 20));
      }
    } finally {
      syncBusy = false;
      syncPaint();
    }
  }

  function resetSync(cfg) {
    clearTimeout(syncPushTimer);
    failures = syncLastPullAt = syncBackoffUntil = 0;
    if (!saveSyncCfg(cfg)) return false;
    syncMeta = { ver: 0, lastSyncAt: 0, dirty: !!cfg.key && !!(Object.keys(S.marks).length || Object.keys(S.fsrs).length),
      fullReplace: false, pendingMarks: cfg.key ? { ...S.marks } : {} };
    saveSyncMeta();
    $('#sync-full').hidden = true;
    message('');
    syncPaint();
    return true;
  }

  $('#sync-pill').addEventListener('click', () => {
    const cfg = loadSyncCfg();
    if (!cfg.key || cfg.paused) { go('settings'); return; }
    syncNow({ silent: false });
  });
  $('#btn-sync-gen').addEventListener('click', () => {
    const k = genSyncKey();
    $('#sync-key').value = k;
    toast('已生成新同步码，点击「保存并同步」生效');
  });
  $('#btn-sync-save').addEventListener('click', async () => {
    if (syncBusy) return;
    const prev = loadSyncCfg();
    const key = $('#sync-key').value.trim();
    const raw = $('#sync-endpoint').value.trim();
    const endpoint = raw && syncEndpoint({ endpoint: raw });
    if ((raw && !endpoint) || (key && !syncEndpoint({ endpoint }))) {
      message('请在高级设置中填写可信的安全同步网址。');
      return;
    }
    if (key !== prev.key || endpoint !== (prev.endpoint || '')) {
      if (!resetSync({ key, endpoint })) return;
    }
    if (key) await syncNow();
    else toast('已关闭云同步');
  });
  $('#btn-sync-apply').addEventListener('click', async () => {
    const cfg = loadSyncCfg();
    const ep = syncEndpoint(cfg);
    if (!cfg.paused || syncBusy || !ep || retryUntil() > Date.now()) {
      if (retryUntil() > Date.now()) message('申请过于频繁，请稍后再试。');
      return;
    }
    if ($('#sync-key').value.trim() !== cfg.key || syncEndpoint({ endpoint: $('#sync-endpoint').value }) !== ep) {
      message('同步码或服务地址已修改，请先保存并同步。');
      return;
    }
    if (!confirm('若同步码填写无误，将用本机进度申请一个新名额。继续吗？')) return;
    $('#sync-full').hidden = true;
    $('#btn-sync-apply').disabled = true;
    try {
      const info = await showCapacity(ep);
      if (!info || (info.turnstile && !info.siteKey)) throw new Error('暂时无法申请，请稍后重试');
      const uid = await syncKeyToUid(cfg.key, activeDeckLang());
      const token = info.turnstile ? await challenge(ep, info.siteKey, uid) : undefined;
      if (JSON.stringify(loadSyncCfg()) !== JSON.stringify(cfg)) return;
      await syncNow({ create: true, token });
    } catch (e) {
      message(e.message);
    } finally {
      $('#btn-sync-apply').disabled = false;
    }
  });
  $('#btn-sync-delete').addEventListener('click', async () => {
    const cfg = loadSyncCfg();
    const ep = syncEndpoint(cfg);
    if (!cfg.key || syncBusy || !ep) return;
    if ($('#sync-key').value.trim() !== cfg.key || syncEndpoint({ endpoint: $('#sync-endpoint').value }) !== ep) {
      message('内容已修改，请先核对已保存的同步码和服务地址。');
      return;
    }
    const host = new URL(ep, location.href).host;
    if (!confirm('删除 ' + host + ' 上的云端进度？所有设备将失去这份云端记录，本机进度会保留。')) return;
    if (!confirm('此操作无法撤销。将把当前保存的同步码发送给 ' + host + ' 核验并停止本机同步。确定删除？')) return;
    await syncNow({ remove: true });
  });
  $('#btn-sync-local').onclick = () => { $('#sync-full').hidden = true; go('home'); };
  $('#btn-sync-export').onclick = () => $('#btn-backup').click();
  $('#btn-sync-now').addEventListener('click', () => syncNow({ silent: false }));
  $('#btn-sync-link').addEventListener('click', async () => {
    const key = ($('#sync-key').value || loadSyncCfg().key || '').trim();
    if (!key) { toast('请先生成或填写同步码'); return; }
    const ep = syncEndpoint({ endpoint: $('#sync-endpoint').value });
    if (!ep) return toast('请先填写安全的同步服务网址');
    const link = new URL(ep, location.href).origin + '/#sync=' + encodeURIComponent(key);
    try {
      await navigator.clipboard.writeText(link);
      toast('已复制配对链接，在另一台设备打开即可同步');
    } catch (e) {
      prompt('复制下方链接到另一台设备打开：', link);
    }
  });

  function checkSyncHash() {
    const h = location.hash || '';
    const m = h.match(/^#sync=([^&]+)/);
    if (!m) return;
    let key;
    try { key = decodeURIComponent(m[1]).trim(); } catch { return; }
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { }
    if (!key) return;
    const cur = loadSyncCfg();
    if (cur.key === key) return;
    if (confirm('检测到云同步配对码：\n' + key + '\n\n是否绑定此同步码并立即与云端合并进度？')) {
      resetSync({ key, endpoint: '' });
      syncLoadInputs();
    }
  }

  /* ---------------- 坚果云 WebDAV 备份（可选 · 仅手动冷备份） ---------------- */
  const DAV_KEY = 'kv.webdav';
  const DAV_FILE = 'kaoyan-vocab-progress.json';

  function davCfg() {
    try { return JSON.parse(localStorage.getItem(DAV_KEY) || '{}'); } catch (e) { return {}; }
  }
  function davPaint() {
    const cfg = davCfg();
    if (cfg.url) {
      $('#dav-url').value = cfg.url;
      $('#dav-user').value = cfg.user || '';
      $('#dav-pass').value = cfg.pass || '';
    }
    if ($('#dav-state')) $('#dav-state').textContent = cfg.url ? '已配置' : '未配置';
  }
  function davSaveCfg() {
    const cfg = {
      url: $('#dav-url').value.trim(),
      user: $('#dav-user').value.trim(),
      pass: $('#dav-pass').value
    };
    try { localStorage.setItem(DAV_KEY, JSON.stringify(cfg)); toast('已保存坚果云配置'); }
    catch (e) { toast('保存失败'); }
    davPaint();
  }
  function davTargetUrl(cfg) {
    const base = cfg.url.replace(/\/?$/, '/') + DAV_FILE;
    return encodeURI(base);
  }
  function davProxyRequest(cfg, method, body) {
    const target = davTargetUrl(cfg);
    const headers = { 'X-Dav-Url': target };
    if (method === 'PUT') headers['Content-Type'] = 'application/json';
    if (cfg.user || cfg.pass) headers['Authorization'] = 'Basic ' + btoa(cfg.user + ':' + cfg.pass);
    // 在线版走同源反代 /api/dav 解决坚果云 CORS；离线单文件版若配置了 syncEndpoint 则推导其 /api/dav
    let proxyUrl = '/api/dav';
    if (location.protocol === 'file:') {
      const ep = syncEndpoint(loadSyncCfg());
      proxyUrl = ep ? new URL('/api/dav', ep).href : target;
    }
    return fetch(proxyUrl, { method, headers, body, cache: 'no-store', redirect: 'error' });
  }
  async function davPush() {
    const cfg = davCfg();
    if (!cfg.url) { toast('先填坚果云目录地址并保存'); return; }
    $('#dav-msg').textContent = '备份上传中…';
    try {
      const r = await davProxyRequest(cfg, 'PUT', JSON.stringify(S));
      if (!r.ok) throw new Error('连接失败，请检查地址与账号密码');
      $('#dav-msg').textContent = '已备份到坚果云 ' + new Date().toLocaleTimeString();
      toast('已备份到坚果云');
    } catch (e) {
      $('#dav-msg').textContent = '备份失败：' + e.message;
    }
  }
  async function davPull() {
    const cfg = davCfg();
    if (!cfg.url) { toast('先填坚果云目录地址并保存'); return; }
    $('#dav-msg').textContent = '正在从坚果云恢复…';
    try {
      const r = await davProxyRequest(cfg, 'GET');
      if (!r.ok) throw new Error('连接失败，请检查地址与账号密码');
      const o = JSON.parse(await r.text());
      const cand = normalize(o);
      if (!cand) throw new Error('格式不对');
      if (!confirm('用坚果云备份覆盖本机进度？\n备份中已标记 ' + Object.keys(cand.marks).length + ' 词')) return;
      S = cand; S.updated = Date.now(); save(true); syncTheme(); applySettingsUI(); go('home');
      syncMarkFullDirty();
      $('#dav-msg').textContent = '已从坚果云恢复';
      toast('已从坚果云恢复');
    } catch (e) {
      $('#dav-msg').textContent = '拉取失败：' + e.message;
    }
  }
  $('#btn-dav-save').addEventListener('click', davSaveCfg);
  $('#btn-dav-push').addEventListener('click', davPush);
  $('#btn-dav-pull').addEventListener('click', davPull);

  /* ---------------- 键盘 ---------------- */
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      if ($('#curve-modal') && $('#curve-modal').classList.contains('show')) { closeCurveModal(); return; }
      if ($('#master-modal') && $('#master-modal').classList.contains('show')) { closeMasterModal(); return; }
      closeCardMenu();
    }
    if (($('#curve-modal') && $('#curve-modal').classList.contains('show')) ||
        ($('#master-modal') && $('#master-modal').classList.contains('show'))) return;
    if (panorama.open || (e.target.matches('#desk-preview, .study-actions button, #card-menu-wrap button') && [' ', 'Enter'].includes(e.key))) return;
    if (e.target.matches('input,textarea,select')) return;
    if (curView !== 'study') {
      if (e.key === ' ' && curView === 'home') { e.preventDefault(); $('#btn-start').click(); }
      return;
    }
    const s = S.session;
    if (!s || s.done) return;
    const revealed = $('#card').classList.contains('revealed');
    if (isPainless()) {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        if (!revealed) revealCard(); else if (s.pos < s.ids.length) painlessNext();
        return;
      }
      if (e.key === 'ArrowRight') { e.preventDefault(); painlessNext(); }
      else if (e.key === 'ArrowLeft' || e.key === 'Backspace') { e.preventDefault(); painlessPrev(); }
      else if (e.key.toLowerCase() === 's') { speak(currentWord()); }
      return;
    }
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      if (!revealed) revealCard(); else if (s.pos < s.ids.length) mark(1);
      return;
    }
    if (e.key === '1') { revealCard(); mark(1); }
    else if (e.key === '2') { revealCard(); mark(2); }
    else if (e.key === '3') { revealCard(); mark(3); }
    else if (e.key === 'Backspace' || e.key === 'ArrowLeft') { e.preventDefault(); undo(); }
    else if (e.key.toLowerCase() === 's') { speak(currentWord()); }
    else if (e.key === 'ArrowRight') { mark(0); }
  });

  /* ---------------- 启动 ---------------- */
  async function boot() {
    // 词库：读上次选择，没有就用第一个可用词库
    const savedDeck = S.settings.deck;
    if (!savedDeck || !deckOf(savedDeck)) {
      curDeck = (ALL_DECKS.find(d => d.ready) || { id: 'kaoyan' }).id;
      S.settings.deck = curDeck;
    } else {
      curDeck = savedDeck;
    }
    initIndex();
    buildDeckSet();
    syncTheme();
    applySettingsUI();
    syncDeckUI();

    if (!N) {
      document.body.innerHTML = '<div style="padding:40px;text-align:center;color:#98a2b8">词库加载失败，请刷新页面重试</div>';
      return;
    }

    go('home');

    // 用 IndexedDB 里的副本对齐（比 localStorage 更新时覆盖）
    try {
      const changed = await hydrateFromIDB();
      if (changed) { syncTheme(); applySettingsUI(); renderHome(); }
    } catch (e) { }
    syncLoadInputs();
    syncPaint();
    checkSyncHash();

    // 若已配置同步码，启动时做一次轻量 304 拉取检查
    if (loadSyncCfg().key) syncNow({ silent: true });

    // 每 30 秒补存（有未完成会话时）
    setInterval(() => { if (saveTimer) return; if (S.session) save(true); }, 30000);
    // 动态书桌每 60 秒检查一次时段，跨时段自动柔和过渡光照与主题
    setInterval(() => {
      if ((S.settings.bg || 'desk') === 'desk' && (S.settings.deskTod || 'auto') === 'auto') syncTheme();
    }, 60000);

    window.addEventListener('storage', e => {
      if (e.key === SYNC_CFG_KEY) {
        clearTimeout(syncPushTimer);
        syncLoadInputs();
        syncPaint();
      }
      if (e.key === SYNC_META_KEY) {
        const latest = loadSyncMeta();
        syncChanges++;
        syncMeta = latest;
        syncPaint();
      }
      if (e.key === LS_KEY && e.newValue) {
        try {
          const other = normalize(JSON.parse(e.newValue));
          if (other && other.updated >= S.updated) {
            S.marks = other.marks;
            S.fsrs = other.fsrs;
            S.updated = other.updated;
            if (curView === 'home') renderHome();
          }
        } catch {}
      }
    });
    function resumeSync() {
      if (!document.hidden && (syncMeta.dirty || Date.now() - syncLastPullAt > SYNC_PULL_COOLDOWN)) {
        if (syncMeta.dirty) syncSchedulePush(false);
        else syncNow({ silent: true, resume: true });
      }
    }
    window.addEventListener('online', resumeSync);
    window.addEventListener('focus', resumeSync);

    // 切后台/关闭前存盘并尝试低开销推送；切回前台冷却 60s 后拉取
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        save(true);
        if (syncMeta.dirty && loadSyncCfg().key) syncNow({ silent: true, pushOnly: true, keepalive: true });
      } else {
        if ((S.settings.bg || 'desk') === 'desk') syncTheme();
        resumeSync();
      }
    });
    window.addEventListener('pagehide', () => {
      save(true);
      if (syncMeta.dirty && loadSyncCfg().key) syncNow({ silent: true, pushOnly: true, keepalive: true });
    });
    window.addEventListener('beforeunload', () => save(true));
  }

  boot();
})();
