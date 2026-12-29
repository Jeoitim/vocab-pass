/* VocabPass 多语言发音与音频回退模块
   优先级：
   1. 来源明确、已核验的真人录音（manifest kind: 'human'）
   2. 来源明确、已核验的预生成合成音（manifest kind: 'synth'）
   3. 浏览器/操作系统本地匹配语言语音（localService === true）
   4. 用户主动启用的在线匹配语言语音（allowOnlineVoice && navigator.onLine !== false）
   5. 无可用声音时提示并显示假名/原文（严禁使用英语/中文声音冒充日语）
*/
(function (root) {
  'use strict';

  const LANG_TAG = { en: 'en-US', ja: 'ja-JP' };
  const manifests = { en: Object.create(null), ja: Object.create(null) };
  let voices = [];
  let listeners = [];
  let activeAudio = null;
  let playGen = 0;

  function readVoicesRaw() {
    try {
      voices = root.speechSynthesis && typeof root.speechSynthesis.getVoices === 'function'
        ? (root.speechSynthesis.getVoices() || [])
        : [];
    } catch (e) {
      voices = [];
    }
    return voices;
  }

  function loadVoices() {
    readVoicesRaw();
    const snapshot = listeners.slice();
    for (const cb of snapshot) {
      try { cb(voices.slice()); } catch (e) { }
    }
    return voices;
  }

  function init() {
    if (root.speechSynthesis) {
      loadVoices();
      if (typeof root.speechSynthesis.addEventListener === 'function') {
        root.speechSynthesis.addEventListener('voiceschanged', loadVoices);
      } else {
        root.speechSynthesis.onvoiceschanged = loadVoices;
      }
    }
  }

  function onVoicesChanged(cb) {
    if (typeof cb === 'function') listeners.push(cb);
  }

  function langPrefixOf(lang) {
    return (lang === 'ja' ? 'ja' : 'en');
  }

  function matchesLang(voice, lang) {
    if (!voice || !voice.lang) return false;
    const prefix = langPrefixOf(lang);
    const norm = String(voice.lang).toLowerCase().replace('_', '-');
    return norm === prefix || norm.startsWith(prefix + '-');
  }

  function getVoices(lang) {
    readVoicesRaw();
    const list = voices.filter(v => matchesLang(v, lang));
    return list.sort((a, b) => {
      const aLocal = a.localService === true ? 0 : 1;
      const bLocal = b.localService === true ? 0 : 1;
      if (aLocal !== bLocal) return aLocal - bLocal;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
  }

  const EN_QUALITY_RE = /aria|jenny|guy|sonia|ryan|samantha|google\s*us\s*english|google\s*uk\s*english|natural|neural/i;
  const JA_QUALITY_RE = /nanami|keita|google\s*日本語|google\s*japanese|natural|neural|kyoko|o-ren/i;

  function selectVoice(lang, opts) {
    opts = opts || {};
    const L = langPrefixOf(lang);
    const allowOnline = !!opts.allowOnlineVoice;
    const online = !(root.navigator && root.navigator.onLine === false);
    const matched = getVoices(L);
    if (!matched.length) return { voice: null, source: 'unavailable', emptyVoiceList: voices.length === 0 };

    const preferredName = (opts.voiceName || '').trim();
    if (preferredName) {
      const pref = matched.find(v => v.name === preferredName);
      if (pref) {
        if (pref.localService === false) {
          if (allowOnline && online) return { voice: pref, source: 'online' };
        } else {
          return { voice: pref, source: 'local' };
        }
      }
    }

    const locals = matched.filter(v => v.localService !== false);
    const remotes = matched.filter(v => v.localService === false);

    // 英语联网且允许在线时优先选择高质量自然在线音色，否则/离线自动回退本地语音
    if (L === 'en' && remotes.length && allowOnline && online) {
      const bestEnRemote = remotes.find(v => EN_QUALITY_RE.test(String(v.name || '')));
      if (bestEnRemote) return { voice: bestEnRemote, source: 'online' };
    }

    if (locals.length) {
      const exactTag = (LANG_TAG[L] || 'en-US').toLowerCase();
      const exact = locals.find(v => String(v.lang).toLowerCase().replace('_', '-') === exactTag);
      return { voice: exact || locals[0], source: 'local' };
    }

    if (remotes.length && allowOnline && online) {
      const qualityRe = L === 'ja' ? JA_QUALITY_RE : EN_QUALITY_RE;
      const best = remotes.find(v => qualityRe.test(String(v.name || '')));
      return { voice: best || remotes[0], source: 'online' };
    }

    return {
      voice: null,
      source: 'unavailable',
      hasRemoteOnly: remotes.length > 0,
      offline: !online
    };
  }

  function getVoiceSummary(lang) {
    const matched = getVoices(lang);
    const local = matched.filter(v => v.localService !== false).length;
    const online = matched.filter(v => v.localService === false).length;
    return { total: matched.length, local, online };
  }

  function registerAudioManifest(lang, map) {
    const key = langPrefixOf(lang);
    if (!map || typeof map !== 'object') return;
    Object.assign(manifests[key], map);
  }

  function hasManifest(lang) {
    const m = manifests[langPrefixOf(lang)];
    return !!m && Object.keys(m).length > 0;
  }

  function getWordAudioMeta(item, lang) {
    if (!item) return null;
    const L = langPrefixOf(lang);
    const id = Number.isInteger(item.id) ? item.id : item.i;
    return lookupManifest(L, [
      id !== undefined && item.r ? `${id}:${item.r}` : '',
      item.w && item.r ? `${item.w}|${item.r}` : '',
      id !== undefined ? String(id) : ''
    ]);
  }

  function clearAudioManifest(lang) {
    if (lang) manifests[langPrefixOf(lang)] = Object.create(null);
    else {
      manifests.en = Object.create(null);
      manifests.ja = Object.create(null);
    }
  }

  function lookupManifest(lang, keys) {
    const m = manifests[langPrefixOf(lang)];
    if (!m) return null;
    for (const k of keys) {
      if (!k) continue;
      const entry = m[k];
      if (entry && entry.verified && entry.url) return entry;
    }
    return null;
  }

  function stop() {
    playGen++;
    if (activeAudio) {
      try { activeAudio.pause(); activeAudio.src = ''; } catch (e) { }
      activeAudio = null;
    }
    try {
      if (root.speechSynthesis && typeof root.speechSynthesis.cancel === 'function') {
        root.speechSynthesis.cancel();
      }
    } catch (e) { }
  }

  function playAudioUrl(url, myGen, onEnd, onError) {
    try {
      const AudioCtor = root.Audio;
      if (typeof AudioCtor !== 'function') return false;
      const a = new AudioCtor(url);
      if (/\.(?:oga|ogg)(?:[?#]|$)/i.test(String(url || '')) &&
          typeof a.canPlayType === 'function' && a.canPlayType('audio/ogg') === '') {
        return false;
      }
      activeAudio = a;
      let settled = false;
      let loadTimer = null;
      const clearTimer = () => {
        if (loadTimer) { clearTimeout(loadTimer); loadTimer = null; }
      };
      const failOnce = () => {
        if (settled) return;
        settled = true;
        clearTimer();
        if (myGen !== playGen) return;
        if (activeAudio === a) {
          try { a.pause(); a.src = ''; } catch (e) { }
          activeAudio = null;
        }
        if (onError) onError();
      };
      a.oncanplay = clearTimer;
      a.onplaying = clearTimer;
      a.onended = () => {
        if (settled) return;
        settled = true;
        clearTimer();
        if (myGen !== playGen) return;
        if (activeAudio === a) activeAudio = null;
        if (onEnd) onEnd();
      };
      a.onerror = failOnce;
      if (/^https?:/i.test(String(url || ''))) {
        loadTimer = setTimeout(failOnce, 2500);
      }
      const p = a.play();
      if (p && typeof p.catch === 'function') {
        p.catch(failOnce);
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  function speakViaTTS(text, lang, opts, myGen) {
    opts = opts || {};
    if (!root.speechSynthesis || typeof root.SpeechSynthesisUtterance !== 'function') {
      return {
        ok: false,
        source: 'unavailable',
        fallbackText: text,
        message: lang === 'ja' ? '当前设备不支持朗读，请参考假名读音' : '这台设备不支持朗读'
      };
    }
    const sel = selectVoice(lang, opts);
    if (!sel.voice) {
      if (sel.emptyVoiceList && !opts._retried) {
        let done = false;
        let timer = null;
        const retry = () => {
          if (done) return;
          done = true;
          if (timer) { clearTimeout(timer); timer = null; }
          const idx = listeners.indexOf(onVc);
          if (idx >= 0) listeners.splice(idx, 1);
          if (myGen !== playGen) return;
          const res = speakViaTTS(text, lang, Object.assign({}, opts, { _retried: true }), myGen);
          if (typeof opts.onResult === 'function') opts.onResult(res);
          if (!res.ok && typeof opts.onEnd === 'function') opts.onEnd();
        };
        const onVc = () => { if (voices.length > 0) retry(); };
        onVoicesChanged(onVc);
        timer = setTimeout(retry, 1200);
        return { ok: true, source: 'pending', text, label: '正在加载语音…' };
      }
      let msg;
      if (lang === 'ja') {
        msg = sel.hasRemoteOnly
          ? (sel.offline ? '当前离线且无本地日语语音，请参考假名读音' : '暂无本地日语语音，可在设置中开启在线日语语音')
          : '未检测到日语语音，请参考假名读音';
      } else {
        msg = sel.hasRemoteOnly
          ? (sel.offline ? '当前离线且无本地英语语音' : '暂无本地英语语音，可在设置中开启在线英语语音')
          : '未检测到可用英语语音';
      }
      return { ok: false, source: 'unavailable', fallbackText: text, message: msg };
    }

    try {
      const u = new root.SpeechSynthesisUtterance(text);
      u.lang = LANG_TAG[lang] || 'en-US';
      u.rate = (opts && opts.rate) || 0.92;
      u.voice = sel.voice;
      if (opts && opts.onStart) opts.onStart({ source: sel.source, text, voice: sel.voice.name });
      u.onend = () => { if (myGen === playGen && opts && opts.onEnd) opts.onEnd(); };
      u.onerror = () => {
        if (myGen !== playGen) return;
        if (sel.source === 'online' && !opts._localFallback) {
          const fb = speakViaTTS(text, lang, Object.assign({}, opts, {
            allowOnlineVoice: false,
            voiceName: '',
            _localFallback: true
          }), myGen);
          if (typeof opts.onResult === 'function') opts.onResult(fb);
          if (!fb.ok && opts && opts.onEnd) opts.onEnd();
          return;
        }
        if (opts && opts.onEnd) opts.onEnd();
      };
      root.speechSynthesis.speak(u);
      return {
        ok: true,
        source: sel.source,
        text,
        voiceName: sel.voice.name || '',
        label: sel.source === 'online' ? '在线语音' : '本地语音'
      };
    } catch (e) {
      return { ok: false, source: 'unavailable', fallbackText: text, message: '朗读失败，请重试' };
    }
  }

  function speakWord(item, lang, opts) {
    if (!item) return { ok: false, source: 'empty', message: '' };
    const L = langPrefixOf(lang);
    opts = opts || {};
    stop();
    const myGen = playGen;

    // 日语强制使用已核验的假名读音，避免多音字误读（如 開く あく vs ひらく、明日 あした vs あす）
    const text = L === 'ja'
      ? (item.r || item.w || '')
      : String(item.w || '').replace(/-/g, ' ');
    if (!text) return { ok: false, source: 'empty', message: '' };

    const id = Number.isInteger(item.id) ? item.id : item.i;
    const manifestHit = lookupManifest(L, [
      id !== undefined && item.r ? `${id}:${item.r}` : '',
      item.w && item.r ? `${item.w}|${item.r}` : '',
      id !== undefined ? String(id) : ''
    ]);
    if (manifestHit && !(opts.offlineOnly && /^https?:/i.test(manifestHit.url))) {
      const started = playAudioUrl(
        manifestHit.url,
        myGen,
        opts.onEnd,
        () => {
          const fb = speakViaTTS(text, L, opts, myGen);
          if (typeof opts.onResult === 'function') opts.onResult(fb);
          if (!fb.ok && typeof opts.onEnd === 'function') opts.onEnd();
        }
      );
      if (started) {
        const label = manifestHit.kind === 'human' ? '真人录音' : '预生成音频';
        if (opts.onStart) opts.onStart({ source: manifestHit.kind || 'human', text, url: manifestHit.url });
        return { ok: true, source: manifestHit.kind || 'human', text, url: manifestHit.url, label };
      }
    }

    return speakViaTTS(text, L, opts, myGen);
  }

  function speakExample(exObj, lang, opts) {
    if (!exObj) return { ok: false, source: 'empty', message: '' };
    const L = langPrefixOf(lang);
    opts = opts || {};
    stop();
    const myGen = playGen;

    const text = L === 'ja'
      ? (exObj.jaRead || exObj.ja || '')
      : (exObj.en || '');
    if (!text) return { ok: false, source: 'empty', message: '' };

    const manifestHit = lookupManifest(L, [
      exObj.tatoebaId ? `ex:${exObj.tatoebaId}` : ''
    ]);
    if (manifestHit && !(opts.offlineOnly && /^https?:/i.test(manifestHit.url))) {
      const started = playAudioUrl(
        manifestHit.url,
        myGen,
        opts.onEnd,
        () => {
          const fb = speakViaTTS(text, L, opts, myGen);
          if (typeof opts.onResult === 'function') opts.onResult(fb);
          if (!fb.ok && typeof opts.onEnd === 'function') opts.onEnd();
        }
      );
      if (started) {
        const label = manifestHit.kind === 'human' ? '例句录音' : '预生成例句音';
        if (opts.onStart) opts.onStart({ source: manifestHit.kind || 'human', text, url: manifestHit.url });
        return { ok: true, source: manifestHit.kind || 'human', text, url: manifestHit.url, label };
      }
    }

    return speakViaTTS(text, L, opts, myGen);
  }

  init();

  root.VocabAudio = {
    init,
    refreshVoices: loadVoices,
    onVoicesChanged,
    getVoices,
    getVoiceSummary,
    selectVoice,
    registerAudioManifest,
    hasManifest,
    getWordAudioMeta,
    clearAudioManifest,
    speakWord,
    speakExample,
    stop
  };
})(typeof window !== 'undefined' ? window : globalThis);
