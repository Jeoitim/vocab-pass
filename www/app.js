/* 考研词汇 · 过词  ------------------------------------------------------------
   纯前端，无依赖。
   进度存储：localStorage 同步快照（秒开）+ IndexedDB 主副本（大容量、可备份）。
   两者都写在浏览器本机，只要不清理该站点数据就一直在。
   ------------------------------------------------------------------------- */
(function () {
  'use strict';

  const ALL_DECKS = window.KV_DECKS || [];
  const ALL_WORDS = window.KV_WORDS || [];
  const ALLOWED_LANGS = new Set(['en', 'ja']);
  const DEFAULT_DECK_BY_LANG = { en: 'kaoyan', ja: 'jlpt-n5' };
  const DEVICE_LS_KEY = 'kv.device.v3';
  const DEVICE_IDB_KEY = 'device:v3';
  const MIGRATION_LS_KEY = 'kv.migration.v3';
  const MIGRATION_IDB_KEY = 'migration:v3';
  const LEGACY_LS_KEY = 'kv.state.v2';
  const LEGACY_IDB_KEY = 'state';
  const IDB_NAME = 'kaoyan-vocab';
  const IDB_STORE = 'progress';
  const SCHEMA = 3;
  const REGISTRY_VERSION = 1;
  const MARK = { 0: '未学', 1: '熟悉', 2: '认识', 3: '困难' };
  const MARK_CLS = { 1: 'known', 2: 'vague', 3: 'unknown' };

  const langLsKey = lang => 'kv.state.v3.' + lang;
  const langIdbKey = lang => 'state:v3:' + lang;
  const syncMetaKeyFor = lang => 'kv.sync.meta.v3.' + lang;

  // 词库注册表（移除并发共享的 window.KV_DECK_WORDS 临时槽）
  const deckCache = new Map();
  window.KV_DECK_SHARDS = window.KV_DECK_SHARDS || {};
  function registerDeckPayload(id, payload) {
    if (!id || !payload || typeof payload !== 'object') return;
    window.KV_DECK_SHARDS[id] = payload;
    deckCache.set(id, payload);
  }
  window.__VP_REGISTER_DECK__ = registerDeckPayload;
  for (const [k, p] of Object.entries(window.KV_DECK_SHARDS)) {
    if (p && Array.isArray(p.words)) deckCache.set(k, p);
  }
  if (!deckCache.has('kaoyan') && ALL_WORDS.length) {
    registerDeckPayload('kaoyan', { id: 'kaoyan', lang: 'en', dataVersion: 3, registryVersion: REGISTRY_VERSION, words: ALL_WORDS });
  }

  const deckOf = id => ALL_DECKS.find(d => d.id === id) || null;
  const defaultDeckForLang = lang => {
    const found = ALL_DECKS.find(d => (d.lang || 'en') === lang && d.ready);
    return found ? found.id : (DEFAULT_DECK_BY_LANG[lang] || 'kaoyan');
  };

  let activeLang = 'en';
  let curDeck = defaultDeckForLang('en');
  let W = ALL_WORDS;            // 当前词库展示数组（数组下标绝不作为持久键）
  let N = W.length;
  let byId = new Map();         // itemId -> wordObj
  let deckSet = new Set();      // 当前词库的稳定 itemId 集合
  let baseSet = new Set();      // 当前词库的大纲/主词 itemId 集合
  let derivSet = new Set();     // 当前词库的派生词 itemId 集合
  let baseToDerivs = new Map(); // 大纲词 itemId -> 关联派生词 itemId[]
  const wIndex = new Map();     // 小写词面/表记 -> itemId[]

  const itemIdOf = x => {
    if (!x || typeof x !== 'object') return -1;
    if (Number.isInteger(x.id) && x.id >= 0) return x.id;
    if (Number.isInteger(x.i) && x.i >= 0) return x.i;
    return -1;
  };
  const wordById = id => byId.get(+id) || null;
  function findWords(w) {
    if (!w) return [];
    const key = String(w).toLowerCase();
    return wIndex.get(key) || [];
  }
  function findWord(w) {
    const arr = findWords(w);
    return arr.length ? arr[0] : -1;
  }

  function rebuildIndex() {
    byId.clear();
    wIndex.clear();
    for (let pos = 0; pos < W.length; pos++) {
      const x = W[pos];
      if (!x) continue;
      const id = itemIdOf(x);
      if (id < 0) continue;
      byId.set(id, x);
      const pushKey = raw => {
        if (!raw) return;
        const k = String(raw).toLowerCase();
        let arr = wIndex.get(k);
        if (!arr) { arr = []; wIndex.set(k, arr); }
        if (!arr.includes(id)) arr.push(id);
      };
      pushKey(x.w);
      if (x.r) pushKey(x.r);
      if (Array.isArray(x.alt)) for (const a of x.alt) pushKey(a);
    }
  }

  function buildDeckSet() {
    rebuildIndex();
    deckSet = new Set();
    baseSet = new Set();
    derivSet = new Set();
    baseToDerivs = new Map();
    const allowedDecks = (activeLang === 'ja' && langStates.ja.settings.scope === 'cumulative')
      ? new Set(DECKS_CUMULATIVE_JA(curDeck))
      : null;
    for (const [id, x] of byId.entries()) {
      if (x.d && (allowedDecks ? !allowedDecks.has(x.d) : x.d !== curDeck)) continue;
      deckSet.add(id);
      if (x.k === 'b' || !x.k) baseSet.add(id); else derivSet.add(id);
    }
    const link = (bi, di) => {
      if (!baseSet.has(bi) || !derivSet.has(di)) return;
      let list = baseToDerivs.get(bi);
      if (!list) { list = []; baseToDerivs.set(bi, list); }
      if (!list.includes(di)) list.push(di);
    };
    for (const bi of baseSet) {
      const x = wordById(bi);
      if (!x) continue;
      if (x.r && Array.isArray(x.r)) for (const r of x.r) { if (Array.isArray(r)) for (const di of findWords(r[0])) link(bi, di); }
      if (x.f && Array.isArray(x.f)) for (const f of x.f) { if (Array.isArray(f)) for (const di of findWords(f[1])) link(bi, di); }
    }
    for (const di of derivSet) {
      const x = wordById(di);
      if (!x) continue;
      if (x.r && Array.isArray(x.r)) for (const r of x.r) { if (Array.isArray(r)) for (const bi of findWords(r[0])) link(bi, di); }
    }
  }
  const inDeck = id => deckSet.has(+id);

  /* ---------------- 状态（设备公共设置 vs 分语言学习进度完全隔离） ---------------- */
  const JA_LEVEL_ORDER = ['jlpt-n5', 'jlpt-n4', 'jlpt-n3', 'jlpt-n2', 'jlpt-n1'];
  const jaDeckIndex = id => JA_LEVEL_ORDER.indexOf(id);
  const DECKS_CUMULATIVE_JA = id => {
    const idx = jaDeckIndex(id);
    return idx >= 0 ? JA_LEVEL_ORDER.slice(0, idx + 1) : [id];
  };
  const DEVICE_DEF = {
    v: SCHEMA,
    lang: 'en',
    phon: true, autoSpeak: false, hideEx: false,
    font: 22, theme: 'auto', bg: 'desk', deskTod: 'auto',
    bgBlur: 0, bgShade: 30,
    jaReadingMode: 'auto', jaVoiceName: '', jaAllowOnlineVoice: false, jaSpeakExample: false,
    updated: 0
  };
  const LANG_SETTINGS_DEF = lang => ({
    deck: defaultDeckForLang(lang),
    scope: 'level',
    pmode: 'mix',
    painlessDeriv: lang === 'en',
    kind: 'base',
    round: 'fresh',
    limit: 20,
    order: 'rand',
    skipKnown: true
  });
  function emptyLangState(lang) {
    return {
      v: SCHEMA,
      lang,
      registryVersion: REGISTRY_VERSION,
      marks: {},                 // itemId -> 1|2|3
      fsrs: {},                  // itemId -> {s,d,due,last,reps,lapses,st,mute?}
      session: null,             // {ids:itemId[],pos,results,visited,mode,pmode,label,kind,round,startedAt}
      settings: LANG_SETTINGS_DEF(lang),
      pendingReview: { ambiguous: [], invalid: [], legacySession: null },
      rev: 0,
      resetGen: 0,
      updated: 0
    };
  }
  const DEVICE_KEYS = ['phon', 'autoSpeak', 'hideEx', 'font', 'theme', 'bg', 'deskTod', 'bgBlur', 'bgShade', 'jaReadingMode', 'jaVoiceName', 'jaAllowOnlineVoice', 'jaSpeakExample'];
  const LANG_SETTING_KEYS = ['deck', 'scope', 'pmode', 'painlessDeriv', 'kind', 'round', 'limit', 'order', 'skipKnown'];

  let storageStatus = { ls: false, idb: false, savedAt: 0, bytes: 0, err: '' };
  let saveDeviceTimer = null;
  const saveTimers = { en: null, ja: null };
  let switchGen = 0;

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
        setTimeout(() => resolve(this.db), 1500);
      });
      return this.ready;
    },
    async put(value, key) {
      const db = await this.open();
      if (!db) return false;
      return new Promise(resolve => {
        try {
          const tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).put(value, key);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
          tx.onabort = () => resolve(false);
        } catch (e) { resolve(false); }
      });
    },
    async get(key) {
      const db = await this.open();
      if (!db) return null;
      return new Promise(resolve => {
        try {
          const tx = db.transaction(IDB_STORE, 'readonly');
          const r = tx.objectStore(IDB_STORE).get(key);
          r.onsuccess = () => resolve(r.result || null);
          r.onerror = () => resolve(null);
        } catch (e) { resolve(null); }
      });
    },
    async del(key) {
      const db = await this.open();
      if (!db) return false;
      return new Promise(resolve => {
        try {
          const tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).delete(key);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
          tx.onabort = () => resolve(false);
        } catch (e) { resolve(false); }
      });
    }
  };

  function cloneObj(o) { return JSON.parse(JSON.stringify(o)); }

  function normalizeDevice(o) {
    if (!o || typeof o !== 'object') return null;
    const out = cloneObj(DEVICE_DEF);
    if (ALLOWED_LANGS.has(o.lang)) out.lang = o.lang;
    for (const k of DEVICE_KEYS) {
      if (o[k] !== undefined) out[k] = o[k];
    }
    out.updated = o.updated || 0;
    return out;
  }

  function normalizeLangState(expectedLang, o) {
    if (!o || typeof o !== 'object') return null;
    if (o.v >= 3 && o.lang !== expectedLang) return null;
    if (o.lang && o.lang !== expectedLang) return null;
    const out = emptyLangState(expectedLang);
    out.registryVersion = o.registryVersion || REGISTRY_VERSION;
    out.marks = o.marks && typeof o.marks === 'object' ? cloneObj(o.marks) : {};
    out.fsrs = o.fsrs && typeof o.fsrs === 'object' ? cloneObj(o.fsrs) : {};
    out.session = o.session ? cloneObj(o.session) : null;
    if (o.settings && typeof o.settings === 'object') {
      for (const k of LANG_SETTING_KEYS) {
        if (o.settings[k] !== undefined) out.settings[k] = o.settings[k];
      }
    }
    const dk = deckOf(out.settings.deck);
    if (!dk || (dk.lang || 'en') !== expectedLang) out.settings.deck = defaultDeckForLang(expectedLang);
    if (o.pendingReview && typeof o.pendingReview === 'object') {
      out.pendingReview = {
        ambiguous: Array.isArray(o.pendingReview.ambiguous) ? cloneObj(o.pendingReview.ambiguous) : [],
        invalid: Array.isArray(o.pendingReview.invalid) ? cloneObj(o.pendingReview.invalid) : [],
        legacySession: o.pendingReview.legacySession ? cloneObj(o.pendingReview.legacySession) : null
      };
    }
    out.rev = Number.isInteger(o.rev) ? o.rev : 0;
    out.resetGen = Number.isInteger(o.resetGen) ? o.resetGen : 0;
    out.updated = o.updated || 0;
    return out;
  }

  function loadDevice() {
    try {
      const raw = localStorage.getItem(DEVICE_LS_KEY);
      if (raw) {
        const parsed = normalizeDevice(JSON.parse(raw));
        if (parsed) return parsed;
      }
    } catch (e) { }
    return cloneObj(DEVICE_DEF);
  }

  function loadLangState(lang) {
    try {
      const raw = localStorage.getItem(langLsKey(lang));
      if (raw) {
        storageStatus.ls = true;
        const parsed = normalizeLangState(lang, JSON.parse(raw));
        if (parsed) return parsed;
      }
    } catch (e) { }
    return emptyLangState(lang);
  }

  function persistDeviceLS() {
    try {
      localStorage.setItem(DEVICE_LS_KEY, JSON.stringify(D));
      return true;
    } catch (e) {
      storageStatus.err = '设备设置写入失败';
      return false;
    }
  }

  function persistLangLS(lang, snap) {
    if (!ALLOWED_LANGS.has(lang)) return false;
    const obj = snap || langStates[lang];
    try {
      const json = JSON.stringify(obj);
      localStorage.setItem(langLsKey(lang), json);
      storageStatus.ls = true;
      storageStatus.bytes = json.length;
      storageStatus.savedAt = obj.updated || Date.now();
      return true;
    } catch (e) {
      storageStatus.ls = false;
      storageStatus.err = '本机存储写入失败';
      return false;
    }
  }

  let D = loadDevice();
  const langStates = { en: loadLangState('en'), ja: loadLangState('ja') };
  activeLang = ALLOWED_LANGS.has(D.lang) ? D.lang : 'en';
  let S = langStates[activeLang];

  function saveDevice(now) {
    if (saveDeviceTimer) { clearTimeout(saveDeviceTimer); saveDeviceTimer = null; }
    const doSave = () => {
      D.updated = Date.now();
      const snap = cloneObj(D);
      const ok = persistDeviceLS();
      IDB.put(snap, DEVICE_IDB_KEY).then(ok2 => { if (ok2) storageStatus.idb = true; });
      return ok;
    };
    if (now) return doSave();
    saveDeviceTimer = setTimeout(doSave, 180);
    return true;
  }

  function saveForLang(lang, now) {
    if (!ALLOWED_LANGS.has(lang)) return false;
    if (saveTimers[lang]) { clearTimeout(saveTimers[lang]); saveTimers[lang] = null; }
    const doSave = () => {
      const st = langStates[lang];
      st.rev = (st.rev || 0) + 1;
      st.updated = Date.now();
      const snap = cloneObj(st);
      const ok = persistLangLS(lang, snap);
      IDB.put(snap, langIdbKey(lang)).then(ok2 => {
        storageStatus.idb = ok2;
        if (!ok && !ok2) toast('保存失败：浏览器存储被禁用');
      });
      return ok;
    };
    if (now) return doSave();
    saveTimers[lang] = setTimeout(() => {
      saveTimers[lang] = null;
      doSave();
    }, 220);
    return true;
  }

  function save(now) {
    return saveForLang(activeLang, now);
  }

  async function hydrateDeviceFromIDB() {
    const fromIdb = await IDB.get(DEVICE_IDB_KEY);
    if (!fromIdb) return false;
    const cand = normalizeDevice(fromIdb);
    if (!cand) return false;
    if ((cand.updated || 0) > (D.updated || 0)) {
      D = cand;
      persistDeviceLS();
      return true;
    }
    return false;
  }

  async function hydrateFromIDB(lang) {
    const targetLang = lang || activeLang;
    if (!ALLOWED_LANGS.has(targetLang)) return false;
    const fromIdb = await IDB.get(langIdbKey(targetLang));
    storageStatus.idb = !!(await IDB.open());
    if (!fromIdb) return false;
    const cand = normalizeLangState(targetLang, fromIdb);
    if (!cand) return false;
    const cur = langStates[targetLang];
    const isNewer = (cand.rev || 0) > (cur.rev || 0) ||
      ((cand.rev || 0) === (cur.rev || 0) && (cand.updated || 0) > (cur.updated || 0));
    if (isNewer) {
      langStates[targetLang] = cand;
      if (activeLang === targetLang) S = cand;
      persistLangLS(targetLang, cand);
      return true;
    }
    return false;
  }

  // 多标签页同步：按存储键严格路由到所属语言或设备设置
  window.addEventListener('storage', e => {
    if (!e || !e.key || !e.newValue) return;
    if (e.key === DEVICE_LS_KEY) {
      try {
        const cand = normalizeDevice(JSON.parse(e.newValue));
        if (cand && (cand.updated || 0) > (D.updated || 0)) {
          D = cand;
          syncTheme();
          applySettingsUI();
        }
      } catch (err) { }
      return;
    }
    for (const lang of ALLOWED_LANGS) {
      if (e.key === langLsKey(lang)) {
        try {
          const cand = normalizeLangState(lang, JSON.parse(e.newValue));
          const cur = langStates[lang];
          if (cand && ((cand.rev || 0) > (cur.rev || 0) || (cand.updated || 0) > (cur.updated || 0))) {
            langStates[lang] = cand;
            if (activeLang === lang) {
              S = cand;
              buildDeckSet();
              syncDeckUI();
              if (curView === 'home') renderHome();
              else if (curView === 'list') renderList(false);
            }
          }
        } catch (err) { }
        return;
      }
    }
  });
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

  const markOf = id => S.marks[id] || 0;
  function setMark(id, val, targetLang) {
    const lang = targetLang || activeLang;
    const st = langStates[lang];
    if (!st) return;
    const v = val ? (+val) : 0;
    if (v === 0) delete st.marks[id]; else st.marks[id] = v;
    if (typeof syncMarkChanged === 'function') syncMarkChanged(id, v, lang);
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
    const pref = D.deskTod || 'auto';
    return pref === 'auto' ? computeDeskTod() : pref;
  }

  function resolveTheme() {
    const pref = D.theme || 'auto';
    if (pref === 'light' || pref === 'dark') return pref;
    const bg = D.bg || 'desk';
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
        if ((D.bg || 'desk') !== bg) return;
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
    D.bgBlur = bgBlur.valueAsNumber;
    D.bgShade = bgShade.valueAsNumber;
    saveDevice(true);
  });

  function syncTheme(forceBg) {
    const bg = D.bg || 'desk';
    const tod = activeDeskTod();
    const effTheme = resolveTheme();

    document.documentElement.dataset.theme = effTheme;
    document.documentElement.style.setProperty('--fs', (D.font || 22) + 'px');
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
      if ((D.theme || 'auto') === 'auto') {
        autoHint.textContent = bg === 'desk'
          ? `当前为自动模式：动态书桌「${TOD_LABEL[tod]}」已匹配${modeTxt}主题`
          : `当前为自动模式：已跟随系统外观（${modeTxt}）`;
      } else {
        autoHint.textContent = `当前已手动锁定为${modeTxt}主题`;
      }
    }
  }

  if (sysDarkMQ) {
    const onSysChange = () => { if ((D.theme || 'auto') === 'auto') syncTheme(); };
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

  function adaptUIForActiveLang() {
    const isJa = activeLang === 'ja';
    const langTxt = isJa ? '日语' : '英语';
    // 手动筛选标签按语言适配
    const kindChips = $('#chips-kind');
    if (kindChips && kindChips.dataset.lang !== activeLang) {
      kindChips.dataset.lang = activeLang;
      kindChips.innerHTML = isJa
        ? `<button class="chip active" data-kind="base">全部参考词</button>` +
          `<button class="chip" data-kind="homograph">同形异读</button>` +
          `<button class="chip" data-kind="trans">自他·复合</button>` +
          `<button class="chip" data-kind="poly">多义·易混</button>`
        : `<button class="chip active" data-kind="base">仅大纲词</button>` +
          `<button class="chip" data-kind="all">全部词（含派生）</button>` +
          `<button class="chip" data-kind="sense">仅熟词生义</button>` +
          `<button class="chip" data-kind="deriv">仅派生词</button>`;
      if (isJa && !['base', 'homograph', 'trans', 'poly'].includes(sel.kind)) sel.kind = 'base';
      if (!isJa && !['base', 'all', 'sense', 'deriv'].includes(sel.kind)) sel.kind = 'base';
    }
    // 词表筛选与搜索占位符
    const searchEl = $('#list-search');
    if (searchEl) {
      searchEl.placeholder = isJa ? '搜索汉字 / 假名 / 异体 / 中文释义' : '搜索单词 / 中文释义';
    }
    const filterChips = $('#chips-filter');
    if (filterChips && filterChips.dataset.lang !== activeLang) {
      filterChips.dataset.lang = activeLang;
      filterChips.innerHTML = isJa
        ? `<button class="chip active" data-filter="all">全部</button>` +
          `<button class="chip" data-filter="known">熟悉</button>` +
          `<button class="chip" data-filter="vague">认识</button>` +
          `<button class="chip" data-filter="unknown">困难</button>` +
          `<button class="chip" data-filter="fresh">未学</button>` +
          `<button class="chip" data-filter="weakReading">待补读音</button>` +
          `<button class="chip" data-filter="homograph">同形异读</button>` +
          `<button class="chip" data-filter="false_friend">易混·同形</button>` +
          `<button class="chip" data-filter="compound_verb">复合动词</button>` +
          `<button class="chip" data-filter="transitivity_pair">自他动词</button>` +
          `<button class="chip" data-filter="polysemous">多义词</button>`
        : `<button class="chip active" data-filter="all">大纲全部</button>` +
          `<button class="chip" data-filter="known">熟悉</button>` +
          `<button class="chip" data-filter="vague">认识</button>` +
          `<button class="chip" data-filter="unknown">困难</button>` +
          `<button class="chip" data-filter="fresh">未学</button>` +
          `<button class="chip" data-filter="sense">熟词生义</button>` +
          `<button class="chip" data-filter="deriv">拓展派生词</button>`;
      listState.filter = 'all';
    }
    // 导出选项文案
    if ($('#exp-opt-1-label')) $('#exp-opt-1-label').textContent = isJa ? '含构词与用法' : '含熟词生义';
    if ($('#exp-opt-2-label')) $('#exp-opt-2-label').textContent = isJa ? '含来源信息' : '含词形变化';
    // 设置页明确语言归属
    if ($('#sync-lang-label')) $('#sync-lang-label').textContent = `（${langTxt}）`;
    if ($('#btn-reset')) $('#btn-reset').textContent = `清空${langTxt}进度`;
    if ($('#ja-settings-block')) $('#ja-settings-block').hidden = !isJa;
  }

  function poolFor(kind, round) {
    const out = [];
    for (const i of deckSet) {
      const x = wordById(i);
      if (!x) continue;
      if (activeLang === 'ja') {
        const tags = x.tags || [];
        if (kind === 'homograph' && !tags.includes('homograph')) continue;
        if (kind === 'trans' && !tags.includes('transitivity_pair') && !tags.includes('compound_verb')) continue;
        if (kind === 'poly' && !tags.includes('polysemous') && !tags.includes('false_friend')) continue;
      } else {
        if (kind === 'base' && x.k !== 'b') continue;
        if (kind === 'deriv' && x.k !== 'd') continue;
        if (kind === 'sense' && !(x.k === 'b' && x.y)) continue;
      }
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
    const isJa = activeLang === 'ja';
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    set('st-known', c.known); set('st-vague', c.vague); set('st-unknown', c.unknown); set('st-fresh', c.fresh);
    set('home-done', c.marked); set('home-total', '/ ' + c.total);
    set('home-hero-label', isJa ? '已过完的参考词' : '已过完的大纲词');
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
    if (bonusCard) bonusCard.hidden = isJa || c.derivTotal === 0;
    const derivSwitch = document.querySelector('.painless-deriv-switch');
    if (derivSwitch) derivSwitch.hidden = isJa;
    if (document.body) document.body.dataset.lang = activeLang;
    if (activeLang === 'ja') loadJaAudioManifest();
    adaptUIForActiveLang();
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
    if (activeLang === 'ja') {
      if (ps.due) hintParts.push(`待巩固 ${ps.due} 词`);
      if (ps.fresh) hintParts.push(`未学 ${ps.fresh} 词`);
      const scopeTxt = S.settings.scope === 'cumulative' && curDeck !== 'jlpt-n5' ? '含前级复习' : '本级新增';
      hintParts.push(scopeTxt);
    } else {
      if (ps.due) hintParts.push(`待巩固大纲 ${ps.due} 词`);
      if (ps.fresh) hintParts.push(`未学大纲 ${ps.fresh} 词`);
      if (sel.painlessDeriv) hintParts.push('穿插关联派生词');
    }
    $('#start-hint').textContent = hintParts.length
      ? `${PMODE_LABEL[sel.pmode]} · ${hintParts.join(' · ')}`
      : '词条都过了一遍，随时可以继续轻松复习';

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
    const withDeriv = activeLang === 'en' && S.settings.painlessDeriv !== false;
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

  const labelOf = k => ({
    all: '全部词', base: activeLang === 'ja' ? '全部参考词' : '大纲词',
    deriv: '派生词', sense: '熟词生义',
    homograph: '同形异读', trans: '自他·复合', poly: '多义·易混'
  })[k] || '全部词';
  const labelOf2 = r => ({ fresh: '新词', weak: '认识+困难', vague: '认识', unknown: '困难', review: '重过' })[r] || r;

  function orderPool(arr, order) {
    const ids = arr.slice();
    if (order === 'seq') {
      ids.sort((a, b) => ((wordById(a) || {}).w || '').toLowerCase().localeCompare(((wordById(b) || {}).w || '').toLowerCase()));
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
      const basePool = orderPool(pool.filter(i => (wordById(i) || {}).k === 'b'), opt.order);
      const derivPool = orderPool(pool.filter(i => (wordById(i) || {}).k === 'd'), opt.order);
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
  let cardTrack = {
    i: -1, shownAt: 0, revealed: false, revealedAt: 0,
    readingRevealed: false, readingRevealedAt: 0,
    pausedMs: 0, pauseStartedAt: 0, audioPlays: 0, isListeningTask: false
  };
  const isPainless = () => !!(S.session && S.session.mode === 'painless');

  function pauseCardTimer(now) {
    if (!cardTrack.pauseStartedAt) cardTrack.pauseStartedAt = now || Date.now();
  }
  function resumeCardTimer(now) {
    if (cardTrack.pauseStartedAt) {
      const t = now || Date.now();
      cardTrack.pausedMs += Math.max(0, t - cardTrack.pauseStartedAt);
      cardTrack.pauseStartedAt = 0;
    }
  }
  function effectivePausedMs(track, now) {
    const t = now || Date.now();
    return (track.pausedMs || 0) + (track.pauseStartedAt ? Math.max(0, t - track.pauseStartedAt) : 0);
  }
  // 日语无痛隐式评分：读音揭示 ≠ 词义遗忘；展开构词/来源/播放音频暂停计时；听音题播放不扣分
  function inferJapanesePainlessRating(track, now) {
    const t = now || Date.now();
    const paused = effectivePausedMs(track, t);
    const effTotal = Math.min(Math.max(0, (t - (track.shownAt || t)) - paused), 20000);
    if (!track.revealed) {
      if (track.readingRevealed) {
        return { rating: effTotal < 4000 ? 3 : 2, weakReading: 1, weakMeaning: 0 };
      }
      return { rating: effTotal < 3500 ? 4 : 3, weakReading: 0, weakMeaning: 0 };
    }
    const afterBase = track.revealedAt || t;
    const effAfter = Math.min(Math.max(0, (t - afterBase) - Math.max(0, paused - (track.pausedBeforeReveal || 0))), 20000);
    if (effAfter < 2500 && effTotal < 5500) {
      return { rating: 3, weakReading: track.readingRevealed ? 1 : 0, weakMeaning: 0 };
    }
    if (effAfter < 7000) {
      return { rating: 2, weakReading: track.readingRevealed ? 1 : 0, weakMeaning: 0 };
    }
    return { rating: 1, weakReading: track.readingRevealed ? 1 : 0, weakMeaning: 1 };
  }
  function recordJaFsrsReview(i, outcome, now) {
    const prev = S.fsrs[i];
    const next = fsrsReview(prev, outcome.rating, now || Date.now());
    if (outcome.weakReading) next.weakReading = 1;
    else if (outcome.rating >= 3) delete next.weakReading;
    if (outcome.weakMeaning) next.weakMeaning = 1;
    else if (outcome.rating >= 3) delete next.weakMeaning;
    if (prev && prev.weakUsage && outcome.rating < 3) next.weakUsage = 1;
    S.fsrs[i] = next;
    const autoMark = fsrsToMark(next, outcome.rating);
    setMark(i, autoMark);
    return { card: next, mark: autoMark };
  }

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
    const x = wordById(i);
    if (!x) { go('home'); return; }
    const card = $('#card');
    closeCardMenu();
    if (window.VocabAudio) window.VocabAudio.stop();
    $('#card').classList.remove('revealed', 'swiping', 'dissolving');
    card.style.transform = '';
    card.style.opacity = '';
    document.getElementById('card-detail').hidden = true;

    cardTrack = {
      i, shownAt: Date.now(), revealed: false, revealedAt: 0,
      readingRevealed: false, readingRevealedAt: 0,
      pausedMs: 0, pauseStartedAt: 0, pausedBeforeReveal: 0,
      audioPlays: 0, isListeningTask: false
    };

    const total = s.ids.length;
    $('#study-bar').style.width = (s.pos / total * 100).toFixed(1) + '%';
    $('#study-count').textContent = (s.pos + 1) + ' / ' + total;
    $('#study-label').textContent = s.label || '';
    const rh = $('#reveal-hint');
    if (rh) rh.textContent = painless ? '轻点卡片看释义 · 左右滑动切换单词' : '轻点卡片 / 空格 显示释义';

    // 徽标
    const isJa = activeLang === 'ja';
    const badges = [];
    if (isJa) {
      if (x.level) badges.push(`<span class="badge">${esc(x.level.toUpperCase())}</span>`);
      if ((x.tags || []).includes('homograph')) badges.push('<span class="badge rare">同形异读</span>');
      if ((x.tags || []).includes('false_friend')) badges.push('<span class="badge rare">日中异义</span>');
      if (x.trans === 'vi') badges.push('<span class="badge">自动词</span>');
      else if (x.trans === 'vt') badges.push('<span class="badge">他动词</span>');
      else if (x.trans === 'vivt') badges.push('<span class="badge">自他两用</span>');
    } else {
      if (x.k === 'd') badges.push('<span class="badge deriv">派生·词形</span>');
      if (x.y) badges.push('<span class="badge rare">含熟词生义</span>');
    }
    const m = markOf(i);
    if (m) {
      const cls = MARK_CLS[m] ? ' st-' + MARK_CLS[m] : '';
      badges.push(`<span class="badge${cls}">${painless ? MARK[m] : '上次：' + MARK[m]}</span>`);
    } else if (painless) {
      badges.push('<span class="badge">新词</span>');
    }
    $('#card-badges').innerHTML = badges.join('');
    // 考试标签（仅英语显示）
    const etEl = $('#card-exam');
    if (etEl) etEl.innerHTML = isJa ? '' : examTagsHTML(x);

    $('#card-word').textContent = x.w;
    if (isJa) {
      const pureKana = !hasKanji(x.w) || x.w === x.r;
      const showReadingInitially = !pureKana && (
        D.jaReadingMode === 'always' || (D.jaReadingMode === 'auto' && !m)
      );
      const readingEl = $('#card-reading');
      if (readingEl) {
        readingEl.textContent = x.r || '';
        readingEl.hidden = pureKana || !showReadingInitially;
      }
      const ctxEl = $('#card-context');
      if (ctxEl) {
        const ctx = jaContextOf(x);
        ctxEl.innerHTML = ctx ? highlightJaContext(ctx, x.w) : '';
        ctxEl.hidden = !ctx;
      }
      const jaTools = $('#card-ja-tools');
      if (jaTools) jaTools.hidden = false;
      const readBtn = $('#btn-ja-reading');
      if (readBtn) {
        readBtn.hidden = pureKana;
        readBtn.textContent = showReadingInitially ? '隐藏读音' : '看读音';
        readBtn.classList.toggle('active', showReadingInitially);
      }
      const audioNote = $('#card-audio-note');
      if (audioNote) { audioNote.textContent = ''; audioNote.hidden = true; }
      $('#card-phon').textContent = '';
      if (rh) rh.textContent = painless ? '先看语境或点「看读音」· 轻点展开释义' : '轻点卡片 / 空格 显示释义';
    } else {
      if ($('#card-reading')) $('#card-reading').hidden = true;
      if ($('#card-context')) $('#card-context').hidden = true;
      if ($('#card-ja-tools')) $('#card-ja-tools').hidden = true;
      if ($('#card-audio-note')) $('#card-audio-note').hidden = true;
      $('#card-phon').textContent = D.phon ? (x.p || '') : '';
    }
    $('#card-detail').innerHTML = isJa ? detailHTMLJa(x) : detailHTML(x);
    if (D.hideEx) card.classList.add('hide-ex'); else card.classList.remove('hide-ex');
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
      cardTrack.pausedBeforeReveal = effectivePausedMs(cardTrack, cardTrack.revealedAt);
    }
    if (D.autoSpeak) speak(currentWord());
    if (activeLang === 'ja' && D.jaSpeakExample) {
      const cw = currentWord();
      const ex0 = cw && cw.s && cw.s[0] && cw.s[0].e && cw.s[0].e[0];
      if (ex0) speakExample(ex0);
    }
  }

  function currentWord() {
    const s = S.session;
    return s ? wordById(s.ids[s.pos]) : null;
  }

  function painlessNext() {
    const s = S.session;
    if (!s || s.pos >= s.ids.length) return;
    s.visited = s.visited || {};
    const i = s.ids[s.pos];
    if (!s.visited[s.pos]) {
      const now = Date.now();
      let rating, res;
      if (activeLang === 'ja') {
        const out = inferJapanesePainlessRating(cardTrack, now);
        rating = out.rating;
        res = recordJaFsrsReview(i, out, now);
      } else {
        const dwellMs = now - (cardTrack.shownAt || now);
        const afterRevealMs = cardTrack.revealed ? (now - (cardTrack.revealedAt || now)) : 0;
        rating = inferPainlessRating(dwellMs, cardTrack.revealed, afterRevealMs);
        res = recordFsrsReview(i, rating, now);
      }
      const prev = markOf(i);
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
    const uw = wordById(r.i);
    toast('已撤销：' + (uw ? uw.w : r.i));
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
    if ($('#master-word')) $('#master-word').textContent = (wordById(masterPendingIdx) || {}).w || '';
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
    toast('已将「' + ((wordById(i) || {}).w || i) + '」标为熟识，后续不再复习');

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
    const x = wordById(curveIdx);
    if (!x) return;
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
    pauseCardTimer();
    const modal = $('#curve-modal');
    if (modal) { modal.classList.add('show'); modal.setAttribute('aria-hidden', 'false'); }
  }
  function closeCurveModal() {
    curveIdx = -1;
    resumeCardTimer();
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
    langStates[activeLang].fsrs[curveIdx] = {
      s, d, due, last: now, reps,
      lapses: (prev && prev.lapses) || (newMark === 3 ? 1 : 0),
      st: newMark === 3 ? 3 : 2,
      mute: 0,
      calibrated: 1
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
      const x = wordById(curveIdx);
      if (x) {
        const badges = [];
        if (x.k === 'd') badges.push('<span class="badge deriv">派生·词形</span>');
        if (x.y) badges.push('<span class="badge rare">含熟词生义</span>');
        badges.push(`<span class="badge st-${MARK_CLS[newMark]}">${MARK[newMark]}</span>`);
        if ($('#card-badges')) $('#card-badges').innerHTML = badges.join('');
      }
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

  // 卡片内「看读音」与「听发音」按钮（绝不误触翻开释义）
  if ($('#btn-ja-reading')) {
    $('#btn-ja-reading').addEventListener('click', e => {
      e.stopPropagation();
      const x = currentWord();
      if (!x) return;
      const rEl = $('#card-reading');
      if (!rEl) return;
      const willShow = rEl.hidden;
      rEl.hidden = !willShow;
      e.currentTarget.textContent = willShow ? '隐藏读音' : '看读音';
      e.currentTarget.classList.toggle('active', willShow);
      if (willShow && !cardTrack.readingRevealed) {
        cardTrack.readingRevealed = true;
        cardTrack.readingRevealedAt = Date.now();
      }
    });
  }
  if ($('#btn-ja-speak')) {
    $('#btn-ja-speak').addEventListener('click', e => {
      e.stopPropagation();
      speak(currentWord());
    });
  }
  // 卡片内例句朗读 & 跳转自他动词对照
  document.addEventListener('click', e => {
    const exBtn = e.target.closest('.btn-ex-speak');
    if (exBtn) {
      e.stopPropagation();
      speakExample({ jaRead: exBtn.dataset.read, ja: exBtn.dataset.read, tatoebaId: exBtn.dataset.exid });
      return;
    }
    const pairBtn = e.target.closest('#card-detail .ja-pair-btn');
    if (pairBtn && pairBtn.dataset.id !== undefined) {
      e.stopPropagation();
      openWord(+pairBtn.dataset.id);
    }
  });

  // 展开构词/自他/来源折叠区时暂停停留计时，避免阅读扩展资料导致误判遗忘
  document.addEventListener('toggle', e => {
    const det = e.target;
    if (!det || !det.matches || !det.matches('#card-detail details.ja-fold')) return;
    if (det.open) {
      pauseCardTimer();
    } else if (!document.querySelector('#card-detail details.ja-fold[open]')) {
      resumeCardTimer();
    }
  }, true);

  $('#card').addEventListener('click', e => {
    if (justSwiped) return;
    if (e.target.closest('button, summary, details, #card-menu-wrap, #card-ja-tools')) return;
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

  /* ---------------- 日语读音、振假名与语境卡片渲染 ---------------- */
  const KANJI_RE = /[\u4e00-\u9fff\u3400-\u4dbf々]/;
  const hasKanji = s => KANJI_RE.test(String(s || ''));
  function renderRubyHTML(raw) {
    const str = String(raw || '');
    const re = /\{([^{}|]+)\|([^{}|]+)\}/g;
    let out = '';
    let last = 0;
    let m;
    while ((m = re.exec(str)) !== null) {
      out += esc(str.slice(last, m.index));
      out += `<ruby>${esc(m[1])}<rt>${esc(m[2])}</rt></ruby>`;
      last = m.index + m[0].length;
    }
    out += esc(str.slice(last));
    return out;
  }
  function jaContextOf(x) {
    if (!x || !Array.isArray(x.s) || !x.s.length) return '';
    const s0 = x.s[0];
    if (Array.isArray(s0.col) && s0.col.length) return s0.col[0];
    if (Array.isArray(s0.e) && s0.e.length && s0.e[0].ja) return s0.e[0].ja;
    return '';
  }
  function highlightJaContext(ctx, word) {
    const c = String(ctx || '');
    const w = String(word || '');
    if (!w) return esc(c);
    const idx = c.indexOf(w);
    if (idx < 0) return esc(c);
    return esc(c.slice(0, idx)) + `<mark>${esc(w)}</mark>` + esc(c.slice(idx + w.length));
  }
  const MORPH_TYPE_LABEL = {
    kanji: '汉字构词', affix: '接头 / 接尾词', compound: '复合动词',
    transitivity: '自他对照', loanword: '外来语', onomatopoeia: '拟声拟态',
    false_friend: '日中同形辨析', usage: '用法提示'
  };
  function jaExampleHTML(e, showRuby) {
    const text = (showRuby && e.ruby) ? renderRubyHTML(e.ruby) : esc(e.ja || '');
    const readAttr = esc(e.jaRead || e.ja || '');
    const idAttr = esc(e.tatoebaId || '');
    return `<div class="ex"><div class="ja-ex-row"><div class="ja-ex-text">` +
      `<div class="ja-ex-ja">${text}</div>` +
      `<div class="zh">${esc(e.zh || '')}</div>` +
      `</div><button type="button" class="btn-ex-speak" data-read="${readAttr}" data-exid="${idAttr}" title="朗读例句">听例句</button></div></div>`;
  }
  function detailHTMLJa(x) {
    const out = [];
    const showRuby = D.jaReadingMode !== 'hide';
    const meta = [];
    if (x.level) meta.push(`<span class="ja-meta-pill accent">${esc(x.level.toUpperCase())} 参考</span>`);
    if (x.pos) meta.push(`<span class="ja-meta-pill">${esc(x.pos)}</span>`);
    if (x.conj) meta.push(`<span class="ja-meta-pill">${esc(x.conj)}</span>`);
    if (x.trans === 'vi') meta.push('<span class="ja-meta-pill">自动词</span>');
    else if (x.trans === 'vt') meta.push('<span class="ja-meta-pill">他动词</span>');
    else if (x.trans === 'vivt') meta.push('<span class="ja-meta-pill">自他两用</span>');
    const tags = Array.isArray(x.tags) ? x.tags : [];
    const sensesArr = Array.isArray(x.s) ? x.s : [];
    if (tags.includes('compound_verb')) meta.push('<span class="ja-meta-pill">复合动词</span>');
    if (tags.includes('transitivity_pair')) meta.push('<span class="ja-meta-pill">自他对照</span>');
    if (tags.includes('false_friend')) meta.push('<span class="ja-meta-pill warn">日中同形异义</span>');
    if (tags.includes('onomatopoeia')) meta.push('<span class="ja-meta-pill">拟声拟态</span>');
    if (tags.includes('formal')) meta.push('<span class="ja-meta-pill">书面语</span>');
    if (tags.includes('spoken')) meta.push('<span class="ja-meta-pill">口语</span>');
    if (tags.includes('polysemous') || sensesArr.length >= 2) meta.push('<span class="ja-meta-pill">多义词</span>');
    if (meta.length) out.push(`<div class="ja-head-meta">${meta.join('')}</div>`);
    if (Array.isArray(x.alt) && x.alt.length) {
      out.push(`<div class="ja-alt-line">常用异体：${esc(x.alt.join(' / '))}</div>`);
    }
    if (x.m) out.push(`<div class="ja-core-meaning">${esc(x.m)}</div>`);
    if (x.note) {
      out.push(`<div class="ja-note-box">${esc(x.note)}</div>`);
    }

    const senses = Array.isArray(x.s) ? x.s : [];
    if (senses.length) {
      const renderSense = (s, idx) => {
        let h = `<div class="sense${idx > 0 ? ' neutral' : ''}">`;
        h += `<div class="sense-head">${s.p ? `<span class="pos">${esc(s.p)}</span>` : ''}<span class="sense-cn">${esc(s.c || '')}</span></div>`;
        if (Array.isArray(s.col) && s.col.length) {
          h += `<div class="ja-col-row">${s.col.map(c => `<span class="ja-col-chip">${esc(c)}</span>`).join('')}</div>`;
        }
        if (Array.isArray(s.e) && s.e.length) {
          h += s.e.slice(0, 2).map(e => jaExampleHTML(e, showRuby)).join('');
        }
        h += '</div>';
        return h;
      };
      out.push(renderSense(senses[0], 0));
      if (senses.length > 1) {
        out.push(`<details class="ja-fold" data-fold="senses"><summary>其他义项（${senses.length - 1}）</summary><div class="ja-fold-body">${senses.slice(1).map((s, idx) => renderSense(s, idx + 1)).join('')}</div></details>`);
      }
    }

    if (x.pair && x.pair.w) {
      const pairIds = findWords(x.pair.w).filter(pid => {
        const pw = wordById(pid);
        return pw && pw.r === x.pair.r;
      });
      const trLabel = x.pair.trans === 'vi' ? '自动词' : '他动词';
      out.push(`<details class="ja-fold" data-fold="pair"><summary>自他动词对照</summary><div class="ja-fold-body">` +
        `<div>对应${trLabel}：<b>${esc(x.pair.w)}（${esc(x.pair.r)}）</b>　${esc(x.pair.m || '')}</div>` +
        (pairIds.length ? `<button type="button" class="ja-pair-btn rel-link" data-id="${pairIds[0]}">查看「${esc(x.pair.w)}」</button>` : '') +
        `</div></details>`);
    }

    if (x.morph || x.note) {
      const mType = (x.morph && MORPH_TYPE_LABEL[x.morph.type]) || '用法提示';
      const parts = (x.morph && Array.isArray(x.morph.parts)) ? x.morph.parts : [];
      out.push(`<details class="ja-fold" data-fold="morph"><summary>构词与用法 · ${esc(mType)}</summary><div class="ja-fold-body">` +
        (parts.length ? `<div class="ja-parts">${parts.map(p => `<span class="ja-part">${esc(p)}</span>`).join('')}</div>` : '') +
        (x.morph && x.morph.summary ? `<div>${esc(x.morph.summary)}</div>` : '') +
        (x.note ? `<div class="ja-note-box">${esc(x.note)}</div>` : '') +
        `</div></details>`);
    }

    const src = x.source || {};
    const statusMap = { reviewed: '已校对', 'wiktionary-verified': '词典核验', draft: '待校对', machine: '待人工审校' };
    const wordAud = (window.VocabAudio && typeof window.VocabAudio.getWordAudioMeta === 'function')
      ? window.VocabAudio.getWordAudioMeta(x, 'ja')
      : null;
    const audLine = wordAud && wordAud.kind === 'human'
      ? `<br>词音：真人录音（${esc(wordAud.author || 'Tofugu / WaniKani')}，${esc(wordAud.license || 'CC BY-SA 4.0')}）`
      : '';
    out.push(`<details class="ja-fold" data-fold="source"><summary>数据来源与许可</summary><div class="ja-fold-body">` +
      `词条：${esc(src.headword || '—')}　释义：${esc(src.gloss || '—')}　例句：${esc(src.example || '—')}<br>` +
      (x.jmdictId ? `词典参考编号：${esc(x.jmdictId)}　` : '') +
      `许可：${esc(x.license || 'CC BY-SA 4.0')}　状态：${esc(statusMap[x.reviewStatus] || x.reviewStatus || '待校对')}` +
      audLine +
      `</div></details>`);

    return out.join('');
  }

  /* ---------------- 释义渲染 ---------------- */
  function detailHTML(x) {
    const out = [];
    // 大纲释义（大纲词）
    if (x.k === 'b' && x.m) {
      out.push(`<div class="outline"><b>大纲释义</b>　${esc(x.m)}</div>`);
    } else if (x.k === 'd' && x.m) {
      out.push(`<div class="outline"><b>词典释义</b>　${esc(x.m)}</div>`);
    }

    if (D.hideEx) {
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

  /* ---------------- 发音（委托 VocabAudio 多语言模块，支持核验录音与严格语言回退） ---------------- */
  function populateJaVoices() {
    const selEl = $('#set-ja-voice');
    if (!selEl) return;
    const list = window.VocabAudio ? window.VocabAudio.getVoices('ja') : [];
    const cur = D.jaVoiceName || '';
    const opts = ['<option value="">自动选择本地日语声音</option>'];
    for (const v of list) {
      const tag = v.localService === false ? '（在线）' : '（本地）';
      const selected = v.name === cur ? ' selected' : '';
      opts.push(`<option value="${esc(v.name)}"${selected}>${esc(v.name)} ${tag}</option>`);
    }
    selEl.innerHTML = opts.join('');
    selEl.value = list.some(v => v.name === cur) ? cur : '';
  }
  if (window.VocabAudio) {
    window.VocabAudio.onVoicesChanged(populateJaVoices);
  }

  function setAudioNote(res) {
    const el = $('#card-audio-note');
    if (!el || activeLang !== 'ja') return;
    if (!res || res.source === 'empty') { el.hidden = true; return; }
    if (res.ok) {
      el.textContent = res.label ? `当前发音：${res.label}` : '';
      el.hidden = !el.textContent;
    } else {
      el.textContent = res.message || '未检测到日语语音，请参考假名读音';
      el.hidden = false;
    }
  }

  function speakExample(exObj) {
    if (!exObj) return;
    cardTrack.audioPlays = (cardTrack.audioPlays || 0) + 1;
    pauseCardTimer();
    const onEnd = () => resumeCardTimer();
    if (window.VocabAudio) {
      const res = window.VocabAudio.speakExample(exObj, activeLang, {
        voiceName: D.jaVoiceName,
        allowOnlineVoice: !!D.jaAllowOnlineVoice,
        onEnd
      });
      setAudioNote(res);
      if (!res.ok) { resumeCardTimer(); if (res.message) toast(res.message); }
      return res;
    }
    resumeCardTimer();
    const text = exObj.jaRead || exObj.ja || '';
    if (!text || !window.speechSynthesis) return null;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = activeLang === 'ja' ? 'ja-JP' : 'en-US';
    u.rate = 0.92;
    try { speechSynthesis.cancel(); speechSynthesis.speak(u); } catch (e) { }
    return { ok: true, source: 'local', text };
  }

  function speak(x) {
    if (!x) return;
    cardTrack.audioPlays = (cardTrack.audioPlays || 0) + 1;
    pauseCardTimer();
    const onEnd = () => resumeCardTimer();
    if (window.VocabAudio) {
      const res = window.VocabAudio.speakWord(x, activeLang, {
        voiceName: D.jaVoiceName,
        allowOnlineVoice: !!D.jaAllowOnlineVoice,
        onEnd
      });
      setAudioNote(res);
      if (!res.ok) { resumeCardTimer(); if (res.message) toast(res.message); }
      return res;
    }
    resumeCardTimer();
    if (!window.speechSynthesis) { toast('这台设备不支持朗读'); return null; }
    const text = activeLang === 'ja' ? (x.r || x.w) : x.w.replace(/-/g, ' ');
    const u = new SpeechSynthesisUtterance(text);
    u.lang = activeLang === 'ja' ? 'ja-JP' : 'en-US';
    u.rate = 0.92;
    try { speechSynthesis.cancel(); speechSynthesis.speak(u); } catch (e) { }
    return { ok: true, source: 'local', text };
  }

  /* ---------------- 词表 ---------------- */
  const listState = { filter: 'all', q: '', shown: 80 };
  let listRows = [];

  // 片假名 -> 平假名归一化，便于日语假名检索互通
  function normalizeKana(str) {
    return String(str || '').toLowerCase().replace(/[\u30a1-\u30f6]/g, ch =>
      String.fromCharCode(ch.charCodeAt(0) - 0x60)
    );
  }

  function renderList(reset) {
    if (reset) { listState.shown = 80; }
    const isJa = activeLang === 'ja';
    const q = listState.q.trim().toLowerCase();
    const qKana = isJa ? normalizeKana(q) : '';
    let arr = [];
    const sourceSet = (!isJa && listState.filter === 'deriv') ? derivSet : (q || isJa ? deckSet : baseSet);
    for (const i of sourceSet) {
      const x = wordById(i);
      if (!x) continue;
      const m = markOf(i);
      const tags = x.tags || [];
      if (listState.filter === 'known' && m !== 1) continue;
      if (listState.filter === 'vague' && m !== 2) continue;
      if (listState.filter === 'unknown' && m !== 3) continue;
      if (listState.filter === 'fresh' && m !== 0) continue;
      if (listState.filter === 'sense' && !x.y) continue;
      if (listState.filter === 'weakReading' && !(S.fsrs[i] && S.fsrs[i].weakReading === 1)) continue;
      if (listState.filter === 'homograph' && !tags.includes('homograph')) continue;
      if (listState.filter === 'false_friend' && !tags.includes('false_friend')) continue;
      if (listState.filter === 'compound_verb' && !tags.includes('compound_verb')) continue;
      if (listState.filter === 'transitivity_pair' && !tags.includes('transitivity_pair')) continue;
      if (listState.filter === 'polysemous' && !tags.includes('polysemous') && !(Array.isArray(x.s) && x.s.length >= 2)) continue;
      if (listState.filter === 'trans' && !tags.includes('transitivity_pair') && !tags.includes('compound_verb')) continue;
      if (q) {
        const hayParts = [x.w, x.r || '', x.m || '', Array.isArray(x.alt) ? x.alt.join(' ') : ''];
        if (isJa && Array.isArray(x.s)) for (const s of x.s) { if (s.c) hayParts.push(s.c); }
        const hay = hayParts.join(' ').toLowerCase();
        if (!hay.includes(q) && (!isJa || !normalizeKana(hay).includes(qKana))) continue;
      }
      arr.push(i);
    }
    arr.sort((a, b) => {
      const wa = wordById(a) || {};
      const wb = wordById(b) || {};
      const ka = isJa ? (wa.r || wa.w || '') : (wa.w || '').toLowerCase();
      const kb = isJa ? (wb.r || wb.w || '') : (wb.w || '').toLowerCase();
      return ka.localeCompare(kb, isJa ? 'ja' : 'en');
    });
    listRows = arr;
    $('#list-info').innerHTML = `<span>共 ${arr.length} 个${arr.length > listState.shown ? '（显示前 ' + listState.shown + '）' : ''}</span>` +
      (arr.length ? `<button class="mini" id="list-train">过这一批 →</button>` : '');
    const slice = arr.slice(0, listState.shown);
    $('#list-body').innerHTML = slice.map(i => liHTML(i)).join('') || '<div class="hint" style="padding:24px 0;text-align:center">没有匹配的词</div>';
    $('#btn-more').hidden = arr.length <= listState.shown;
  }

  function liHTML(i) {
    const x = wordById(i), m = markOf(i);
    if (!x) return '';
    if (activeLang === 'ja') {
      const showR = x.r && x.r !== x.w;
      const lvl = (x.level || '').toUpperCase();
      return `<div class="li" data-i="${i}">
      <span class="dot ${m ? MARK_CLS[m] : ''}"></span>
      <div class="li-main">
        <div class="li-w ja-font">${esc(x.w)}${showR ? `<span class="li-r">${esc(x.r)}</span>` : ''}${lvl ? `<em>${esc(lvl)}</em>` : ''}${(x.tags || []).includes('homograph') ? '<em style="color:var(--warn)">异读</em>' : ''}</div>
        <div class="li-m">${esc(x.m || '')}</div>
      </div>
      <div class="li-act">
        <button data-m="1" class="${m === 1 ? 'on known' : ''}" title="熟悉">熟</button>
        <button data-m="2" class="${m === 2 ? 'on vague' : ''}" title="认识">认</button>
        <button data-m="3" class="${m === 3 ? 'on unknown' : ''}" title="困难">难</button>
      </div>
    </div>`;
    }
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
    const x = wordById(i);
    if (!x) return;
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
        const mw = wordById(+modalEl.dataset.i);
        toast(MARK[m] + '：' + (mw ? mw.w : ''));
      });
      modalEl.querySelector('.modal-body').addEventListener('click', ev => {
        const t = ev.target.closest('.rel-link');
        if (t) {
          ev.stopPropagation();
          if (t.dataset.id !== undefined) { openWord(+t.dataset.id); return; }
          const w = t.dataset.w;
          const idx = findWord(w);
          if (idx >= 0) openWord(idx);
        }
      });
    }
    // 收起键盘，避免弹层被输入法遮住
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    modalEl.dataset.i = i;
    const isJa = activeLang === 'ja';
    modalEl.querySelector('.modal-word').textContent = x.w;
    modalEl.querySelector('.modal-phon').textContent = isJa
      ? (x.r && x.r !== x.w ? x.r : '')
      : (x.p || '');
    const mx = modalEl.querySelector('.modal-exam');
    if (mx) mx.innerHTML = isJa ? '' : examTagsHTML(x);
    modalEl.querySelector('.modal-body').innerHTML = isJa ? detailHTMLJa(x) : detailHTML(x);
    const m = markOf(i);
    modalEl.querySelectorAll('.modal-foot .mark').forEach(b => b.classList.toggle('on', +b.dataset.m === m));
    modalEl.classList.add('show');
  }
  function closeWord() {
    if (window.VocabAudio) window.VocabAudio.stop();
    if (modalEl) modalEl.classList.remove('show');
  }

  function initIndex() { rebuildIndex(); }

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
    const isJa = activeLang === 'ja';
    const ids = exportList(set).sort((a, b) => {
      const wa = wordById(a) || {}, wb = wordById(b) || {};
      return isJa
        ? (wa.r || wa.w || '').localeCompare(wb.r || wb.w || '', 'ja')
        : (wa.w || '').toLowerCase().localeCompare((wb.w || '').toLowerCase());
    });
    const name = { weak: '认识+困难', unknown: '困难', vague: '认识', known: '熟悉', marked: '已标记' }[set];
    const d = new Date();
    const date = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    if (!ids.length) return '';

    if (isJa) {
      const withMorph = opt.rare !== false;
      const withSrc = opt.form !== false;
      if (fmt === 'word') return ids.map(i => {
        const x = wordById(i) || {};
        return x.r && x.r !== x.w ? `${x.w}（${x.r}）` : (x.w || '');
      }).join('\n');
      if (fmt === 'csv') {
        const q = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
        const rows = ['表记,读音,级别,标记,词性,释义,例句,来源'];
        for (const i of ids) {
          const x = wordById(i);
          if (!x) continue;
          const exs = [];
          for (const s of (x.s || [])) {
            for (const e of (s.e || [])) { if (e.ja && e.zh) exs.push(`${e.ja} || ${e.zh}`); }
          }
          const src = withSrc ? `${(x.source && x.source.headword) || ''} / ${x.license || ''}` : '';
          rows.push([x.w, x.r || '', (x.level || '').toUpperCase(), MARK[markOf(i)], x.pos || '', x.m || '', exs.slice(0, 2).join(' / '), src].map(q).join(','));
        }
        return '\ufeff' + rows.join('\n');
      }
      const dkName = (deckOf(curDeck) || {}).name || 'JLPT';
      const lines = [`# 日语参考词汇（${dkName}）· ${name}（${ids.length} 词）  ${date}`, ''];
      let n = 0;
      for (const i of ids) {
        const x = wordById(i);
        if (!x) continue;
        n++;
        lines.push(`${n}. ${x.w}${x.r && x.r !== x.w ? '（' + x.r + '）' : ''}  [${(x.level || '').toUpperCase()}]`);
        if (fmt === 'brief') {
          lines.push(`   ${x.pos ? x.pos + ' · ' : ''}${x.m || ''}`);
          lines.push('');
          continue;
        }
        lines.push(`   ${x.pos ? x.pos + ' · ' : ''}${x.m || ''}`);
        for (const s of (x.s || [])) {
          lines.push(`   - ${s.c}`);
          for (const e of (s.e || []).slice(0, 1)) {
            lines.push(`     ${e.ja}`);
            lines.push(`     ${e.zh}`);
          }
        }
        if (withMorph && x.morph && x.morph.summary) {
          lines.push(`   构词/用法：${x.morph.summary}`);
        }
        if (withSrc) {
          lines.push(`   来源：${(x.source && x.source.headword) || 'curated'} · ${x.license || 'CC BY-SA 4.0'}`);
        }
        lines.push('');
      }
      return lines.join('\n').trim() + '\n';
    }

    const withRare = opt.rare !== false;
    const withForm = opt.form !== false;

    if (fmt === 'word') return ids.map(i => (wordById(i) || {}).w || '').join('\n');

    const isRare = s => s.g === 1;
    const sensesOf = x => (x.s || []).filter(s => withRare || !isRare(s));

    if (fmt === 'csv') {
      const q = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
      const rows = ['单词,音标,标记,类型,释义,熟词生义,词形变化,例句'];
      for (const i of ids) {
        const x = wordById(i);
        if (!x) continue;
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
      const x = wordById(i);
      if (!x) continue;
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
    a.download = activeLang === 'ja'
      ? `日语词汇_${curDeck}_${name}_${stamp}.${ext}`
      : `考研词汇_${name}_${stamp}.${ext}`;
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
    const langTxt = activeLang === 'ja' ? '日语' : '英语';
    $('#data-info').innerHTML = activeLang === 'ja'
      ? `当前语言：<b>${langTxt}</b> · 参考词条 ${c.total} 词<br>` +
        `已学 <b>${c.marked}</b> 词 · 最近保存：${S.updated ? new Date(S.updated).toLocaleTimeString() : '—'}`
      : `当前语言：<b>${langTxt}</b> · 必备大纲 ${c.total} 词 · 拓展派生 ${c.derivTotal} 词<br>` +
        `已学大纲 <b>${c.marked}</b> 词 · 额外过完派生 <b>${c.derivMarked}</b> 词 · 最近保存：${S.updated ? new Date(S.updated).toLocaleTimeString() : '—'}`;
    syncLoadInputs();
    syncPaint();
    davPaint();
  }
  $('#set-phon').addEventListener('change', e => { D.phon = e.target.checked; saveDevice(true); if (curView === 'study') renderCard(); });
  $('#set-auto-speak').addEventListener('change', e => { D.autoSpeak = e.target.checked; saveDevice(true); });
  $('#set-hide-ex').addEventListener('change', e => { D.hideEx = e.target.checked; saveDevice(true); });
  $('#set-hide-known').addEventListener('change', e => { S.settings.skipKnown = e.target.checked; save(true); syncSettingsChanged(); renderHome(); });
  $('#set-font').addEventListener('input', e => { D.font = +e.target.value; syncTheme(); saveDevice(); });
  $('#set-theme').addEventListener('change', e => { D.theme = e.target.value; syncTheme(); saveDevice(true); });
  $('#chips-bg').addEventListener('click', e => {
    const b = e.target.closest('.chip');
    if (!b) return;
    D.bg = b.dataset.bg;
    applySettingsUI();
    syncTheme(true);
    saveDevice(true);
  });
  $('#set-desk-tod').addEventListener('change', e => {
    D.deskTod = e.target.value;
    syncTheme();
    saveDevice(true);
  });
  $('#btn-bg-refresh').addEventListener('click', () => {
    if (D.bg === 'bing') bingIdx = (bingIdx + 1) % 8;
    else bgSeed = Date.now() + Math.floor(Math.random() * 10000);
    syncTheme(true);
    toast('正在切换壁纸…');
  });

  function buildLanguageBackup(lang) {
    if (!ALLOWED_LANGS.has(lang)) throw new Error('未知语言');
    const st = langStates[lang];
    return {
      v: SCHEMA,
      lang,
      registryVersion: st.registryVersion || REGISTRY_VERSION,
      exportedAt: Date.now(),
      marks: cloneObj(st.marks),
      fsrs: cloneObj(st.fsrs),
      settings: cloneObj(st.settings),
      pendingReview: cloneObj(st.pendingReview || { ambiguous: [], invalid: [], legacySession: null }),
      resetGen: st.resetGen || 0
    };
  }

  async function restoreLanguageBackup(expectedLang, rawObj, opts) {
    opts = opts || {};
    if (!ALLOWED_LANGS.has(expectedLang)) return { ok: false, error: '未知语言' };
    if (!rawObj || typeof rawObj !== 'object') return { ok: false, error: '文件格式不对' };

    // 显式拒绝缺失 lang 的 v3 数据
    if (rawObj.v >= 3 && !ALLOWED_LANGS.has(rawObj.lang)) {
      return { ok: false, error: '备份缺少语言标识，已拒绝导入' };
    }
    // 严格拒绝错误语言备份（即使改过文件名）
    if (rawObj.lang && rawObj.lang !== expectedLang) {
      return { ok: false, error: `语言不匹配：当前为 ${expectedLang}，文件为 ${rawObj.lang}` };
    }
    // 旧版 v2 英语备份仅允许走英语安全迁移
    if (!rawObj.lang && rawObj.v === 2) {
      if (expectedLang !== 'en') return { ok: false, error: '旧版备份仅支持导入英语进度' };
      return migrateLegacyV2({ backupPayload: rawObj, map: opts.map, mergeIntoCurrent: true });
    }
    if (!rawObj.marks || typeof rawObj.marks !== 'object') {
      return { ok: false, error: '备份缺少学习标记' };
    }
    // 校验所有数字键合法
    for (const k of Object.keys(rawObj.marks)) {
      if (!/^\d+$/.test(k)) return { ok: false, error: '备份包含非法词条编号: ' + k };
      const v = rawObj.marks[k];
      if (v !== 1 && v !== 2 && v !== 3) return { ok: false, error: '备份包含非法标记值' };
    }
    if (rawObj.settings && rawObj.settings.deck) {
      const dk = deckOf(rawObj.settings.deck);
      if (dk && (dk.lang || 'en') !== expectedLang) {
        return { ok: false, error: '备份中的词库不属于目标语言' };
      }
    }

    const prevSnap = cloneObj(langStates[expectedLang]);
    try {
      const next = normalizeLangState(expectedLang, {
        v: SCHEMA,
        lang: expectedLang,
        registryVersion: rawObj.registryVersion || REGISTRY_VERSION,
        marks: rawObj.marks,
        fsrs: rawObj.fsrs && typeof rawObj.fsrs === 'object' ? rawObj.fsrs : {},
        session: opts.keepSession ? prevSnap.session : (rawObj.session || null),
        settings: Object.assign({}, LANG_SETTINGS_DEF(expectedLang), rawObj.settings || {}),
        pendingReview: rawObj.pendingReview || { ambiguous: [], invalid: [], legacySession: null },
        rev: (prevSnap.rev || 0) + 1,
        resetGen: Math.max(prevSnap.resetGen || 0, rawObj.resetGen || 0),
        updated: Date.now()
      });
      if (!next) throw new Error('格式校验失败');
      if (!persistLangLS(expectedLang, next)) throw new Error('本机存储写入失败');
      langStates[expectedLang] = next;
      IDB.put(cloneObj(next), langIdbKey(expectedLang));
      if (expectedLang === activeLang) {
        S = next;
        const targetDeck = next.settings.deck;
        if (deckOf(targetDeck) && targetDeck !== curDeck) {
          await switchContext(expectedLang, targetDeck, { silent: true, fromSync: true });
        } else {
          buildDeckSet(); syncDeckUI(); applySettingsUI();
          if (curView === 'home') renderHome();
          else if (curView === 'list') renderList(false);
        }
      }
      syncMarkFullDirty(expectedLang);
      return { ok: true, count: Object.keys(next.marks).length };
    } catch (err) {
      langStates[expectedLang] = prevSnap;
      if (expectedLang === activeLang) S = prevSnap;
      persistLangLS(expectedLang, prevSnap);
      return { ok: false, error: err && err.message || '恢复失败' };
    }
  }

  function resetLanguageProgress(lang) {
    if (!ALLOWED_LANGS.has(lang)) return false;
    const prev = langStates[lang];
    const next = emptyLangState(lang);
    next.settings.deck = prev.settings.deck || defaultDeckForLang(lang);
    next.rev = (prev.rev || 0) + 1;
    next.resetGen = (prev.resetGen || 0) + 1;
    next.updated = Date.now();
    if (saveTimers[lang]) { clearTimeout(saveTimers[lang]); saveTimers[lang] = null; }
    langStates[lang] = next;
    persistLangLS(lang, next);
    IDB.put(cloneObj(next), langIdbKey(lang));
    if (lang === activeLang) {
      S = next;
      syncTheme(); applySettingsUI(); syncDeckUI();
      if (curView === 'home') renderHome();
      else if (curView === 'list') renderList(true);
    }
    if (typeof syncMarkFullDirty === 'function') syncMarkFullDirty(lang, true);
    return true;
  }

  $('#btn-backup').addEventListener('click', () => {
    const lang = activeLang;
    const blob = new Blob([JSON.stringify(buildLanguageBackup(lang))], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    a.download = `vocabpass-${lang}-v3-${stamp}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast('已备份');
  });
  $('#btn-restore').addEventListener('click', () => $('#file-restore').click());
  $('#file-restore').addEventListener('change', e => {
    const f = e.target.files[0];
    if (!f) return;
    const targetLang = activeLang;
    const r = new FileReader();
    r.onload = async () => {
      try {
        const o = JSON.parse(r.result);
        const res = await restoreLanguageBackup(targetLang, o);
        if (!res.ok) { toast(res.error || '文件格式不对'); return; }
        go('home');
        toast('进度已恢复');
      } catch (err) { toast('文件格式不对'); }
    };
    r.readAsText(f);
    e.target.value = '';
  });
  $('#btn-reset').addEventListener('click', () => {
    const langLabel = activeLang === 'ja' ? '日语' : '英语';
    if (!confirm(`确定清空${langLabel}学习进度？此操作不可恢复（建议先导出备份）。`)) return;
    resetLanguageProgress(activeLang);
    go('home');
    toast('已清空');
  });

  if ($('#set-ja-reading')) {
    $('#set-ja-reading').addEventListener('change', e => {
      D.jaReadingMode = e.target.value;
      saveDevice(true);
      if (curView === 'study' && activeLang === 'ja') renderCard();
    });
  }
  if ($('#set-ja-voice')) {
    $('#set-ja-voice').addEventListener('change', e => {
      D.jaVoiceName = e.target.value;
      saveDevice(true);
    });
  }
  if ($('#set-ja-online')) {
    $('#set-ja-online').addEventListener('change', e => {
      D.jaAllowOnlineVoice = e.target.checked;
      saveDevice(true);
    });
  }
  if ($('#set-ja-speak-ex')) {
    $('#set-ja-speak-ex').addEventListener('change', e => {
      D.jaSpeakExample = e.target.checked;
      saveDevice(true);
    });
  }

  function applySettingsUI() {
    $('#set-phon').checked = D.phon;
    $('#set-auto-speak').checked = D.autoSpeak;
    $('#set-hide-ex').checked = D.hideEx;
    $('#set-hide-known').checked = S.settings.skipKnown;
    $('#set-font').value = D.font;
    $('#set-theme').value = D.theme || 'auto';
    if ($('#set-desk-tod')) $('#set-desk-tod').value = D.deskTod || 'auto';
    if ($('#set-ja-reading')) $('#set-ja-reading').value = D.jaReadingMode || 'auto';
    if ($('#set-ja-online')) $('#set-ja-online').checked = !!D.jaAllowOnlineVoice;
    if ($('#set-ja-speak-ex')) $('#set-ja-speak-ex').checked = !!D.jaSpeakExample;
    populateJaVoices();
    const bg = D.bg || 'desk';
    $('#bg-effects').hidden = bg === 'none';
    bgBlur.value = D.bgBlur ?? 0;
    bgShade.value = D.bgShade ?? 30;
    previewBgEffects();
    $$('#chips-bg .chip').forEach(c => c.classList.toggle('active', c.dataset.bg === bg));
  }

  /* ---------------- 词库分片校验与事务化语言/词库切换 ---------------- */
  let jaAudioManifestLoaded = false;
  function loadJaAudioManifest() {
    if (jaAudioManifestLoaded) return;
    if (!window.VocabAudio) return;
    // 离线单文件版已内联时直接标记已载入，不再发起网络请求
    if (typeof window.VocabAudio.hasManifest === 'function' && window.VocabAudio.hasManifest('ja')) {
      jaAudioManifestLoaded = true;
      return;
    }
    jaAudioManifestLoaded = true;
    try {
      const sc = document.createElement('script');
      sc.src = 'decks/ja_audio_manifest.js';
      sc.onerror = () => { jaAudioManifestLoaded = false; };
      document.head.appendChild(sc);
    } catch (e) {
      jaAudioManifestLoaded = false;
    }
  }

  function loadDeckShard(id, expectedLang) {
    const d = deckOf(id);
    if (!d) return Promise.reject(new Error('未知词库: ' + id));
    const lang = expectedLang || d.lang || 'en';
    if (!ALLOWED_LANGS.has(lang)) return Promise.reject(new Error('未知语言: ' + lang));
    if ((d.lang || 'en') !== lang) return Promise.reject(new Error(`词库 ${id} 不属于语言 ${lang}`));

    const validate = payload => {
      if (!payload || typeof payload !== 'object') throw new Error('词库数据无效');
      if (payload.id && payload.id !== id) throw new Error(`词库标识不匹配: ${payload.id} !== ${id}`);
      if (payload.lang && payload.lang !== lang) throw new Error(`词库语言不匹配: ${payload.lang} !== ${lang}`);
      if (!Array.isArray(payload.words)) throw new Error('词库缺少词条列表');
      for (let i = 0; i < Math.min(payload.words.length, 5); i++) {
        if (itemIdOf(payload.words[i]) < 0) throw new Error('词条缺少稳定编号');
      }
      return payload;
    };

    if (deckCache.has(id)) {
      try { return Promise.resolve(validate(deckCache.get(id))); }
      catch (e) { return Promise.reject(e); }
    }
    return new Promise((resolve, reject) => {
      const sc = document.createElement('script');
      sc.src = 'decks/' + id + '.js';
      sc.onload = () => {
        try {
          const payload = window.KV_DECK_SHARDS && window.KV_DECK_SHARDS[id];
          if (!payload) throw new Error('分片未注册: ' + id);
          const valid = validate(payload);
          deckCache.set(id, valid);
          resolve(valid);
        } catch (err) {
          reject(err);
        }
      };
      sc.onerror = () => reject(new Error('无法加载词库数据'));
      document.head.appendChild(sc);
    });
  }

  async function buildCombinedJaShard(targetDeckId, scope) {
    if (scope !== 'cumulative' || targetDeckId === 'jlpt-n5') {
      return loadDeckShard(targetDeckId, 'ja');
    }
    const ids = DECKS_CUMULATIVE_JA(targetDeckId);
    const shards = await Promise.all(ids.map(id => loadDeckShard(id, 'ja')));
    const seen = new Set();
    const combined = [];
    for (const sh of shards) {
      for (const w of sh.words) {
        const wid = itemIdOf(w);
        if (wid < 0 || seen.has(wid)) continue;
        seen.add(wid);
        combined.push(w);
      }
    }
    return { id: targetDeckId, lang: 'ja', dataVersion: 3, registryVersion: REGISTRY_VERSION, words: combined };
  }

  async function switchContext(targetLang, targetDeckId, opts) {
    opts = opts || {};
    if (!ALLOWED_LANGS.has(targetLang)) {
      if (!opts.silent) toast('不支持的语言');
      return false;
    }
    const d = deckOf(targetDeckId);
    if (!d || !d.ready || (d.lang || 'en') !== targetLang) {
      if (!opts.silent) toast('词库不可用');
      return false;
    }
    if (isDeckOfflineMissing(d)) {
      if (!opts.silent) toast('当前离线包未包含 ' + d.name);
      return false;
    }

    const langChanging = targetLang !== activeLang;
    const deckChanging = targetDeckId !== curDeck;
    const targetScope = targetLang === 'ja'
      ? (targetDeckId === 'jlpt-n5' ? 'level' : (opts.scope || langStates.ja.settings.scope || 'level'))
      : 'level';
    const scopeChanging = targetLang === 'ja' && targetScope !== (langStates.ja.settings.scope || 'level');

    // 切换前先强制提交旧语言待保存改动；失败则中止切换
    if (langChanging || deckChanging || scopeChanging) {
      if (saveTimers[activeLang]) {
        const ok = saveForLang(activeLang, true);
        if (!ok) {
          if (!opts.silent) toast('保存当前进度失败，已取消切换');
          return false;
        }
      }
      if (window.VocabAudio) window.VocabAudio.stop();
      else { try { if (window.speechSynthesis) speechSynthesis.cancel(); } catch (e) { } }
      closeCardMenu(); closeWord(); closeCurveModal(); closeMasterModal();
      cardTrack = { i: -1, shownAt: 0, revealed: false, revealedAt: 0, readingRevealed: false, readingRevealedAt: 0, pausedMs: 0, pauseStartedAt: 0, audioPlays: 0, isListeningTask: false };
      swipeState = null;
    }

    const myGen = ++switchGen;
    let shard;
    if (deckChanging || scopeChanging || !deckCache.has(targetDeckId) || (targetLang === 'ja' && targetScope === 'cumulative')) {
      if (!opts.silent) toast('正在加载 ' + d.name + '…');
      try {
        shard = targetLang === 'ja'
          ? await buildCombinedJaShard(targetDeckId, targetScope)
          : await loadDeckShard(targetDeckId, targetLang);
      } catch (e) {
        if (myGen === switchGen && !opts.silent) toast('词库加载失败：' + e.message + '（可重试）');
        return false;
      }
    } else {
      shard = deckCache.get(targetDeckId);
    }

    // 快速连点 / 并发切换保护：只接受最新一次请求
    if (myGen !== switchGen) return false;

    activeLang = targetLang;
    D.lang = targetLang;
    S = langStates[targetLang];
    syncMeta = langSyncMetas[targetLang];
    curDeck = targetDeckId;
    S.settings.deck = targetDeckId;
    S.settings.scope = targetScope;
    W = shard.words;
    N = W.length;
    buildDeckSet();

    // 同语言切换词库或范围时作废旧会话（跨语言切换保留原语言未完成会话！）
    if (!langChanging && (deckChanging || scopeChanging) && !opts.fromSync) S.session = null;

    saveDevice(true);
    saveForLang(targetLang, true);
    if (!opts.fromSync && !langChanging && (deckChanging || scopeChanging)) syncSettingsChanged(targetLang);
    if (document.body) document.body.dataset.lang = activeLang;
    if (activeLang === 'ja') loadJaAudioManifest();
    adaptUIForActiveLang();
    syncDeckUI();
    syncPaint();
    renderHome();
    if (curView === 'list') renderList(true);
    if (curView === 'export') renderExport();
    if (curView === 'settings') renderSettings();
    return true;
  }

  async function applyDeck(id, opts) {
    const d = deckOf(id);
    if (!d || !d.ready) return false;
    return switchContext(d.lang || 'en', id, opts);
  }

  function syncDeckUI() {
    const d = deckOf(curDeck) || { name: activeLang === 'ja' ? 'JLPT N5' : '考研英语' };
    const el = document.getElementById('deck-name');
    if (el) el.textContent = d.name;
    const line = document.getElementById('deck-line');
    if (line) {
      if (activeLang === 'ja') {
        const scopeTxt = S.settings.scope === 'cumulative' && curDeck !== 'jlpt-n5' ? '含前级复习' : '本级新增';
        line.innerHTML = `当前词库 <b>${esc(d.name)}</b>（${scopeTxt}）　参考词条 ${baseSet.size} 词`;
      } else {
        line.innerHTML = `当前词库 <b>${esc(d.name)}</b>　必备大纲 ${baseSet.size} 词 · 拓展派生 ${derivSet.size} 词`;
      }
    }
  }

  // 独立预览状态：切换标签只预览，取消后原学习状态完全不变
  const pickerPreview = { lang: 'en', scope: 'level' };

  function isDeckOfflineMissing(d) {
    if (!window.__VP_OFFLINE_SINGLE__) return false;
    if (deckCache.has(d.id)) return false;
    if (window.KV_DECK_SHARDS && window.KV_DECK_SHARDS[d.id]) return false;
    if (d.id === 'kaoyan' && window.KV_WORDS && window.KV_WORDS.length) return false;
    return true;
  }

  function deckProgressLabel(d) {
    if (!d.ready) return '即将支持';
    if (isDeckOfflineMissing(d)) return '未包含';
    const lang = d.lang || 'en';
    const st = langStates[lang];
    if (deckCache.has(d.id)) {
      const sh = deckCache.get(d.id);
      let learned = 0;
      for (const w of sh.words) {
        if (st && st.marks && st.marks[itemIdOf(w)]) learned++;
      }
      if (learned > 0) return `已学 ${learned} / ${d.count}`;
      return lang === 'ja' ? `未开始 · ${d.count} 词` : `${d.count} 词`;
    }
    return lang === 'ja' ? `待载入 · ${d.count} 词` : `${d.count} 词`;
  }

  function renderDeckPickerBody(el) {
    const pLang = pickerPreview.lang;
    el.querySelectorAll('.lang-tab').forEach(btn => {
      const on = btn.dataset.lang === pLang;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    const st = langStates[pLang];
    const selectedDeckId = (st && st.settings && st.settings.deck) || defaultDeckForLang(pLang);
    const list = el.querySelector('.deck-list');
    const decks = ALL_DECKS.filter(d => d.public !== false && (d.lang || 'en') === pLang);
    list.innerHTML = decks.map(d => {
      const on = d.id === curDeck && pLang === activeLang;
      const remembered = !on && d.id === selectedDeckId && pLang !== activeLang;
      const ini = pLang === 'ja' ? d.name.replace(/^JLPT\s*/i, '') : d.name.slice(0, 1);
      const offMissing = isDeckOfflineMissing(d);
      const disabled = !d.ready || offMissing;
      const count = deckProgressLabel(d);
      return `<div class="deck-item ${on || remembered ? 'on' : ''} ${disabled ? 'off' : ''}" data-id="${d.id}" data-lang="${pLang}" role="button" tabindex="0">
        <div class="deck-ic">${esc(ini)}</div>
        <div class="deck-tx">
          <div class="deck-nm">${esc(d.name)}${offMissing ? '<span class="tag-soon">未包含</span>' : (d.ready ? '' : '<span class="tag-soon">待扩充</span>')}</div>
          <div class="deck-sb">${esc(d.sub || '')}</div>
        </div>
        <div class="deck-ct">${esc(count)}</div>
      </div>`;
    }).join('');

    const scopeBar = el.querySelector('.ja-scope-bar');
    if (scopeBar) {
      // 仅在日语标签下且目标不是 N5 时显示范围切换
      const showScope = pLang === 'ja' && selectedDeckId !== 'jlpt-n5';
      scopeBar.hidden = !showScope;
      scopeBar.querySelectorAll('.ja-scope-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.scope === pickerPreview.scope);
      });
    }
  }

  function openDeckPicker() {
    let el = document.getElementById('deck-sheet');
    if (!el) {
      el = document.createElement('div');
      el.id = 'deck-sheet';
      el.className = 'modal center';
      el.innerHTML = `<div class="modal-mask"></div><div class="modal-box" role="dialog" aria-modal="true" aria-label="选择词库">
        <div class="modal-head">
          <div class="modal-word" style="font-size:19px">选择词库</div>
          <div class="lang-tabs" role="tablist" aria-label="选择学习语言">
            <button type="button" class="lang-tab" role="tab" data-lang="en" aria-selected="true">英语</button>
            <button type="button" class="lang-tab" role="tab" data-lang="ja" aria-selected="false">日语</button>
          </div>
          <div class="lang-iso-note">英语与日语分别记录学习进度</div>
          <button class="modal-close" aria-label="关闭">✕</button>
        </div>
        <div class="modal-body">
          <div class="deck-list"></div>
          <div class="ja-scope-bar" hidden>
            <span>学习范围</span>
            <div class="ja-scope-btns">
              <button type="button" class="ja-scope-btn active" data-scope="level">本级新增</button>
              <button type="button" class="ja-scope-btn" data-scope="cumulative">含前级复习</button>
            </div>
          </div>
        </div>
      </div>`;
      document.body.appendChild(el);
      const closePicker = () => el.classList.remove('show');
      el.querySelector('.modal-mask').addEventListener('click', closePicker);
      el.querySelector('.modal-close').addEventListener('click', closePicker);

      el.querySelector('.lang-tabs').addEventListener('click', ev => {
        const tab = ev.target.closest('.lang-tab');
        if (!tab) return;
        pickerPreview.lang = tab.dataset.lang;
        if (pickerPreview.lang === 'ja') {
          pickerPreview.scope = langStates.ja.settings.scope || 'level';
        }
        renderDeckPickerBody(el);
      });
      el.querySelector('.lang-tabs').addEventListener('keydown', ev => {
        if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
        ev.preventDefault();
        const nextLang = pickerPreview.lang === 'en' ? 'ja' : 'en';
        pickerPreview.lang = nextLang;
        if (nextLang === 'ja') pickerPreview.scope = langStates.ja.settings.scope || 'level';
        renderDeckPickerBody(el);
        const btn = el.querySelector(`.lang-tab[data-lang="${nextLang}"]`);
        if (btn) btn.focus();
      });

      el.querySelector('.ja-scope-bar').addEventListener('click', ev => {
        const btn = ev.target.closest('.ja-scope-btn');
        if (!btn) return;
        pickerPreview.scope = btn.dataset.scope;
        el.querySelectorAll('.ja-scope-btn').forEach(b => b.classList.toggle('active', b === btn));
      });

      const pickDeck = item => {
        if (!item || item.classList.contains('off')) return;
        const id = item.dataset.id;
        const targetLang = item.dataset.lang || (deckOf(id) || {}).lang || 'en';
        const scope = targetLang === 'ja' ? (id === 'jlpt-n5' ? 'level' : pickerPreview.scope) : 'level';
        closePicker();
        if (id !== curDeck || targetLang !== activeLang || (targetLang === 'ja' && scope !== (langStates.ja.settings.scope || 'level'))) {
          switchContext(targetLang, id, { scope }).then(ok => {
            if (ok) toast('已切换到 ' + (deckOf(id) || {}).name);
          });
        }
      };
      el.querySelector('.deck-list').addEventListener('click', ev => pickDeck(ev.target.closest('.deck-item')));
      el.querySelector('.deck-list').addEventListener('keydown', ev => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          pickDeck(ev.target.closest('.deck-item'));
        }
      });
    }
    pickerPreview.lang = activeLang;
    pickerPreview.scope = langStates.ja.settings.scope || 'level';
    renderDeckPickerBody(el);
    el.classList.add('show');
  }

  document.getElementById('deck-pill').addEventListener('click', openDeckPicker);

  /* ---------------- 一次性英语 v2 → v3 安全迁移 ---------------- */
  let enV2PosMapCache = null;
  function loadEnV2PosMap(overrideMap) {
    if (overrideMap) return Promise.resolve(overrideMap);
    if (window.KV_EN_V2_POS_MAP) return Promise.resolve(window.KV_EN_V2_POS_MAP);
    if (enV2PosMapCache) return Promise.resolve(enV2PosMapCache);
    return new Promise((resolve, reject) => {
      const sc = document.createElement('script');
      sc.src = 'decks/en_v2_pos_map.js';
      sc.onload = () => {
        if (!window.KV_EN_V2_POS_MAP) { reject(new Error('迁移映射表未加载')); return; }
        enV2PosMapCache = window.KV_EN_V2_POS_MAP;
        resolve(enV2PosMapCache);
      };
      sc.onerror = () => reject(new Error('无法加载旧版词库映射表'));
      document.head.appendChild(sc);
    });
  }

  function buildEnWordToIdMap(map) {
    // 优先使用已加载的 kaoyan/en_v2_pos_map 构造稳定 itemId（与 data/en/item_registry.json 一致）
    const out = new Map();
    let nextId = 0;
    const deckOrder = ['kaoyan', 'cet4', 'cet6', 'ielts', 'toefl', 'gre'];
    const vocab = map.vocab || [];
    for (const dId of deckOrder) {
      const arr = (map.decks && map.decks[dId]) || [];
      for (const vIdx of arr) {
        const w = vocab[vIdx];
        if (w !== undefined && !out.has(w)) {
          out.set(w, nextId++);
        }
      }
    }
    return out;
  }

  function fingerprintLegacy(src) {
    const str = JSON.stringify({
      u: (src && src.updated) || 0,
      m: src && src.marks ? Object.keys(src.marks).length : 0,
      f: src && src.fsrs ? Object.keys(src.fsrs).length : 0,
      d: (src && src.settings && src.settings.deck) || ''
    });
    return sha256Fallback(str).slice(0, 16);
  }

  function resolveLegacyEnKey(rawKey, legacy, map, wordToId) {
    if (!/^\d+$/.test(String(rawKey))) return { status: 'invalid', reason: 'non-integer-key' };
    const num = Number(rawKey);
    if (!Number.isSafeInteger(num) || num < 0) return { status: 'invalid', reason: 'out-of-range' };
    const deckOrder = ['kaoyan', 'cet4', 'cet6', 'ielts', 'toefl', 'gre'];
    const vocab = map.vocab || [];
    const globalRanges = map.globalRanges || {};
    const maxPos = Math.max(...deckOrder.map(d => ((map.decks && map.decks[d]) || []).length));

    // 若显式声明来源词库且索引落在该词库范围内，则可直接确认
    const prov = legacy && legacy._provenanceDeck;
    if (prov && map.decks && map.decks[prov] && num < map.decks[prov].length) {
      const w = vocab[map.decks[prov][num]];
      const itemId = wordToId.get(w);
      if (itemId !== undefined) return { status: 'resolved', itemId, word: w, deck: prov };
    }

    // 超出最大分片数组长度，仅按全局 x.i 范围唯一解析
    if (num >= maxPos) {
      for (const dId of deckOrder) {
        const range = globalRanges[dId];
        if (range && num >= range[0] && num <= range[1]) {
          const pos = num - range[0];
          const w = vocab[map.decks[dId][pos]];
          const itemId = wordToId.get(w);
          if (itemId !== undefined) return { status: 'resolved', itemId, word: w, deck: dId };
        }
      }
      return { status: 'invalid', reason: 'beyond-global-range' };
    }

    // 收集所有可能对应的 (deck, word, itemId)
    const cands = [];
    const seenIds = new Set();
    for (const dId of deckOrder) {
      const arr = (map.decks && map.decks[dId]) || [];
      if (num >= arr.length) continue;
      const w = vocab[arr[num]];
      const itemId = wordToId.get(w);
      const kind = (map.kinds && map.kinds[dId] && map.kinds[dId][num]) || 'b';
      if (itemId === undefined) continue;
      cands.push({ deck: dId, word: w, itemId, kind });
      seenIds.add(itemId);
    }
    if (seenIds.size === 0) return { status: 'invalid', reason: 'no-candidate' };
    if (seenIds.size === 1) {
      const only = cands[0];
      return { status: 'resolved', itemId: only.itemId, word: only.word, deck: only.deck };
    }
    // 多个候选指向不同单词：禁止依据 settings.deck 猜测，进入待确认区
    return { status: 'ambiguous', candidates: cands };
  }

  async function migrateLegacyV2(opts) {
    opts = opts || {};
    const tmpKey = langLsKey('en') + '.tmp';
    // 1. 收集来源（备份传入 / localStorage / IndexedDB）
    let lsRaw = null, idbRaw = null, lsCorrupt = false;
    let sourceLabel = 'none';
    if (opts.backupPayload) {
      lsRaw = opts.backupPayload;
      sourceLabel = 'backup';
    } else {
      try {
        const s = localStorage.getItem(LEGACY_LS_KEY);
        if (s !== null) lsRaw = JSON.parse(s);
      } catch (e) { lsCorrupt = true; }
      try { idbRaw = await IDB.get(LEGACY_IDB_KEY); } catch (e) { }
    }

    if (lsCorrupt && !idbRaw) {
      const receipt = { status: 'error', reason: 'corrupt-v2-ls', at: Date.now() };
      try { localStorage.setItem(MIGRATION_LS_KEY, JSON.stringify(receipt)); } catch (e) { }
      return { ok: false, error: '旧版进度损坏，已保留原始数据', receipt };
    }
    if (!lsRaw && !idbRaw) return { ok: true, skipped: true, reason: 'no-legacy-data' };

    // 显式拒绝缺失 lang 的 v3 数据
    for (const r of [lsRaw, idbRaw]) {
      if (r && typeof r === 'object' && r.v >= 3 && !ALLOWED_LANGS.has(r.lang)) {
        return { ok: false, error: '检测到缺失语言标识的 v3 数据，拒绝按旧版迁移' };
      }
    }

    // 选取更新的副本，同时保留另一份在备份收据中
    let primary = lsRaw || idbRaw;
    if (lsRaw && idbRaw) {
      if ((idbRaw.updated || 0) > (lsRaw.updated || 0)) {
        primary = idbRaw;
        sourceLabel = 'idb-newer';
      } else {
        primary = lsRaw;
        sourceLabel = 'ls-newer';
      }
    } else if (!opts.backupPayload) {
      sourceLabel = lsRaw ? 'ls-only' : 'idb-only';
    }

    const fp = fingerprintLegacy(primary);
    // 幂等保护：同一指纹已完成迁移且无未完成 .tmp 时直接跳过
    let prevReceipt = null;
    try { prevReceipt = JSON.parse(localStorage.getItem(MIGRATION_LS_KEY) || 'null'); } catch (e) { }
    const hasTmp = !!localStorage.getItem(tmpKey);
    if (!opts.force && !opts.backupPayload && prevReceipt && prevReceipt.status === 'done' &&
        prevReceipt.sourceFingerprint === fp && !hasTmp) {
      return { ok: true, skipped: true, reason: 'already-migrated', receipt: prevReceipt };
    }

    let map;
    try { map = await loadEnV2PosMap(opts.map); }
    catch (e) { return { ok: false, error: e.message }; }
    const wordToId = buildEnWordToIdMap(map);

    // 读取现有 v3.en（若新设备已有新版进度，先读取并优先保留新版）
    const hadExistingV3 = !!localStorage.getItem(langLsKey('en'));
    const preV3Snap = hadExistingV3 ? cloneObj(langStates.en) : null;
    const baseState = hadExistingV3 ? cloneObj(langStates.en) : emptyLangState('en');

    // 备份收据先落盘
    const backupReceipt = {
      status: 'in_progress',
      sourceLabel,
      sourceFingerprint: fp,
      hadExistingV3,
      preV3Snapshot: preV3Snap,
      legacyBackup: { ls: lsRaw, idb: idbRaw },
      startedAt: Date.now()
    };
    try { localStorage.setItem(MIGRATION_LS_KEY, JSON.stringify(backupReceipt)); } catch (e) { }

    const legacyMarks = (primary.marks && typeof primary.marks === 'object') ? primary.marks : {};
    const legacyFsrs = (primary.fsrs && typeof primary.fsrs === 'object') ? primary.fsrs : {};
    const allKeys = [...new Set([...Object.keys(legacyMarks), ...Object.keys(legacyFsrs)])];

    const newPendingAmbig = baseState.pendingReview.ambiguous.slice();
    const newPendingInv = baseState.pendingReview.invalid.slice();
    let migratedCount = 0, ambiguousCount = 0, invalidCount = 0;

    for (const k of allKeys) {
      const mVal = legacyMarks[k];
      const fVal = legacyFsrs[k];
      const res = resolveLegacyEnKey(k, primary, map, wordToId);
      if (res.status === 'resolved') {
        const id = res.itemId;
        const v3HasMark = baseState.marks[id] !== undefined;
        const v3HasFsrs = baseState.fsrs[id] !== undefined;
        if (v3HasMark || v3HasFsrs) {
          const v3Time = (baseState.fsrs[id] && baseState.fsrs[id].last) || baseState.updated || 0;
          const v2Time = (fVal && fVal.last) || primary.updated || 0;
          if (v3Time >= v2Time) {
            // 已有新版且较新，保留新版不静默覆盖，记录待确认冲突
            if (mVal !== undefined && mVal !== baseState.marks[id]) {
              newPendingAmbig.push({
                legacyKey: k, mark: mVal, fsrs: fVal || null,
                source: 'v2-vs-v3-conflict',
                hintDeck: (primary.settings && primary.settings.deck) || '',
                candidates: [{ deck: res.deck, word: res.word, itemId: id }]
              });
              ambiguousCount++;
            } else {
              migratedCount++;
            }
            continue;
          }
        }
        if (mVal === 1 || mVal === 2 || mVal === 3) baseState.marks[id] = mVal;
        if (fVal && typeof fVal === 'object') baseState.fsrs[id] = cloneObj(fVal);
        migratedCount++;
      } else if (res.status === 'ambiguous') {
        newPendingAmbig.push({
          legacyKey: k,
          mark: mVal !== undefined ? mVal : null,
          fsrs: fVal ? cloneObj(fVal) : null,
          source: sourceLabel,
          hintDeck: (primary.settings && primary.settings.deck) || '',
          candidates: res.candidates
        });
        ambiguousCount++;
      } else {
        newPendingInv.push({
          legacyKey: k,
          mark: mVal !== undefined ? mVal : null,
          fsrs: fVal ? cloneObj(fVal) : null,
          source: sourceLabel,
          reason: res.reason
        });
        invalidCount++;
      }
    }

    // 迁移未完成会话：无法统一定位则保留原始副本，不启动错位会话
    if (primary.session && Array.isArray(primary.session.ids) && primary.session.ids.length) {
      const resolvedIds = [];
      let allOk = true;
      for (const sid of primary.session.ids) {
        const sr = resolveLegacyEnKey(String(sid), primary, map, wordToId);
        if (sr.status === 'resolved') resolvedIds.push(sr.itemId);
        else { allOk = false; break; }
      }
      if (allOk && !baseState.session) {
        baseState.session = Object.assign({}, cloneObj(primary.session), { ids: resolvedIds });
      } else if (!allOk) {
        baseState.pendingReview.legacySession = cloneObj(primary.session);
        if (!hadExistingV3) baseState.session = null;
      }
    }

    // 迁移英语偏好（保留现有设备外观设置仅在首次迁移时从 v2 读取）
    if (primary.settings && typeof primary.settings === 'object') {
      if (!hadExistingV3) {
        for (const k of LANG_SETTING_KEYS) {
          if (primary.settings[k] !== undefined && deckOf(k === 'deck' ? primary.settings[k] : 'kaoyan')) {
            baseState.settings[k] = primary.settings[k];
          }
        }
        const dk = deckOf(baseState.settings.deck);
        if (!dk || (dk.lang || 'en') !== 'en') baseState.settings.deck = 'kaoyan';
      }
      if (!localStorage.getItem(DEVICE_LS_KEY)) {
        for (const k of DEVICE_KEYS) {
          if (primary.settings[k] !== undefined) D[k] = primary.settings[k];
        }
        persistDeviceLS();
      }
    }

    baseState.pendingReview = {
      ambiguous: newPendingAmbig,
      invalid: newPendingInv,
      legacySession: baseState.pendingReview.legacySession || null
    };
    baseState.rev = (baseState.rev || 0) + 1;
    baseState.updated = Date.now();

    // 临时写入 -> 回读校验（零静默丢弃） -> 原子落盘
    const expectedTotal = allKeys.length;
    if (migratedCount + ambiguousCount + invalidCount !== expectedTotal) {
      return { ok: false, error: '迁移校验失败：数量不守恒' };
    }
    try {
      localStorage.setItem(tmpKey, JSON.stringify(baseState));
      const readBack = JSON.parse(localStorage.getItem(tmpKey));
      if (!readBack || readBack.lang !== 'en' || readBack.v !== SCHEMA) {
        throw new Error('回读校验失败');
      }
      if (!persistLangLS('en', readBack)) throw new Error('写入 v3 失败');
      localStorage.removeItem(tmpKey);
    } catch (e) {
      const errReceipt = Object.assign({}, backupReceipt, { status: 'error', error: e.message, failedAt: Date.now() });
      try { localStorage.setItem(MIGRATION_LS_KEY, JSON.stringify(errReceipt)); } catch (e2) { }
      return { ok: false, error: e.message, receipt: errReceipt };
    }

    langStates.en = baseState;
    if (activeLang === 'en') S = baseState;
    await IDB.put(cloneObj(baseState), langIdbKey('en'));

    const doneReceipt = {
      status: 'done',
      sourceLabel,
      sourceFingerprint: fp,
      hadExistingV3,
      preV3Snapshot: preV3Snap,
      counts: {
        total: expectedTotal,
        migrated: migratedCount,
        ambiguous: ambiguousCount,
        invalid: invalidCount
      },
      completedAt: Date.now()
    };
    try { localStorage.setItem(MIGRATION_LS_KEY, JSON.stringify(doneReceipt)); } catch (e) { }
    await IDB.put(doneReceipt, MIGRATION_IDB_KEY);
    return { ok: true, receipt: doneReceipt };
  }

  function rollbackLegacyV2() {
    let receipt = null;
    try { receipt = JSON.parse(localStorage.getItem(MIGRATION_LS_KEY) || 'null'); } catch (e) { }
    if (!receipt) return { ok: false, error: '没有可回滚的迁移记录' };
    if (receipt.hadExistingV3 && receipt.preV3Snapshot) {
      langStates.en = receipt.preV3Snapshot;
      persistLangLS('en', receipt.preV3Snapshot);
      IDB.put(cloneObj(receipt.preV3Snapshot), langIdbKey('en'));
    } else {
      langStates.en = emptyLangState('en');
      try { localStorage.removeItem(langLsKey('en')); } catch (e) { }
      IDB.del(langIdbKey('en'));
    }
    if (activeLang === 'en') {
      S = langStates.en;
      buildDeckSet(); syncDeckUI();
      if (curView === 'home') renderHome();
    }
    receipt.status = 'rolled_back';
    receipt.rolledBackAt = Date.now();
    try { localStorage.setItem(MIGRATION_LS_KEY, JSON.stringify(receipt)); } catch (e) { }
    return { ok: true };
  }

  function previewPendingMigration(lang) {
    const st = langStates[lang || 'en'];
    return st ? cloneObj(st.pendingReview) : null;
  }
  function exportPendingMigration(lang) {
    return JSON.stringify({ lang: lang || 'en', exportedAt: Date.now(), pendingReview: previewPendingMigration(lang || 'en') });
  }
  function confirmPendingMigrationItem(legacyKey, chosenItemId, lang) {
    const targetLang = lang || 'en';
    const st = langStates[targetLang];
    if (!st || !st.pendingReview) return false;
    const idx = st.pendingReview.ambiguous.findIndex(x => String(x.legacyKey) === String(legacyKey));
    if (idx < 0) return false;
    const entry = st.pendingReview.ambiguous[idx];
    if (!entry.candidates || !entry.candidates.some(c => c.itemId === chosenItemId)) return false;
    if (entry.mark === 1 || entry.mark === 2 || entry.mark === 3) st.marks[chosenItemId] = entry.mark;
    if (entry.fsrs) st.fsrs[chosenItemId] = cloneObj(entry.fsrs);
    st.pendingReview.ambiguous.splice(idx, 1);
    saveForLang(targetLang, true);
    if (targetLang === activeLang && curView === 'home') renderHome();
    return true;
  }
  function dismissPendingMigrationItem(legacyKey, lang) {
    const targetLang = lang || 'en';
    const st = langStates[targetLang];
    if (!st || !st.pendingReview) return false;
    const idx = st.pendingReview.ambiguous.findIndex(x => String(x.legacyKey) === String(legacyKey));
    if (idx < 0) return false;
    st.pendingReview.ambiguous.splice(idx, 1);
    saveForLang(targetLang, true);
    return true;
  }

  /* ---------------- 主力多端云同步 v3（Cloudflare D1，按 (endpoint, key, lang) 独立分区） ---------------- */
  const SYNC_CFG_KEY = 'kv.sync.cfg.v1';
  const SYNC_MAX_BYTES = 512 * 1024;
  const SYNC_PUSH_DEBOUNCE = 20000;   // 静默 20s 后合并推送，极度省流
  const SYNC_PULL_COOLDOWN = 60000;   // 前台切换拉取冷却 60s
  const textEncoderV3 = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  const utf8Bytes = str => textEncoderV3 ? textEncoderV3.encode(str).byteLength : unescape(encodeURIComponent(str)).length;

  const syncPushTimers = { en: null, ja: null };
  const syncBusyByLang = { en: false, ja: false };
  const syncBackoffUntilByLang = { en: 0, ja: 0 };
  const syncBackoffMsByLang = { en: 60000, ja: 60000 };
  const syncLastPullByLang = { en: 0, ja: 0 };

  function loadSyncCfg() {
    try { return JSON.parse(localStorage.getItem(SYNC_CFG_KEY) || '{}'); } catch (e) { return {}; }
  }
  function saveSyncCfg(cfg) {
    try { localStorage.setItem(SYNC_CFG_KEY, JSON.stringify(cfg)); } catch (e) { }
  }
  function defaultSyncMeta() {
    return {
      ver: 0,
      lastSyncAt: 0,
      dirty: false,
      fullReplace: false,
      pendingReset: false,
      resetConflict: false,
      resetGen: 0,
      pendingMarks: {},
      upgradeRequired: false
    };
  }
  function syncTargetKey(lang, cfgOverride) {
    const cfg = cfgOverride || loadSyncCfg();
    const ep = (cfg.endpoint || '').trim() || (location.protocol === 'file:' ? '' : location.origin);
    const key = (cfg.key || '').trim();
    if (!key) return 'kv.sync.meta.v3.local.' + lang;
    const h = sha256Fallback(`${ep}|${key}|${lang}`).slice(0, 16);
    return `kv.sync.meta.v3.${h}.${lang}`;
  }
  function loadSyncMetaFor(lang, cfgOverride) {
    try {
      const targetKey = syncTargetKey(lang, cfgOverride);
      const raw = localStorage.getItem(targetKey);
      if (raw) {
        const m = JSON.parse(raw);
        return Object.assign(defaultSyncMeta(), m, {
          pendingMarks: m.pendingMarks && typeof m.pendingMarks === 'object' ? m.pendingMarks : {}
        });
      }
    } catch (e) { }
    return defaultSyncMeta();
  }
  const langSyncMetas = { en: loadSyncMetaFor('en'), ja: loadSyncMetaFor('ja') };
  let syncMeta = langSyncMetas[activeLang];
  function refreshSyncMetasForCurrentCfg() {
    langSyncMetas.en = loadSyncMetaFor('en');
    langSyncMetas.ja = loadSyncMetaFor('ja');
    syncMeta = langSyncMetas[activeLang];
  }
  function saveSyncMetaFor(lang, metaOverride, cfgOverride) {
    const target = lang || activeLang;
    const meta = metaOverride || langSyncMetas[target];
    try { localStorage.setItem(syncTargetKey(target, cfgOverride), JSON.stringify(meta)); } catch (e) { }
  }
  function saveSyncMeta() { saveSyncMetaFor(activeLang); }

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
      for (let i = 0; i < 4; i++) s += alphabet[Math.floor(Math.random() * alphabet.length)];
      return s;
    };
    return 'VP-' + seg() + '-' + seg() + '-' + seg();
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
      const limit = obj.n || bin.length * 4;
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

  // FSRS v3 定长 16 字节二进制编码（ff: "b16"）
  // 布局：[0..3] uint32 itemId | [4..5] uint16 s*10 | [6] uint8 d*10 |
  //       [7..10] uint32 lastMin(分钟, 自 2025-01-01) | [11..12] uint16 dueDeltaHr(0=10m, 65535=永久) |
  //       [13] uint8 reps(0..255) | [14] uint8 ((lapses&63)<<2 | st&3) |
  //       [15] uint8 flags(1:mute, 2:calibrated, 4:weakReading, 8:weakMeaning, 16:weakUsage)
  const FSRS_V3_REC_BYTES = 16;

  function encodeFsrsBinaryV3(fsrs) {
    if (!fsrs || typeof fsrs !== 'object') return '';
    const entries = [];
    for (const k in fsrs) {
      if (!/^\d+$/.test(k)) continue;
      const idx = Number(k);
      const c = fsrs[k];
      if (!c || !Number.isSafeInteger(idx) || idx < 0 || idx > 0xffffffff) continue;
      if (!c.reps && !c.mute && !c.calibrated && !c.weakReading && !c.weakMeaning && !c.weakUsage) continue;
      entries.push([idx, c]);
    }
    if (!entries.length) return '';
    const buf = new Uint8Array(entries.length * FSRS_V3_REC_BYTES);
    const dv = new DataView(buf.buffer);
    for (let j = 0; j < entries.length; j++) {
      const [idx, c] = entries[j];
      const off = j * FSRS_V3_REC_BYTES;
      const s10 = fsrsClamp(Math.round((c.s || 0.4) * 10), 1, 65535);
      const d10 = fsrsClamp(Math.round((c.d || 5) * 10), 10, 100);
      const lastMs = c.last || Date.now();
      const lastMin = fsrsClamp(Math.round((lastMs - FSRS_EPOCH_MS) / 60000), 0, 0xffffffff);
      const deltaMs = Math.max(0, (c.due || lastMs) - lastMs);
      const isMute = !!c.mute;
      const dueDeltaHr = isMute ? 65535 : (deltaMs <= 30 * 60000 ? 0 : fsrsClamp(Math.round(deltaMs / 3600000), 1, 65534));
      const reps8 = fsrsClamp(c.reps | 0, 0, 255);
      const lapses6 = fsrsClamp(c.lapses | 0, 0, 63);
      const st2 = (c.st | 0) & 3;
      let flags = 0;
      if (isMute) flags |= 1;
      if (c.calibrated) flags |= 2;
      if (c.weakReading) flags |= 4;
      if (c.weakMeaning) flags |= 8;
      if (c.weakUsage) flags |= 16;
      dv.setUint32(off, idx >>> 0, false);
      dv.setUint16(off + 4, s10, false);
      dv.setUint8(off + 6, d10);
      dv.setUint32(off + 7, lastMin >>> 0, false);
      dv.setUint16(off + 11, dueDeltaHr, false);
      dv.setUint8(off + 13, reps8);
      dv.setUint8(off + 14, (lapses6 << 2) | st2);
      dv.setUint8(off + 15, flags);
    }
    let bin = '';
    for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]);
    return btoa(bin);
  }

  function decodeFsrsBinaryV3(b64) {
    const out = {};
    if (!b64 || typeof b64 !== 'string') return out;
    const bin = atob(b64);
    const count = Math.floor(bin.length / FSRS_V3_REC_BYTES);
    const buf = new Uint8Array(count * FSRS_V3_REC_BYTES);
    for (let i = 0; i < buf.length; i++) buf[i] = bin.charCodeAt(i);
    const dv = new DataView(buf.buffer);
    for (let j = 0; j < count; j++) {
      const off = j * FSRS_V3_REC_BYTES;
      const idx = dv.getUint32(off, false);
      const s = dv.getUint16(off + 4, false) / 10;
      const d = dv.getUint8(off + 6) / 10;
      const lastMin = dv.getUint32(off + 7, false);
      const dueDeltaHr = dv.getUint16(off + 11, false);
      const reps = dv.getUint8(off + 13);
      const lsByte = dv.getUint8(off + 14);
      const flags = dv.getUint8(off + 15);
      const lapses = (lsByte >> 2) & 63;
      const st = lsByte & 3;
      const mute = (flags & 1) ? 1 : 0;
      const last = FSRS_EPOCH_MS + lastMin * 60000;
      const due = (mute || dueDeltaHr === 65535)
        ? (last + 3650 * DAY_MS)
        : (last + (dueDeltaHr === 0 ? 10 * 60000 : dueDeltaHr * 3600000));
      const rec = { s, d, due, last, reps, lapses, st };
      if (mute) rec.mute = 1;
      if (flags & 2) rec.calibrated = 1;
      if (flags & 4) rec.weakReading = 1;
      if (flags & 8) rec.weakMeaning = 1;
      if (flags & 16) rec.weakUsage = 1;
      out[idx] = rec;
    }
    return out;
  }

  // 仅同步词库与过词范围偏好；外观、背景、深浅主题等设备相关设置不同步
  const SYNC_SETTING_KEYS = ['deck', 'scope', 'pmode', 'painlessDeriv', 'kind', 'round', 'limit', 'order', 'skipKnown'];
  function pickSyncSettings(src, expectedLang) {
    const out = {};
    if (!src || typeof src !== 'object') return out;
    for (const k of SYNC_SETTING_KEYS) {
      if (src[k] === undefined) continue;
      if (k === 'deck' && expectedLang) {
        const dk = deckOf(src[k]);
        if (!dk || (dk.lang || 'en') !== expectedLang) continue;
      }
      out[k] = src[k];
    }
    return out;
  }

  function packSyncPayloadV3(lang) {
    const targetLang = lang || activeLang;
    const st = langStates[targetLang];
    if (!st) throw new Error('未知语言');
    const enc = encodeMarksCompact(st.marks);
    const fBin = encodeFsrsBinaryV3(st.fsrs);
    const payload = {
      v: SCHEMA,
      lang: targetLang,
      registryVersion: st.registryVersion || REGISTRY_VERSION,
      resetGen: st.resetGen || 0,
      mf: enc.mf,
      n: enc.n,
      m: enc.m,
      settings: pickSyncSettings(st.settings, targetLang),
      updated: st.updated || Date.now()
    };
    if (fBin) { payload.ff = 'b16'; payload.f = fBin; }
    const raw = JSON.stringify(payload);
    if (utf8Bytes(raw) > SYNC_MAX_BYTES) {
      const err = new Error('当前语言同步数据超过 512 KB 上限，已保留本机进度且未截断');
      err.code = 'OVERSIZE';
      throw err;
    }
    return raw;
  }

  function unpackSyncPayloadV3(raw, expectedLang) {
    const o = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!o || typeof o !== 'object') throw new Error('云端数据格式无效');
    if (o.v !== 3) throw new Error('云端数据版本不匹配');
    if (expectedLang && o.lang !== expectedLang) {
      throw new Error(`云端数据语言不匹配：期望 ${expectedLang}，实际 ${o.lang}`);
    }
    if (o.settings && o.settings.deck) {
      const dk = deckOf(o.settings.deck);
      if (dk && expectedLang && (dk.lang || 'en') !== expectedLang) {
        throw new Error('云端词库不属于当前语言');
      }
    }
    const fsrs = (o.ff === 'b16' && typeof o.f === 'string')
      ? decodeFsrsBinaryV3(o.f)
      : (o.ff === 'b10' && typeof o.f === 'string' ? decodeFsrsBinary(o.f) : decodeFsrsCompact(o.f || o.fsrs));
    return {
      lang: o.lang,
      registryVersion: o.registryVersion || REGISTRY_VERSION,
      resetGen: Number.isInteger(o.resetGen) ? o.resetGen : 0,
      marks: decodeMarksCompact(o),
      fsrs,
      settings: pickSyncSettings(o.settings || {}, expectedLang || o.lang),
      updated: o.updated || 0
    };
  }

  // 显式构建 v3 分语言同步地址，绝不把日语或 v3 回退到旧 /api/sync
  function syncEndpointV3(cfg, lang) {
    const targetLang = lang || activeLang;
    if (!ALLOWED_LANGS.has(targetLang)) return '';
    const ep = ((cfg && cfg.endpoint) || '').trim();
    if (ep) {
      const clean = ep.replace(/\/+$/, '');
      if (/\/api\/sync-v3\/(en|ja)$/i.test(clean)) return clean.replace(/\/(en|ja)$/i, '/' + targetLang);
      if (/\/api\/sync-v3$/i.test(clean)) return clean + '/' + targetLang;
      if (/\/api\/sync$/i.test(clean)) return clean.replace(/\/api\/sync$/i, '/api/sync-v3/' + targetLang);
      return clean + '/api/sync-v3/' + targetLang;
    }
    if (location.protocol === 'file:') return '';
    return '/api/sync-v3/' + targetLang;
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
    const lang = activeLang;
    const meta = langSyncMetas[lang] || defaultSyncMeta();
    syncMeta = meta;
    const pendingCount = Object.keys(meta.pendingMarks || {}).length;
    if (!cfg.key) {
      if (stEl) stEl.textContent = '未开启';
      setSyncPill('off', '未同步');
    } else if (syncBusyByLang[lang]) {
      if (stEl) stEl.textContent = '同步中…';
      setSyncPill('syncing', '同步中');
    } else if (meta.resetConflict) {
      if (stEl) stEl.textContent = '需确认云端清空';
      setSyncPill('err', '需确认云端清空');
    } else if (meta.upgradeRequired) {
      if (stEl) stEl.textContent = '需升级同步服务';
      setSyncPill('err', '需升级同步服务');
    } else if (syncBackoffUntilByLang[lang]) {
      if (stEl) stEl.textContent = '同步失败';
      setSyncPill('err', '同步失败');
    } else if (meta.dirty || pendingCount > 0) {
      if (stEl) stEl.textContent = `待同步 (${pendingCount} 项变更)`;
      setSyncPill('dirty', '待同步');
    } else {
      const t = meta.lastSyncAt ? new Date(meta.lastSyncAt).toLocaleTimeString() : '已连接';
      if (stEl) stEl.textContent = `已同步 · ${t}`;
      setSyncPill('ok', '已同步');
    }
  }

  function syncMarkChanged(i, val, targetLang) {
    const lang = targetLang || activeLang;
    const meta = langSyncMetas[lang];
    if (!meta) return;
    meta.pendingMarks[i] = val;
    meta.dirty = true;
    saveSyncMetaFor(lang);
    if (lang === activeLang) syncPaint();
    syncSchedulePush(false, lang);
  }
  function syncSettingsChanged(targetLang) {
    const lang = targetLang || activeLang;
    const meta = langSyncMetas[lang];
    if (!meta) return;
    meta.dirty = true;
    saveSyncMetaFor(lang);
    if (lang === activeLang) syncPaint();
    syncSchedulePush(false, lang);
  }
  function syncMarkFullDirty(targetLang, isReset) {
    const lang = targetLang || activeLang;
    const meta = langSyncMetas[lang];
    if (!meta) return;
    meta.fullReplace = true;
    if (isReset) {
      meta.pendingReset = true;
      meta.resetConflict = false;
      meta.resetGen = langStates[lang].resetGen || meta.resetGen || 0;
    }
    meta.pendingMarks = {};
    meta.dirty = true;
    saveSyncMetaFor(lang);
    if (lang === activeLang) syncPaint();
    syncSchedulePush(true, lang);
  }

  function syncSchedulePush(soon, targetLang) {
    const lang = targetLang || activeLang;
    const cfg = loadSyncCfg();
    if (!cfg.key || !syncEndpointV3(cfg, lang)) return;
    if (syncPushTimers[lang]) clearTimeout(syncPushTimers[lang]);
    syncPushTimers[lang] = setTimeout(() => {
      syncPushTimers[lang] = null;
      syncNow({ lang, silent: true, pushOnly: true });
    }, soon ? 1200 : SYNC_PUSH_DEBOUNCE);
  }

  function mergeRemoteIntoLocal(remote, targetLang, targetMeta) {
    if (!remote) return true;
    const lang = targetLang || activeLang;
    const st = langStates[lang];
    const meta = targetMeta || langSyncMetas[lang];
    if (!st || !meta) return false;
    if (remote.lang && remote.lang !== lang) return false;

    // 重置代次检测：远端已清空（resetGen 更高）时停止自动合并，避免复活旧数据
    if ((remote.resetGen || 0) > (st.resetGen || 0)) {
      meta.resetConflict = true;
      saveSyncMetaFor(lang, meta);
      return false;
    }

    const base = meta.fullReplace ? cloneObj(st.marks) : Object.assign({}, remote.marks);
    if (!meta.fullReplace) {
      for (const k in meta.pendingMarks) {
        const v = meta.pendingMarks[k];
        if (v === 0) delete base[k]; else base[k] = v;
      }
      const mergedFsrs = Object.assign({}, remote.fsrs || {});
      for (const k in st.fsrs) {
        const loc = st.fsrs[k];
        const rem = mergedFsrs[k];
        if (!rem || (loc && (loc.last || 0) >= (rem.last || 0))) mergedFsrs[k] = loc;
      }
      st.fsrs = mergedFsrs;
      if (!meta.dirty && remote.settings && (remote.updated || 0) > (st.updated || 0)) {
        for (const k of SYNC_SETTING_KEYS) {
          if (remote.settings[k] !== undefined) st.settings[k] = remote.settings[k];
        }
      }
    }
    st.marks = base;
    st.updated = Math.max(st.updated || 0, remote.updated || 0, Date.now());
    saveForLang(lang, true);

    // 迟到响应隔离：非当前激活语言只落盘，不触碰 UI；且绝不中断进行中的学习会话
    if (lang !== activeLang) return true;
    const studyActive = curView === 'study' && st.session && !st.session.done;
    const targetDeck = deckOf(st.settings.deck) && (deckOf(st.settings.deck).lang || 'en') === lang ? st.settings.deck : curDeck;
    if (targetDeck !== curDeck && !studyActive) {
      applyDeck(targetDeck, { silent: true, fromSync: true });
    } else {
      buildDeckSet();
      syncDeckUI();
      applySettingsUI();
      if (curView === 'home') renderHome();
      else if (curView === 'list') renderList(false);
    }
    return true;
  }

  function acceptRemoteReset(lang) {
    const target = lang || activeLang;
    const meta = langSyncMetas[target];
    if (!meta) return false;
    meta.resetConflict = false;
    meta.dirty = false;
    meta.fullReplace = false;
    meta.pendingReset = false;
    meta.pendingMarks = {};
    saveSyncMetaFor(target, meta);
    return syncNow({ lang: target, silent: true, pullOnly: true }).then(() => {
      if (target === activeLang) syncPaint();
      return true;
    });
  }

  function clearSentPendingMarks(meta, sentSnap) {
    if (!sentSnap) return;
    for (const k of Object.keys(sentSnap)) {
      if (meta.pendingMarks[k] === sentSnap[k]) delete meta.pendingMarks[k];
    }
  }

  async function syncNow(opts) {
    opts = opts || {};
    const reqLang = ALLOWED_LANGS.has(opts.lang) ? opts.lang : activeLang;
    const cfg = loadSyncCfg();
    const ep = syncEndpointV3(cfg, reqLang);
    if (!cfg.key) {
      if (!opts.silent) toast('请先输入或生成同步码');
      return false;
    }
    if (!ep) {
      const m = '当前为本地打开模式，请先在「高级：自定义同步地址」填写同步网址';
      if ($('#sync-msg') && reqLang === activeLang) $('#sync-msg').textContent = m;
      if (!opts.silent) toast(m);
      return false;
    }
    if (syncBusyByLang[reqLang]) return false;
    if (opts.silent && Date.now() < syncBackoffUntilByLang[reqLang]) return false;

    const reqTargetKey = syncTargetKey(reqLang, cfg);
    const reqState = langStates[reqLang];
    const reqMeta = langSyncMetas[reqLang];
    if (reqMeta.resetConflict && !opts.pullOnly) {
      if (!opts.silent) toast('云端已清空该语言进度，请先确认处理');
      return false;
    }

    syncBusyByLang[reqLang] = true;
    if (reqLang === activeLang) syncPaint();
    const msgEl = $('#sync-msg');
    if (msgEl && !opts.silent && reqLang === activeLang) msgEl.textContent = '同步中…';

    try {
      const reqUid = await syncKeyToUid(cfg.key, reqLang);

      // 目标已切换（用户换码或换地址）：立即中止，避免旧队列发送到新目标
      if (syncTargetKey(reqLang) !== reqTargetKey) return false;

      // 1. 拉取检查（If-None-Match 304 零流量）
      if (!opts.pushOnly) {
        const getHeaders = { 'X-Sync-Uid': reqUid };
        if (reqMeta.ver > 0) getHeaders['If-None-Match'] = `"v${reqMeta.ver}"`;
        const r = await fetch(ep, { method: 'GET', headers: getHeaders, cache: 'no-store' });
        syncLastPullByLang[reqLang] = Date.now();
        if (syncTargetKey(reqLang) !== reqTargetKey) return false;

        if (r.status === 304) {
          reqMeta.upgradeRequired = false;
        } else if (r.status === 405) {
          reqMeta.upgradeRequired = true;
          saveSyncMetaFor(reqLang, reqMeta, cfg);
          throw new Error('同步服务版本过旧，请升级服务端后再同步');
        } else if (r.status === 404) {
          let data404 = null;
          try { data404 = await r.json(); } catch (e) { }
          if (!data404 || typeof data404.ver !== 'number') {
            reqMeta.upgradeRequired = true;
            saveSyncMetaFor(reqLang, reqMeta, cfg);
            throw new Error('同步服务未启用新版接口，已保留本机进度');
          }
          reqMeta.upgradeRequired = false;
          reqMeta.ver = 0;
          if (Object.keys(reqState.marks).length > 0 || !opts.pullOnly) reqMeta.dirty = true;
        } else if (r.ok) {
          reqMeta.upgradeRequired = false;
          const data = await r.json();
          const remote = unpackSyncPayloadV3(data.payload, reqLang);
          if (remote.resetGen > (reqState.resetGen || 0)) {
            reqMeta.ver = data.ver || 1;
            reqMeta.resetConflict = true;
            saveSyncMetaFor(reqLang, reqMeta, cfg);
            throw new Error('检测到云端已清空该语言进度，已暂停自动合并');
          }
          reqMeta.ver = data.ver || 1;
          mergeRemoteIntoLocal(remote, reqLang, reqMeta);
          if (!reqMeta.dirty) {
            reqMeta.lastSyncAt = Date.now();
            saveSyncMetaFor(reqLang, reqMeta, cfg);
          }
        } else if (r.status === 429 || r.status === 503) {
          throw new Error('服务暂时繁忙，请稍后再试');
        } else {
          throw new Error('同步失败，请稍后重试');
        }
      }

      // 2. 若有未同步改动，则使用条件乐观锁推送（保留请求途中新增的修改）
      if (reqMeta.dirty && !opts.pullOnly && !reqMeta.resetConflict) {
        for (let attempt = 0; attempt < 2; attempt++) {
          if (syncTargetKey(reqLang) !== reqTargetKey) return false;
          const sentPendingSnap = Object.assign({}, reqMeta.pendingMarks);
          const sentRev = reqState.rev || 0;
          const payload = packSyncPayloadV3(reqLang);
          const putHeaders = {
            'Content-Type': 'application/json',
            'X-Sync-Uid': reqUid,
            'If-Match': `"v${reqMeta.ver}"`
          };
          const pr = await fetch(ep, {
            method: 'PUT',
            headers: putHeaders,
            body: JSON.stringify({ payload }),
            keepalive: !!opts.keepalive
          });
          if (syncTargetKey(reqLang) !== reqTargetKey) return false;

          if (pr.ok) {
            const pdata = await pr.json();
            reqMeta.ver = pdata.ver || (reqMeta.ver + 1);
            reqMeta.upgradeRequired = false;
            reqMeta.resetConflict = false;
            reqMeta.pendingReset = false;
            reqMeta.fullReplace = false;
            clearSentPendingMarks(reqMeta, sentPendingSnap);
            const stillHasPending = Object.keys(reqMeta.pendingMarks).length > 0 || (reqState.rev || 0) > sentRev;
            reqMeta.dirty = stillHasPending;
            reqMeta.lastSyncAt = Date.now();
            saveSyncMetaFor(reqLang, reqMeta, cfg);
            break;
          } else if (pr.status === 405) {
            reqMeta.upgradeRequired = true;
            saveSyncMetaFor(reqLang, reqMeta, cfg);
            throw new Error('同步服务版本过旧，请升级服务端后再同步');
          } else if (pr.status === 413) {
            throw new Error('当前语言同步数据超过 512 KB 上限，已保留本机进度');
          } else if (pr.status === 409) {
            const cdata = await pr.json();
            reqMeta.ver = cdata.ver || 0;
            if (cdata.staleReset) {
              reqMeta.resetConflict = true;
              saveSyncMetaFor(reqLang, reqMeta, cfg);
              throw new Error('云端已清空该语言进度，已阻止旧设备覆盖');
            }
            if (cdata.payload) {
              const remote = unpackSyncPayloadV3(cdata.payload, reqLang);
              const ok = mergeRemoteIntoLocal(remote, reqLang, reqMeta);
              if (!ok) throw new Error('检测到云端重置冲突，已暂停自动合并');
            }
          } else {
            throw new Error('同步失败，请稍后重试');
          }
        }
      }

      syncBackoffMsByLang[reqLang] = 60000;
      syncBackoffUntilByLang[reqLang] = 0;
      if (msgEl && reqLang === activeLang) {
        msgEl.textContent = `已同步 · ${new Date().toLocaleTimeString()}`;
      }
      if (!opts.silent) toast('同步完成');
      return true;
    } catch (e) {
      syncBackoffUntilByLang[reqLang] = Date.now() + syncBackoffMsByLang[reqLang];
      syncBackoffMsByLang[reqLang] = Math.min(syncBackoffMsByLang[reqLang] * 2, 15 * 60 * 1000);
      if (msgEl && reqLang === activeLang) msgEl.textContent = '同步失败：' + (e && e.message || '网络错误');
      if (!opts.silent) toast('同步失败：' + (e && e.message || '网络错误'));
      return false;
    } finally {
      syncBusyByLang[reqLang] = false;
      if (reqLang === activeLang) syncPaint();
    }
  }

  async function syncAllPending(opts) {
    opts = opts || {};
    const out = {};
    for (const lang of ALLOWED_LANGS) {
      const m = langSyncMetas[lang];
      if (m && (m.dirty || Object.keys(m.pendingMarks || {}).length > 0)) {
        out[lang] = await syncNow(Object.assign({}, opts, { lang, silent: true, pushOnly: !!opts.pushOnly }));
      }
    }
    return out;
  }

  $('#sync-pill').addEventListener('click', () => {
    const cfg = loadSyncCfg();
    if (!cfg.key) { go('settings'); return; }
    syncNow({ silent: false });
  });
  $('#btn-sync-gen').addEventListener('click', () => {
    const k = genSyncKey();
    $('#sync-key').value = k;
    toast('已生成新同步码，点击「保存并同步」生效');
  });
  $('#btn-sync-save').addEventListener('click', async () => {
    const prev = loadSyncCfg();
    const key = ($('#sync-key').value || '').trim();
    const endpoint = ($('#sync-endpoint').value || '').trim();
    saveSyncCfg({ key, endpoint });
    // 切换同步码或地址时严格切到新目标元数据，绝不把旧队列自动投递给新身份
    if (key !== prev.key || endpoint !== prev.endpoint) {
      refreshSyncMetasForCurrentCfg();
    }
    syncPaint();
    if (key) await syncNow({ lang: activeLang, silent: false });
    else toast('已关闭云同步');
  });
  $('#btn-sync-now').addEventListener('click', () => syncNow({ silent: false }));
  $('#btn-sync-link').addEventListener('click', async () => {
    const key = ($('#sync-key').value || loadSyncCfg().key || '').trim();
    if (!key) { toast('请先生成或填写同步码'); return; }
    const link = location.origin + location.pathname + '#sync=' + encodeURIComponent(key);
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
    const key = decodeURIComponent(m[1]).trim();
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { }
    if (!key) return;
    const cur = loadSyncCfg();
    if (cur.key === key) { syncNow({ silent: true }); return; }
    if (confirm('检测到云同步配对码：\n' + key + '\n\n是否绑定此同步码并立即与云端合并进度？')) {
      saveSyncCfg({ key, endpoint: cur.endpoint || '' });
      refreshSyncMetasForCurrentCfg();
      syncPaint();
      syncNow({ lang: activeLang, silent: false });
    }
  }

  /* ---------------- 坚果云 WebDAV 备份（可选 · 按语言独立文件） ---------------- */
  const DAV_KEY = 'kv.webdav';
  const davFileForLang = lang => `vocabpass-${ALLOWED_LANGS.has(lang) ? lang : 'en'}-v3.json`;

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
  function davTargetUrl(cfg, lang) {
    const base = cfg.url.replace(/\/?$/, '/') + davFileForLang(lang || activeLang);
    return encodeURI(base);
  }
  function davProxyUrl(cfg, lang) {
    if (location.protocol !== 'file:') return '/api/dav';
    const ep = ((loadSyncCfg().endpoint) || '').trim();
    if (ep) {
      try { return new URL(ep).origin + '/api/dav'; } catch (e) { }
    }
    return davTargetUrl(cfg, lang);
  }
  function davProxyRequest(cfg, method, body, lang) {
    const target = davTargetUrl(cfg, lang);
    const headers = { 'X-Dav-Url': target };
    if (method === 'PUT') headers['Content-Type'] = 'application/json';
    if (cfg.user || cfg.pass) headers['Authorization'] = 'Basic ' + btoa(cfg.user + ':' + cfg.pass);
    const proxyUrl = davProxyUrl(cfg, lang);
    return fetch(proxyUrl, { method, headers, body, cache: 'no-store' });
  }
  async function davPush(targetLang) {
    const lang = targetLang || activeLang;
    const cfg = davCfg();
    if (!cfg.url) { toast('先填坚果云目录地址并保存'); return; }
    $('#dav-msg').textContent = '备份上传中…';
    try {
      const payload = JSON.stringify(buildLanguageBackup(lang));
      const r = await davProxyRequest(cfg, 'PUT', payload, lang);
      if (!r.ok) throw new Error('连接失败，请检查地址与账号密码');
      $('#dav-msg').textContent = '已备份到坚果云 ' + new Date().toLocaleTimeString();
      toast('已备份到坚果云');
    } catch (e) {
      $('#dav-msg').textContent = '备份失败：' + e.message;
    }
  }
  async function davPull(targetLang) {
    const lang = targetLang || activeLang;
    const cfg = davCfg();
    if (!cfg.url) { toast('先填坚果云目录地址并保存'); return; }
    $('#dav-msg').textContent = '正在从坚果云恢复…';
    try {
      const r = await davProxyRequest(cfg, 'GET', undefined, lang);
      if (!r.ok) throw new Error('连接失败，请检查地址与账号密码');
      const o = JSON.parse(await r.text());
      const res = await restoreLanguageBackup(lang, o);
      if (!res.ok) throw new Error(res.error || '格式不对');
      if (lang === activeLang) go('home');
      $('#dav-msg').textContent = '已从坚果云恢复';
      toast('已从坚果云恢复');
    } catch (e) {
      $('#dav-msg').textContent = '拉取失败：' + e.message;
    }
  }
  $('#btn-dav-save').addEventListener('click', davSaveCfg);
  $('#btn-dav-push').addEventListener('click', () => davPush(activeLang));
  $('#btn-dav-pull').addEventListener('click', () => davPull(activeLang));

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

  /* ---------------- 测试与内部调试接口（P1 语言隔离 & 迁移验收） ---------------- */
  window.__VP_TEST__ = {
    getState: lang => cloneObj(langStates[lang || activeLang]),
    getDevice: () => cloneObj(D),
    getActiveLang: () => activeLang,
    getCurrentDeck: () => curDeck,
    getWords: () => W,
    getSyncMeta: lang => cloneObj(langSyncMetas[lang || activeLang]),
    registerDeck: registerDeckPayload,
    switchContext,
    loadDeckShard,
    setMarkFor: (lang, id, val) => { setMark(id, val, lang); saveForLang(lang, true); },
    recordFsrsFor: (lang, id, rating, now) => {
      const st = langStates[lang];
      const next = fsrsReview(st.fsrs[id], rating, now || Date.now());
      st.fsrs[id] = next;
      const m = fsrsToMark(next, rating);
      setMark(id, m, lang);
      saveForLang(lang, true);
      return { card: next, mark: m };
    },
    setCurveFor: (lang, id, sVal, markVal) => {
      const st = langStates[lang];
      const now = Date.now();
      st.fsrs[id] = { s: sVal, d: 4.5, due: now + 7 * DAY_MS, last: now, reps: 2, lapses: 0, st: 2, mute: 0 };
      setMark(id, markVal, lang);
      saveForLang(lang, true);
    },
    muteFor: (lang, id) => {
      const st = langStates[lang];
      const now = Date.now();
      st.fsrs[id] = { s: 3650, d: 1.0, due: now + 3650 * DAY_MS, last: now, reps: 15, lapses: 0, st: 2, mute: 1 };
      setMark(id, 1, lang);
      saveForLang(lang, true);
    },
    resetLanguageProgress,
    buildLanguageBackup,
    restoreLanguageBackup,
    saveForLang,
    scheduleSaveForLang: lang => saveForLang(lang, false),
    reorderActiveWordsForTest: () => {
      W = W.slice().reverse();
      buildDeckSet();
    },
    migrateLegacyV2,
    rollbackLegacyV2,
    previewPendingMigration,
    exportPendingMigration,
    confirmPendingMigrationItem,
    dismissPendingMigrationItem,
    getWordById: wordById,
    findWords,
    // P2 同步与备份测试钩子
    encodeFsrsBinaryV3,
    decodeFsrsBinaryV3,
    packSyncPayloadV3,
    unpackSyncPayloadV3,
    syncEndpointV3,
    syncNow,
    syncAllPending,
    acceptRemoteReset,
    syncKeyToUid,
    getSyncMetaFor: lang => cloneObj(langSyncMetas[lang || activeLang]),
    saveSyncCfg: cfg => { saveSyncCfg(cfg); refreshSyncMetasForCurrentCfg(); syncPaint(); },
    davFileForLang,
    davProxyUrl,
    davPush,
    davPull,
    setFsrsFor: (lang, id, obj) => { langStates[lang].fsrs[id] = cloneObj(obj); saveForLang(lang, true); },
    getCardTrack: () => cloneObj(cardTrack),
    inferJapanesePainlessRating,
    pauseCardTimer,
    resumeCardTimer,
    triggerListeningTaskForTest: () => { cardTrack.isListeningTask = true; cardTrack.audioPlays++; }
  };

  /* ---------------- 启动 ---------------- */
  async function boot() {
    // 1. 尝试安全迁移旧版英语 v2（若存在且未完成）
    try {
      await migrateLegacyV2();
    } catch (e) { }

    // 2. 用 IndexedDB 里的较新副本对齐（设备设置 & 英语/日语分区各自独立比对）
    try {
      const devChanged = await hydrateDeviceFromIDB();
      if (devChanged) activeLang = ALLOWED_LANGS.has(D.lang) ? D.lang : 'en';
      await hydrateFromIDB('en');
      await hydrateFromIDB('ja');
    } catch (e) { }

    S = langStates[activeLang];
    syncMeta = langSyncMetas[activeLang];

    // 3. 确定当前词库并校验加载对应分片
    const savedDeck = S.settings.deck;
    const dk = deckOf(savedDeck);
    if (!dk || !dk.ready || (dk.lang || 'en') !== activeLang) {
      curDeck = defaultDeckForLang(activeLang);
      S.settings.deck = curDeck;
    } else {
      curDeck = savedDeck;
    }

    if (deckCache.has(curDeck)) {
      W = deckCache.get(curDeck).words;
      N = W.length;
    } else {
      try {
        const shard = await loadDeckShard(curDeck, activeLang);
        W = shard.words;
        N = W.length;
      } catch (e) {
        activeLang = 'en';
        D.lang = 'en';
        S = langStates.en;
        syncMeta = langSyncMetas.en;
        curDeck = 'kaoyan';
        W = (deckCache.get('kaoyan') || { words: ALL_WORDS }).words;
        N = W.length;
      }
    }

    initIndex();
    buildDeckSet();
    if (activeLang === 'ja') loadJaAudioManifest();
    syncTheme();
    applySettingsUI();
    syncDeckUI();

    if (!N) {
      document.body.innerHTML = '<div style="padding:40px;text-align:center;color:#98a2b8">词库加载失败，请刷新页面重试</div>';
      return;
    }

    go('home');
    syncLoadInputs();
    syncPaint();
    checkSyncHash();

    // 若已配置同步码，启动时做一次轻量 304 拉取检查
    if (loadSyncCfg().key) syncNow({ silent: true });

    // 每 30 秒补存（有未完成会话时）
    setInterval(() => { if (saveTimers[activeLang]) return; if (S.session) save(true); }, 30000);
    // 动态书桌每 60 秒检查一次时段，跨时段自动柔和过渡光照与主题
    setInterval(() => {
      if ((D.bg || 'desk') === 'desk' && (D.deskTod || 'auto') === 'auto') syncTheme();
    }, 60000);

    // 切后台/关闭前存盘并尝试低开销推送；切回前台冷却 60s 后拉取
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        save(true);
        if (syncMeta.dirty && loadSyncCfg().key) syncNow({ silent: true, pushOnly: true, keepalive: true });
      } else {
        if ((D.bg || 'desk') === 'desk') syncTheme();
        if (loadSyncCfg().key && Date.now() - syncLastPullByLang[activeLang] > SYNC_PULL_COOLDOWN) {
          syncNow({ lang: activeLang, silent: true, pullOnly: !langSyncMetas[activeLang].dirty });
        }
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
