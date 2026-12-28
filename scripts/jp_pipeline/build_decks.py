# -*- coding: utf-8 -*-
"""Build full JLPT N5-N1 Japanese deck shards while preserving English decks and itemId registry.

Usage:
  python scripts/jp_pipeline/build_decks.py --levels n5
  python scripts/jp_pipeline/build_decks.py --levels n5 n4
  python scripts/jp_pipeline/build_decks.py --levels all
"""
import argparse
import json
from collections import Counter
from pathlib import Path

from .linguistics import enrich_linguistics
from .normalize import (
    HOMOGRAPH_WORDS,
    build_ja_read,
    clean_zh_gloss,
    is_clean_zh_meaning,
    kata_to_hira,
    map_jmdict_pos,
    to_simplified,
)
from .sources import (
    ROOT,
    load_curated_overrides,
    load_kaikki_index,
    load_openjlpt_kanji,
    load_openjlpt_vocab,
    load_tatoeba,
)

DECKS_DIR = ROOT / "www" / "decks"
DATA_JS = ROOT / "www" / "data.js"
JA_REG_PATH = ROOT / "data" / "ja" / "item_registry.json"
REPORTS_DIR = ROOT / "docs" / "reports"
JA_LEVEL_ORDER = ["n5", "n4", "n3", "n2", "n1"]

JA_META = {
    "n5": {"name": "JLPT N5", "sub": "入门参考词汇 · {base} 词", "desc": "JLPT N5 参考词库（非官方词表）"},
    "n4": {"name": "JLPT N4", "sub": "基础参考词汇 · {base} 词", "desc": "JLPT N4 参考词库（非官方词表）"},
    "n3": {"name": "JLPT N3", "sub": "中级参考词汇 · {base} 词", "desc": "JLPT N3 参考词库（非官方词表）"},
    "n2": {"name": "JLPT N2", "sub": "中高级参考词汇 · {base} 词", "desc": "JLPT N2 参考词库（非官方词表）"},
    "n1": {"name": "JLPT N1", "sub": "高级参考词汇 · {base} 词", "desc": "JLPT N1 参考词库（非官方词表）"},
}

JA_CAPABILITIES = {
    "hasDerivatives": False,
    "hasOutline": False,
    "hasRareSense": False,
    "hasExamTags": False,
    "hasReadingToggle": True,
    "hasConjugation": True,
    "hasTransitivity": True,
    "hasCumulativeScope": True,
}


def load_registry():
    if JA_REG_PATH.exists():
        return json.loads(JA_REG_PATH.read_text(encoding="utf-8"))
    return {"schemaVersion": 1, "registryVersion": 1, "lang": "ja", "nextId": 0, "items": {}}


def assign_id(reg, key: str) -> int:
    items = reg["items"]
    if key in items:
        return items[key]
    nid = reg["nextId"]
    items[key] = nid
    reg["nextId"] = nid + 1
    return nid


def pick_kaikki_glosses(w: str, r: str, by_wr, by_w, by_r=None):
    r_hira = kata_to_hira(r)
    cands = []
    # 1. Exact (headword, reading) match is highest precision
    if (w, r_hira) in by_wr:
        cands.extend(by_wr[(w, r_hira)])
    # 2. Exact headword match
    if w in by_w:
        cands.extend(by_w[w])
    # 3. Reading match ONLY when headword itself is pure kana (avoids 八/はち->蜂, 白/しろ->する命令形, 半/はん->さん)
    if not cands and w == r and r in by_w:
        cands.extend(by_w[r])
    # 4. Suru-verb stem & polite prefix fallbacks
    if not cands and w.endswith("する") and len(w) > 2:
        stem = w[:-2]
        stem_r = r[:-2] if r.endswith("する") else r
        cands.extend(by_wr.get((stem, kata_to_hira(stem_r))) or by_w.get(stem) or ([] if stem != stem_r else by_w.get(stem_r) or []))
    if not cands and len(w) >= 2 and w[0] in ("お", "ご", "御"):
        stem = w[1:]
        stem_r = r[1:] if len(r) >= 2 and r[0] in ("お", "ご") else r
        cands.extend(by_wr.get((stem, kata_to_hira(stem_r))) or by_w.get(stem) or ([] if stem != stem_r else by_w.get(stem_r) or []))
    # 5. Unique reading-only fallback only for longer non-homograph words when no kanji hit exists
    if not cands and by_r and len(r_hira) >= 3 and r_hira in by_r and len(by_r[r_hira]) == 1 and w not in HOMOGRAPH_WORDS:
        cands.extend(by_r[r_hira])

    cands = sorted(cands, key=lambda h: 0 if h["src"] == "kaikki-zh-simp" else 1)
    glosses = []
    src_used = ""
    for h in cands:
        for g in h["glosses"]:
            if g not in glosses:
                glosses.append(g)
                if not src_used:
                    src_used = h["src"]
        if len(glosses) >= 4:
            break
    return glosses, src_used


