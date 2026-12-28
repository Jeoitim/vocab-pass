# -*- coding: utf-8 -*-
"""Data loaders for OpenJLPT, Kaikki Chinese Wiktionary, Tatoeba, and curated overrides."""
import bz2
import json
import re
from collections import defaultdict
from pathlib import Path

from .normalize import clean_zh_gloss, kata_to_hira, to_simplified

LEADING_READING_BRACKET_RE = re.compile(r"^【([\u3040-\u30ff・ー\s]{1,24})】\s*")

ROOT = Path(__file__).resolve().parent.parent.parent
RAW_JA = ROOT / "data" / "raw" / "ja"
OVERRIDES_DIR = ROOT / "data" / "ja" / "overrides"

OPEN_AUDIO_LICENSES = ("cc by", "cc-by", "cc0", "public domain", "pd")


def is_open_audio_license(lic: str) -> bool:
    s = (lic or "").strip().lower()
    if not s:
        return False
    # Strictly exclude NC / ND restrictions
    if "nc" in s or "nd" in s:
        return False
    return any(tok in s for tok in OPEN_AUDIO_LICENSES)


def load_openjlpt_vocab(level: str):
    fp = RAW_JA / "openjlpt" / f"{level}.json"
    return json.loads(fp.read_text(encoding="utf-8"))


def load_openjlpt_kanji():
    """Return {kanji_char: {meanings, onyomi, kunyomi, level, strokes}}."""
    out = {}
    kdir = RAW_JA / "openjlpt" / "kanji"
    if not kdir.exists():
        return out
    for lvl in ["n5", "n4", "n3", "n2", "n1"]:
        fp = kdir / f"{lvl}.json"
        if not fp.exists():
            continue
        for rec in json.loads(fp.read_text(encoding="utf-8")):
            ch = rec.get("character") or rec.get("kanji")
            if ch and ch not in out:
                out[ch] = rec
    return out


def load_kaikki_index():
    """Stream Kaikki Simplified + Traditional JSONL dumps and index clean Chinese glosses.

    Returns (by_wr, by_w) where each value is a list of {'glosses': [...], 'pos': str, 'src': str}.
    """
    by_wr = defaultdict(list)
    by_w = defaultdict(list)
    kai_dir = RAW_JA / "kaikki"
    for fname, src_tag in [
        ("zh_ja_simp.jsonl", "kaikki-zh-simp"),
        ("zh_ja_trad.jsonl", "kaikki-zh-trad"),
    ]:
        fp = kai_dir / fname
        if not fp.exists():
            continue
        with open(fp, "r", encoding="utf-8") as f:
            for line in f:
                if not line.strip():
                    continue
                try:
                    obj = json.loads(line)
                except Exception:
                    continue
                word = (obj.get("word") or "").strip()
                if not word:
                    continue
                glosses = []
                extracted_readings = set()
                for sense in obj.get("senses") or []:
                    for g in sense.get("glosses") or []:
                        raw_g = (g or "").strip()
                        # Recover valid reading-tagged glosses such as "【いのち】生命，一生，壽命，命運。"
                        m_rb = LEADING_READING_BRACKET_RE.match(raw_g)
                        if m_rb:
                            r_tok = re.split(r"[・\s]+", m_rb.group(1).strip())[0]
                            if r_tok and all(("\u3040" <= ch <= "\u309f") or ("\u30a0" <= ch <= "\u30ff") or ch == "ー" for ch in r_tok):
                                extracted_readings.add(kata_to_hira(r_tok))
                            raw_g = raw_g[m_rb.end():].strip()
                        cg = clean_zh_gloss(raw_g)
                        if cg and cg not in glosses:
                            glosses.append(cg)
                if not glosses:
                    continue
                pos = (obj.get("pos") or "").strip()
                # Extract readings from forms/sounds if present
                readings = set(extracted_readings)
                for fm in obj.get("forms") or []:
                    tags = fm.get("tags") or []
                    if any(t in ("hiragana", "katakana", "kana", "transliteration") for t in tags):
                        r = (fm.get("form") or "").strip()
                        if r:
                            readings.add(kata_to_hira(r))
                for snd in obj.get("sounds") or []:
                    r = (snd.get("hiragana") or snd.get("kana") or "").strip()
                    if r:
                        readings.add(kata_to_hira(r))
                entry = {"glosses": glosses[:6], "pos": pos, "src": src_tag}
                by_w[word].append(entry)
                for r in readings:
                    by_wr[(word, r)].append(entry)
    return by_wr, by_w


