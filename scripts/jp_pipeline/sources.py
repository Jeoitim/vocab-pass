# -*- coding: utf-8 -*-
"""Data loaders for OpenJLPT, Kaikki Chinese Wiktionary, Tatoeba, and curated overrides."""
import bz2
import json
from collections import defaultdict
from pathlib import Path

from .normalize import clean_zh_gloss, kata_to_hira, to_simplified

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
                for sense in obj.get("senses") or []:
                    for g in sense.get("glosses") or []:
                        cg = clean_zh_gloss(g)
                        if cg and cg not in glosses:
                            glosses.append(cg)
                if not glosses:
                    continue
                pos = (obj.get("pos") or "").strip()
                # Extract readings from forms/sounds if present
                readings = set()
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

    needed_cmn = {cid for cids in jpn_cmn.values() for cid in cids}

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

    # Only keep jpn sentences that actually have a Chinese translation link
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
                    if sid in jpn_cmn:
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

    # Build quick substring search list of short, clean jpn-cmn pairs
    searchable = []
    for jid, cids in jpn_cmn.items():
        ja = jpn_sents.get(jid)
        if not ja or not (5 <= len(ja) <= 36):
            continue
        zh = next((cmn_sents[c] for c in cids if c in cmn_sents), None)
        if not zh:
            continue
        searchable.append((jid, ja, zh, jid in jpn_audio))
    # Prefer sentences with open-licensed audio, then shorter learner-friendly length
    searchable.sort(key=lambda x: (0 if x[3] else 1, abs(len(x[1]) - 16)))

    return {
        "jpn_cmn": jpn_cmn,
        "jpn_sents": jpn_sents,
        "cmn_sents": cmn_sents,
        "jpn_audio": jpn_audio,
        "searchable": searchable,
    }


def load_curated_overrides():
    """Load sample_100.json + all data/ja/overrides/*.json keyed by (w, r)."""
    out = {}
    sample_fp = ROOT / "data" / "ja" / "sample_100.json"
    if sample_fp.exists():
        data = json.loads(sample_fp.read_text(encoding="utf-8"))
        for it in data.get("items") or []:
            out[(it["w"], it["r"])] = dict(it)

    if OVERRIDES_DIR.exists():
        for fp in sorted(OVERRIDES_DIR.glob("*.json")):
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