def pick_tatoeba_example(rec: dict, tat: dict):
    """Find best verified Tatoeba jpn-cmn (or 2-hop jpn-eng-cmn) sentence matching this word safely."""
    w = (rec.get("word") or "").strip()
    r = (rec.get("reading") or "").strip()
    pos_tags = [str(p).lower() for p in (rec.get("pos") or [])]
    jpn_cmn = tat["jpn_cmn"]
    jpn_cmn_indirect = tat.get("jpn_cmn_indirect") or {}
    jpn_sents = tat["jpn_sents"]
    cmn_sents = tat["cmn_sents"]
    jpn_audio = tat["jpn_audio"]

    # 1. OpenJLPT pre-selected tatoeba_ids: direct jpn-cmn first
    for ex in rec.get("examples") or []:
        tid = ex.get("tatoeba_id")
        if tid and tid in jpn_cmn:
            cids = jpn_cmn[tid]
            zh = next((cmn_sents[c] for c in cids if c in cmn_sents), None)
            if zh:
                ja = ex.get("ja") or jpn_sents.get(tid) or ""
                furi = ex.get("furigana") or ""
                return {
                    "ja": ja,
                    "jaRead": build_ja_read(ja, furi),
                    "ruby": furi or ja,
                    "zh": zh,
                    "tatoebaId": tid,
                    "src": "tatoeba-direct",
                    "license": "CC BY 2.0 FR",
                }, jpn_audio.get(tid)

    # 2. OpenJLPT pre-selected tatoeba_ids: verified 2-hop jpn-eng-cmn
    for ex in rec.get("examples") or []:
        tid = ex.get("tatoeba_id")
        if tid and tid in jpn_cmn_indirect:
            cids = jpn_cmn_indirect[tid]
            zh = next((cmn_sents[c] for c in cids if c in cmn_sents), None)
            if zh:
                ja = ex.get("ja") or jpn_sents.get(tid) or ""
                furi = ex.get("furigana") or ""
                return {
                    "ja": ja,
                    "jaRead": build_ja_read(ja, furi),
                    "ruby": furi or ja,
                    "zh": zh,
                    "tatoebaId": tid,
                    "src": "tatoeba-indirect",
                    "license": "CC BY 2.0 FR",
                }, jpn_audio.get(tid)

    # 3. Guard homographs: don't blindly substring-match ambiguous kanji in Tatoeba corpus!
    if w in HOMOGRAPH_WORDS:
        return None, None

    # 4. Search Tatoeba corpus by exact headword (len>=2) first, then safe kanji verb/adj stem (len>=2)
    needles = []
    if len(w) >= 2:
        needles.append(w)
    elif len(r) >= 2:
        needles.append(r)
    is_verb_or_adj = any(t.startswith("v5") or t.startswith("v1") or t in ("adj-i", "adj-ix") for t in pos_tags)
    if is_verb_or_adj and len(w) >= 3:
        stem = w[:-1]
        if len(stem) >= 2 and stem not in needles:
            needles.append(stem)

    for needle in needles:
        is_kata_needle = bool(needle) and all(("\u30a0" <= ch <= "\u30ff") or ch == "ー" for ch in needle)
        for row in tat["searchable"]:
            jid, ja, zh = row[0], row[1], row[2]
            is_direct = row[4] if len(row) > 4 else True
            pos = ja.find(needle)
            if pos < 0:
                continue
            if is_kata_needle:
                # Reject katakana substring collisions (e.g. トン inside ボストン, ペット inside カーペット, プロ inside エプロン)
                found_bound = False
                start = pos
                while start >= 0:
                    end = start + len(needle)
                    prev_ch = ja[start - 1] if start > 0 else ""
                    next_ch = ja[end] if end < len(ja) else ""
                    if not (("\u30a0" <= prev_ch <= "\u30ff") or prev_ch == "ー") and not (
                        ("\u30a0" <= next_ch <= "\u30ff") or next_ch == "ー"
                    ):
                        found_bound = True
                        break
                    start = ja.find(needle, start + 1)
                if not found_bound:
                    continue
            return {
                "ja": ja,
                "jaRead": ja,
                "ruby": ja,
                "zh": zh,
                "tatoebaId": jid,
                "src": "tatoeba-matched" if is_direct else "tatoeba-indirect",
                "license": "CC BY 2.0 FR",
            }, jpn_audio.get(jid)
    return None, None