def load_tatoeba():
    """Load Tatoeba jpn-cmn links, jpn sentences, cmn sentences, and open-licensed audio."""
    tat_dir = RAW_JA / "tatoeba"
    jpn_cmn = defaultdict(list)
    jpn_cmn_indirect = defaultdict(list)
    jpn_sents = {}
    cmn_sents = {}
    jpn_audio = {}

    links_fp = tat_dir / "jpn-cmn_links.tsv.bz2"
    if links_fp.exists():
        with bz2.open(links_fp, "rt", encoding="utf-8") as f:
            for line in f:
                parts = line.rstrip("\n").split("\t")
                if len(parts) >= 2:
                    try:
                        jpn_cmn[int(parts[0])].append(int(parts[1]))
                    except ValueError:
                        continue

    # Optional 2-hop Tatoeba links: jpn -> eng -> cmn (strictly verified ID chain)
    eng_cmn = defaultdict(list)
    ec_fp = tat_dir / "eng-cmn_links.tsv.bz2"
    if ec_fp.exists():
        with bz2.open(ec_fp, "rt", encoding="utf-8") as f:
            for line in f:
                parts = line.rstrip("\n").split("\t")
                if len(parts) >= 2:
                    try:
                        eng_cmn[int(parts[0])].append(int(parts[1]))
                    except ValueError:
                        continue

    je_fp = tat_dir / "jpn-eng_links.tsv.bz2"
    if je_fp.exists() and eng_cmn:
        with bz2.open(je_fp, "rt", encoding="utf-8") as f:
            for line in f:
                parts = line.rstrip("\n").split("\t")
                if len(parts) >= 2:
                    try:
                        jid, eid = int(parts[0]), int(parts[1])
                    except ValueError:
                        continue
                    if jid in jpn_cmn or eid not in eng_cmn:
                        continue
                    cids = eng_cmn[eid]
                    if cids:
                        if len(jpn_cmn_indirect[jid]) < 2:
                            jpn_cmn_indirect[jid].extend(cids[:2])

    needed_cmn = {cid for cids in jpn_cmn.values() for cid in cids} | {
        cid for cids in jpn_cmn_indirect.values() for cid in cids
    }

    cmn_fp = tat_dir / "cmn_sentences.tsv.bz2"
    if cmn_fp.exists():
        with bz2.open(cmn_fp, "rt", encoding="utf-8") as f:
            for line in f:
                parts = line.rstrip("\n").split("\t")
                if len(parts) >= 3:
                    try:
                        sid = int(parts[0])
                    except ValueError:
                        continue
                    if sid in needed_cmn:
                        cmn_sents[sid] = to_simplified(parts[2].strip())

    # Only keep jpn sentences that actually have a direct or 2-hop Chinese translation link
    jpn_fp = tat_dir / "jpn_sentences_detailed.tsv.bz2"
    if jpn_fp.exists():
        with bz2.open(jpn_fp, "rt", encoding="utf-8") as f:
            for line in f:
                parts = line.rstrip("\n").split("\t")
                if len(parts) >= 3:
                    try:
                        sid = int(parts[0])
                    except ValueError:
                        continue
                    if sid in jpn_cmn or sid in jpn_cmn_indirect:
                        jpn_sents[sid] = parts[2].strip()

    # Load audio metadata with STRICT open-license check
    aud_fp = tat_dir / "jpn_sentences_with_audio.tsv.bz2"
    if aud_fp.exists():
        with bz2.open(aud_fp, "rt", encoding="utf-8") as f:
            for line in f:
                parts = line.rstrip("\n").split("\t")
                if len(parts) < 4:
                    continue
                try:
                    sid = int(parts[0])
                    audio_id = int(parts[1])
                except ValueError:
                    continue
                username = parts[2].strip()
                lic = parts[3].strip()
                if not is_open_audio_license(lic):
                    continue
                if sid not in jpn_audio:
                    jpn_audio[sid] = {
                        "sentenceId": sid,
                        "audioId": audio_id,
                        "username": username,
                        "license": lic,
                        "attributionUrl": parts[4].strip() if len(parts) > 4 else "",
                    }

    # Build quick substring search list of short, clean jpn-cmn pairs (direct + 2-hop)
    searchable = []
    for src_map, is_direct in ((jpn_cmn, True), (jpn_cmn_indirect, False)):
        for jid, cids in src_map.items():
            ja = jpn_sents.get(jid)
            if not ja or not (5 <= len(ja) <= 48):
                continue
            zh = next((cmn_sents[c] for c in cids if c in cmn_sents), None)
            if not zh:
                continue
            searchable.append((jid, ja, zh, jid in jpn_audio, is_direct))
    # Prefer open-licensed audio, then direct jpn-cmn links, then concise learner-friendly length
    searchable.sort(key=lambda x: (0 if x[3] else 1, 0 if x[4] else 1, abs(len(x[1]) - 18)))

    return {
        "jpn_cmn": jpn_cmn,
        "jpn_cmn_indirect": jpn_cmn_indirect,
        "jpn_sents": jpn_sents,
        "cmn_sents": cmn_sents,
        "jpn_audio": jpn_audio,
        "searchable": searchable,
    }


def load_curated_overrides(levels=None):
    """Load sample_100.json + matching data/ja/overrides/*.json keyed by (w, r)."""
    out = {}
    sample_fp = ROOT / "data" / "ja" / "sample_100.json"
    if sample_fp.exists():
        data = json.loads(sample_fp.read_text(encoding="utf-8"))
        for it in data.get("items") or []:
            out[(it["w"], it["r"])] = dict(it)

    allowed = {l.lower() for l in levels} if levels else None
    if OVERRIDES_DIR.exists():
        for fp in sorted(OVERRIDES_DIR.glob("*.json")):
            if allowed and any(fp.name.lower().startswith(p + "_") for p in ("n5", "n4", "n3", "n2", "n1")):
                lvl_prefix = fp.name.lower().split("_", 1)[0]
                if lvl_prefix not in allowed:
                    continue
            data = json.loads(fp.read_text(encoding="utf-8"))
            items = data.get("items") if isinstance(data, dict) else data
            for it in (items or []):
                key = (it["w"], it["r"])
                if key in out:
                    merged = dict(out[key])
                    for k, v in it.items():
                        if v is None:
                            continue
                        if k == "source" and isinstance(v, dict) and isinstance(merged.get("source"), dict):
                            ms = dict(merged["source"])
                            ms.update(v)
                            merged["source"] = ms
                        else:
                            merged[k] = v
                    out[key] = merged
                else:
                    out[key] = dict(it)
    return out