def write_v3_shard(path: Path, deck_id: str, lang: str, reg_ver: int, words: list):
    payload = {
        "id": deck_id,
        "lang": lang,
        "dataVersion": 3,
        "registryVersion": reg_ver,
        "words": words,
    }
    encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    js = (
        "(window.__VP_REGISTER_DECK__||function(id,p){"
        "window.KV_DECK_SHARDS=window.KV_DECK_SHARDS||{};"
        "window.KV_DECK_SHARDS[id]=p;"
        f'}})("{deck_id}",{encoded});\n'
    )
    path.write_text(js, encoding="utf-8", newline="\n")


def update_data_js_manifest(updated_ja_meta: dict, reg_ver: int):
    """Update ONLY Japanese deck entries in www/data.js, leaving English KV_WORDS & English decks untouched."""
    raw = DATA_JS.read_text(encoding="utf-8")
    dec = json.JSONDecoder()
    i_decks = raw.find("window.KV_DECKS=")
    assert i_decks >= 0, "Missing window.KV_DECKS="
    decks_arr, _ = dec.raw_decode(raw[i_decks + len("window.KV_DECKS="):].lstrip())
    rest_start = raw.find("window.KV_WORDS=")
    assert rest_start >= 0, "Missing window.KV_WORDS="
    rest = raw[rest_start:]

    new_decks = []
    for d in decks_arr:
        if d.get("lang") == "ja" and d["id"] in updated_ja_meta:
            new_decks.append(updated_ja_meta[d["id"]])
        else:
            new_decks.append(d)

    decks_json = json.dumps(new_decks, ensure_ascii=False, separators=(",", ":"))
    DATA_JS.write_text(f"window.KV_DECKS={decks_json};\n{rest}", encoding="utf-8", newline="\n")


def write_quality_report(level: str, entries: list, missing_zh: list, missing_ex: list, dup_keys: list, audio_hits: int):
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    total = len(entries)
    unique_ids = len({e["id"] for e in entries})
    reading_ok = sum(1 for e in entries if e.get("r"))
    zh_ok = sum(1 for e in entries if is_clean_zh_meaning(e.get("m", "")))
    ex_ok = sum(1 for e in entries if any(s.get("e") for s in (e.get("s") or [])))
    morph_ok = sum(1 for e in entries if e.get("morph"))
    poly_cnt = sum(1 for e in entries if len(e.get("s") or []) >= 2)
    src_ok = sum(1 for e in entries if e.get("source") and e.get("license"))
    gloss_src = Counter((e.get("source") or {}).get("gloss", "none") for e in entries)
    ex_src = Counter((e.get("source") or {}).get("example", "none") for e in entries)
    rev_cnt = Counter(e.get("reviewStatus", "draft") for e in entries)

    lines = [
        f"# JLPT {level.upper()} 参考词库数据质量报告",
        "",
        f"- 词条总数：**{total}**",
        f"- 唯一学习项 ID 数：**{unique_ids}**",
        f"- 假名读音覆盖率：**{reading_ok}/{total} ({reading_ok/max(1,total):.1%})**",
        f"- 简体中文核心释义覆盖率：**{zh_ok}/{total} ({zh_ok/max(1,total):.1%})**",
        f"- 双语例句覆盖率：**{ex_ok}/{total} ({ex_ok/max(1,total):.1%})**",
        f"- 构词/用法/辨析覆盖率：**{morph_ok}/{total} ({morph_ok/max(1,total):.1%})**",
        f"- 多义词（≥2 义项）：**{poly_cnt}**",
        f"- 开放许可例句音频元数据命中：**{audio_hits}**",
        f"- 来源与许可可追溯率：**{src_ok}/{total} ({src_ok/max(1,total):.1%})**",
        f"- 重复 `(w, r)` 键数：**{len(dup_keys)}**",
        f"- 待补中文释义：**{len(missing_zh)}**",
        f"- 待补双语例句：**{len(missing_ex)}**",
        "",
        "## 来源分布",
        "",
        f"- 释义来源：{dict(gloss_src)}",
        f"- 例句来源：{dict(ex_src)}",
        f"- 校对状态：{dict(rev_cnt)}",
        "",
    ]
    if missing_zh:
        lines += ["## 仍缺中文释义词条（前 30 条）", ""]
        for m in missing_zh[:30]:
            lines.append(f"- `{m['w']}（{m['r']}）` — {m['en']}")
        lines.append("")
    if missing_ex:
        lines += ["## 仍缺双语例句词条（前 30 条）", ""]
        for m in missing_ex[:30]:
            lines.append(f"- `{m['w']}（{m['r']}）` — {m['m']}")
        lines.append("")

    # Stratified sample (first 10)
    lines += ["## 分层抽样预览（前 10 条）", "", "| ID | 表记 | 读音 | 释义 | 例句 | 来源 | 状态 |", "| ---: | --- | --- | --- | --- | --- | --- |"]
    for e in entries[:10]:
        ex0 = (e.get("s") or [{}])[0].get("e", [{}])[0] if (e.get("s") and e["s"][0].get("e")) else {}
        lines.append(
            f"| {e['id']} | {e['w']} | {e['r']} | {e['m'][:18]} | {(ex0.get('ja') or '')[:16]} | {(e.get('source') or {}).get('gloss','')} | {e.get('reviewStatus','')} |"
        )
    out = REPORTS_DIR / f"ja_{level}_quality.md"
    out.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--levels", nargs="+", default=["n5"], help="Levels to build: n5 n4 n3 n2 n1 or all")
    args = parser.parse_args()
    levels = JA_LEVEL_ORDER if "all" in args.levels else [l.lower() for l in args.levels]

    print("Loading registries & open sources...")
    reg = load_registry()
    overrides = load_curated_overrides(levels)
    kanji_map = load_openjlpt_kanji()
    by_wr, by_w = load_kaikki_index()
    # Build reading index for unambiguous kana/alt-kanji lookups
    by_r = {}
    for (kw, kr), es in by_wr.items():
        if len(kr) >= 2:
            by_r.setdefault(kr, []).extend(es)
    tat = load_tatoeba()
    print(f"Loaded: overrides={len(overrides)}, kanji={len(kanji_map)}, kaikki_w={len(by_w)}, tat_searchable={len(tat['searchable'])}, tat_audio={len(tat['jpn_audio'])}")

    audio_manifest = {}
    updated_meta = {}
    global_seen_wr = {}
    cross_level_dups = []

    for lvl in levels:
        deck_id = f"jlpt-{lvl}"
        oj_items = load_openjlpt_vocab(lvl)
        entries = []
        seen_wr = set()
        dup_keys = []
        missing_zh = []
        missing_ex = []
        audio_hits = 0

        for rec in oj_items:
            w = (rec.get("word") or "").strip()
            r = (rec.get("reading") or "").strip()
            if not w or not r:
                continue
            wr = (w, r)
            if wr in seen_wr:
                dup_keys.append(wr)
                continue
            seen_wr.add(wr)
            if wr in global_seen_wr:
                cross_level_dups.append((wr, global_seen_wr[wr], lvl))
            else:
                global_seen_wr[wr] = lvl

            key = f"{w}|{r}"
            item_id = assign_id(reg, key)
            ov = overrides.get(wr)

            if ov and is_clean_zh_meaning(ov.get("m", "")) and ov.get("s"):
                pos_str, conj, trans = map_jmdict_pos(rec.get("pos"))
                entry = dict(ov)
                entry["id"] = item_id
                entry["i"] = item_id
                entry["key"] = key
                entry["level"] = lvl
                entry["deck"] = deck_id
                entry["k"] = "b"
                entry["d"] = deck_id
                entry["pos"] = entry.get("pos") or (entry["s"][0].get("p") if entry.get("s") else None) or pos_str
                entry["conj"] = entry.get("conj") or conj
                entry["trans"] = entry.get("trans") or trans
                entry["license"] = entry.get("license") or "CC BY-SA 4.0"
                if not entry.get("source"):
                    entry["source"] = {
                        "headword": "OpenJLPT+JMdict",
                        "gloss": "curated-zh",
                        "example": "curated-teaching",
                    }
                if not entry.get("jmdictId") and rec.get("jmdict_id"):
                    entry["jmdictId"] = rec.get("jmdict_id")
                if not entry.get("openjlptId") and rec.get("id"):
                    entry["openjlptId"] = rec.get("id")
                # Mark as curated override
                if not entry.get("reviewStatus"):
                    entry["reviewStatus"] = "reviewed"
                entry = enrich_linguistics(entry, kanji_map)
                entries.append(entry)
                continue

            pos_str, conj, trans = map_jmdict_pos(rec.get("pos"))
            en_gloss = "; ".join((rec.get("meanings") or [])[:3])

            # Gloss: override > Kaikki zh-wiktionary
            m = ""
            gloss_src = "missing"
            senses = []
            if ov and is_clean_zh_meaning(ov.get("m", "")):
                m = to_simplified(ov["m"].strip())
                gloss_src = (ov.get("source") or {}).get("gloss") or "curated-zh"
                if ov.get("s"):
                    senses = ov["s"]
            else:
                k_glosses, k_src = pick_kaikki_glosses(w, r, by_wr, by_w, by_r)
                if k_glosses:
                    m = "；".join(k_glosses[:2])
                    gloss_src = k_src

            # Example: override > Tatoeba direct/matched
            ex_obj, aud_meta = None, None
            ex_src = "missing"
            if ov and ov.get("s") and any(s.get("e") for s in ov["s"]):
                ex_src = (ov.get("source") or {}).get("example") or "curated-teaching"
            else:
                ex_obj, aud_meta = pick_tatoeba_example(rec, tat)
                if ex_obj:
                    ex_src = ex_obj["src"]
                    if aud_meta:
                        audio_hits += 1
                        audio_manifest[f"ex:{aud_meta['sentenceId']}"] = {
                            "url": f"https://tatoeba.org/en/audio/download/{aud_meta['audioId']}",
                            "kind": "human",
                            "verified": True,
                            "username": aud_meta["username"],
                            "license": aud_meta["license"],
                            "attributionUrl": aud_meta["attributionUrl"],
                        }

            if not senses:
                s_entry = {
                    "p": pos_str,
                    "c": m or "",
                    "col": [],
                    "e": [ex_obj] if ex_obj else [],
                }
                senses = [s_entry]
            elif ex_obj and not any(s.get("e") for s in senses):
                senses[0]["e"] = [ex_obj]

            if not is_clean_zh_meaning(m):
                missing_zh.append({"w": w, "r": r, "en": en_gloss})
            if not any(s.get("e") for s in senses):
                missing_ex.append({"w": w, "r": r, "m": m or en_gloss})

            tags = ["homograph"] if w in HOMOGRAPH_WORDS else []
            if ov and ov.get("tags"):
                tags = list(set(tags) | set(ov["tags"]))

            review_status = "reviewed" if (ov and ov.get("reviewStatus") == "reviewed") else (
                "wiktionary-verified" if gloss_src.startswith("kaikki") and ex_obj else "draft"
            )

            entry = {
                "id": item_id,
                "i": item_id,
                "key": key,
                "level": lvl,
                "deck": deck_id,
                "k": "b",
                "d": deck_id,
                "w": w,
                "r": r,
                "alt": (ov.get("alt") if ov else None) or [],
                "pos": (ov.get("pos") if ov else None) or pos_str,
                "conj": (ov.get("conj") if ov else None) or conj,
                "trans": (ov.get("trans") if ov else None) or trans,
                "pair": ov.get("pair") if ov else None,
                "m": m,
                "s": senses,
                "morph": ov.get("morph") if ov else None,
                "note": (ov.get("note") if ov else None) or "",
                "tags": tags,
                "jmdictId": rec.get("jmdict_id"),
                "openjlptId": rec.get("id"),
                "source": {
                    "headword": "OpenJLPT+JMdict",
                    "gloss": gloss_src,
                    "example": ex_src,
                },
                "license": "CC BY-SA 4.0",
                "reviewStatus": review_status,
            }
            if not is_clean_zh_meaning(m) and en_gloss:
                entry["enFallback"] = en_gloss
            entry = enrich_linguistics(entry, kanji_map)
            entries.append(entry)

        # Write deck shard
        shard_path = DECKS_DIR / f"{deck_id}.js"
        write_v3_shard(shard_path, deck_id, "ja", reg["registryVersion"], entries)

        # Prepare manifest entry
        meta = JA_META[lvl]
        caps = dict(JA_CAPABILITIES)
        caps["hasCumulativeScope"] = lvl != "n5"
        updated_meta[deck_id] = {
            "id": deck_id,
            "lang": "ja",
            "level": lvl,
            "name": meta["name"],
            "sub": meta["sub"].format(base=len(entries)),
            "desc": meta["desc"],
            "count": len(entries),
            "base": len(entries),
            "deriv": 0,
            "hasOutline": False,
            "ready": True,
            "public": True,
            "dataVersion": 3,
            "registryVersion": reg["registryVersion"],
            "capabilities": caps,
        }

        rpt = write_quality_report(lvl, entries, missing_zh, missing_ex, dup_keys, audio_hits)
        print(
            f"[{lvl.upper()}] entries={len(entries)}, missing_zh={len(missing_zh)}, "
            f"missing_ex={len(missing_ex)}, audio_hits={audio_hits}, dups={len(dup_keys)} -> {rpt.relative_to(ROOT)}"
        )

    # Save updated append-only registry
    JA_REG_PATH.write_text(json.dumps(reg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")

    # Save open-licensed Tatoeba audio manifest (lazy-loaded on Japanese switch)
    existing_audio = {}
    aud_js = DECKS_DIR / "ja_audio_manifest.js"
    if aud_js.exists():
        raw_a = aud_js.read_text(encoding="utf-8")
        idx = raw_a.find("registerAudioManifest(\"ja\",")
        if idx >= 0:
            dec = json.JSONDecoder()
            try:
                existing_audio, _ = dec.raw_decode(raw_a[idx + len('registerAudioManifest("ja",'):].lstrip())
            except Exception:
                pass
    existing_audio.update(audio_manifest)
    # Merge verified Wikimedia Commons WaniKani/Tofugu CC BY-SA 4.0 human word pronunciations
    wm_fp = ROOT / "data" / "ja" / "wikimedia_audio_verified.json"
    if wm_fp.exists():
        try:
            wm_data = json.loads(wm_fp.read_text(encoding="utf-8"))
            wm_items = wm_data.get("items") if isinstance(wm_data, dict) else {}
            if isinstance(wm_items, dict):
                for k, v in wm_items.items():
                    if isinstance(v, dict) and v.get("verified") and v.get("url"):
                        existing_audio[k] = v
        except Exception as e:
            print(f"[warn] Failed to merge wikimedia_audio_verified.json: {e}")
    aud_js.write_text(
        "if(window.VocabAudio)window.VocabAudio.registerAudioManifest(\"ja\","
        + json.dumps(existing_audio, ensure_ascii=False, separators=(",", ":"))
        + ");\n",
        encoding="utf-8",
        newline="\n",
    )

    update_data_js_manifest(updated_meta, reg["registryVersion"])
    print(f"Updated registry nextId={reg['nextId']}, audio_manifest={len(existing_audio)}, cross_level_dups={len(cross_level_dups)}")


if __name__ == "__main__":
    main()
