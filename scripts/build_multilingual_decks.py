# -*- coding: utf-8 -*-
"""Build multilingual v3 deck shards and append-only itemId registries.

Idempotent: reads English shards in either legacy `window.KV_DECK_WORDS=` format
or v3 `__VP_REGISTER_DECK__` format.
Outputs:
  data/en/item_registry.json
  data/ja/item_registry.json
  www/decks/{kaoyan,cet4,cet6,ielts,toefl,gre}.js  (v3 __VP_REGISTER_DECK__)
  www/decks/jlpt-{n5,n4,n3,n2,n1}.js              (v3 __VP_REGISTER_DECK__)
  www/decks/en_v2_pos_map.js                      (lazy migration lookup map)
  www/data.js                                     (KV_DECKS + KV_WORDS + KV_DECK_SHARDS)
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DECKS_DIR = ROOT / "www" / "decks"
EN_DECK_ORDER = ["kaoyan", "cet4", "cet6", "ielts", "toefl", "gre"]
JA_LEVELS = ["n5", "n4", "n3", "n2", "n1"]

EN_META = {
    "kaoyan": {
        "name": "考研英语",
        "level": "kaoyan",
        "sub": "大纲 5500 词 + 派生词形",
        "desc": "考研英语（一/二）大纲词汇，含同根派生与词形变化",
        "hasOutline": True,
    },
    "cet4": {
        "name": "四级",
        "level": "cet4",
        "sub": "CET-4 {base} 词 + 派生词形",
        "desc": "CET-4 核心词汇",
        "hasOutline": True,
    },
    "cet6": {
        "name": "六级",
        "level": "cet6",
        "sub": "CET-6 {base} 词 + 派生词形",
        "desc": "CET-6 核心词汇",
        "hasOutline": True,
    },
    "ielts": {
        "name": "雅思",
        "level": "ielts",
        "sub": "IELTS {base} 词 + 派生词形",
        "desc": "IELTS 核心词汇",
        "hasOutline": False,
    },
    "toefl": {
        "name": "托福",
        "level": "toefl",
        "sub": "TOEFL {base} 词 + 派生词形",
        "desc": "TOEFL 核心词汇",
        "hasOutline": False,
    },
    "gre": {
        "name": "GRE",
        "level": "gre",
        "sub": "GRE {base} 词 + 派生词形",
        "desc": "GRE 核心词汇",
        "hasOutline": False,
    },
}

JA_META = {
    "n5": {"name": "JLPT N5", "sub": "入门 · 试学参考词库", "desc": "JLPT N5 参考词库（非官方词表）"},
    "n4": {"name": "JLPT N4", "sub": "基础 · 试学参考词库", "desc": "JLPT N4 参考词库（非官方词表）"},
    "n3": {"name": "JLPT N3", "sub": "中级 · 试学参考词库", "desc": "JLPT N3 参考词库（非官方词表）"},
    "n2": {"name": "JLPT N2", "sub": "中高级 · 试学参考词库", "desc": "JLPT N2 参考词库（非官方词表）"},
    "n1": {"name": "JLPT N1", "sub": "高级 · 试学参考词库", "desc": "JLPT N1 参考词库（非官方词表）"},
}

EN_CAPABILITIES = {
    "hasDerivatives": True,
    "hasOutline": True,
    "hasRareSense": True,
    "hasExamTags": True,
    "hasReadingToggle": False,
    "hasConjugation": False,
    "hasTransitivity": False,
    "hasCumulativeScope": False,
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


def parse_deck_shard(path: Path):
    """Parse either legacy `window.KV_DECK_WORDS=[...]` or v3 `__VP_REGISTER_DECK__`."""
    raw = path.read_text(encoding="utf-8")
    dec = json.JSONDecoder()
    marker_legacy = "window.KV_DECK_WORDS="
    idx = raw.find(marker_legacy)
    if idx >= 0:
        arr, _ = dec.raw_decode(raw[idx + len(marker_legacy):].lstrip())
        return arr

    # v3 format: ...("deckId",{...});
    marker_v3 = "__VP_REGISTER_DECK__"
    v3_idx = raw.find(marker_v3)
    if v3_idx >= 0:
        obj_start = raw.find('"words":', v3_idx)
        # Parse payload object starting after `("deckId",`
        call_idx = raw.find("),", v3_idx)
        if call_idx >= 0:
            # Find the second argument object start `{` after `),"`
            comma_idx = raw.find(",", raw.find('("', v3_idx))
            brace_idx = raw.find("{", comma_idx)
            obj, _ = dec.raw_decode(raw[brace_idx:])
            return obj["words"]
    raise ValueError(f"Unrecognized shard format in {path}")


def load_or_init_registry(path: Path, lang: str):
    if path.exists():
        reg = json.loads(path.read_text(encoding="utf-8"))
        assert reg.get("lang") == lang
        return reg
    return {
        "schemaVersion": 1,
        "registryVersion": 1,
        "lang": lang,
        "nextId": 0,
        "items": {},
    }


def assign_id(reg, key: str) -> int:
    items = reg["items"]
    if key in items:
        return items[key]
    new_id = reg["nextId"]
    items[key] = new_id
    reg["nextId"] = new_id + 1
    return new_id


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
    path.write_text(js, encoding="utf-8")


def main():
    DECKS_DIR.mkdir(parents=True, exist_ok=True)
    en_reg_path = ROOT / "data" / "en" / "item_registry.json"
    ja_reg_path = ROOT / "data" / "ja" / "item_registry.json"
    en_reg_path.parent.mkdir(parents=True, exist_ok=True)
    ja_reg_path.parent.mkdir(parents=True, exist_ok=True)

    en_reg = load_or_init_registry(en_reg_path, "en")
    ja_reg = load_or_init_registry(ja_reg_path, "ja")

    # 1. Process English decks
    all_decks_manifest = []
    kaoyan_words = None
    en_shards = {}
    for deck_id in EN_DECK_ORDER:
        shard_path = DECKS_DIR / f"{deck_id}.js"
        words = parse_deck_shard(shard_path)
        for x in words:
            norm_key = x["w"].strip().lower()
            item_id = assign_id(en_reg, norm_key)
            x["id"] = item_id
            x["i"] = item_id
        en_shards[deck_id] = words
        if deck_id == "kaoyan":
            kaoyan_words = words
        base_cnt = sum(1 for x in words if x.get("k") == "b")
        deriv_cnt = sum(1 for x in words if x.get("k") == "d")
        meta = EN_META[deck_id]
        caps = dict(EN_CAPABILITIES)
        caps["hasOutline"] = meta["hasOutline"]
        all_decks_manifest.append({
            "id": deck_id,
            "lang": "en",
            "level": meta["level"],
            "name": meta["name"],
            "sub": meta["sub"].format(base=base_cnt),
            "desc": meta["desc"],
            "count": len(words),
            "base": base_cnt,
            "deriv": deriv_cnt,
            "hasOutline": meta["hasOutline"],
            "ready": True,
            "public": True,
            "dataVersion": 3,
            "registryVersion": en_reg["registryVersion"],
            "capabilities": caps,
        })
        write_v3_shard(shard_path, deck_id, "en", en_reg["registryVersion"], words)

    # Save English registry
    en_reg_path.write_text(
        json.dumps(en_reg, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )

    # 2. Process Japanese trial sample decks
    sample_path = ROOT / "data" / "ja" / "sample_100.json"
    sample = json.loads(sample_path.read_text(encoding="utf-8"))
    ja_by_level = {lvl: [] for lvl in JA_LEVELS}
    for entry in sample["items"]:
        key = entry["key"]
        item_id = assign_id(ja_reg, key)
        rec = dict(entry)
        rec["id"] = item_id
        rec["i"] = item_id
        rec["k"] = "b"
        rec["d"] = f"jlpt-{entry['level']}"
        ja_by_level[entry["level"]].append(rec)

    ja_reg_path.write_text(
        json.dumps(ja_reg, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    for lvl in JA_LEVELS:
        deck_id = f"jlpt-{lvl}"
        words = ja_by_level[lvl]
        meta = JA_META[lvl]
        caps = dict(JA_CAPABILITIES)
        caps["hasCumulativeScope"] = lvl != "n5"
        shard_path = DECKS_DIR / f"{deck_id}.js"
        write_v3_shard(shard_path, deck_id, "ja", ja_reg["registryVersion"], words)
        all_decks_manifest.append({
            "id": deck_id,
            "lang": "ja",
            "level": lvl,
            "name": meta["name"],
            "sub": meta["sub"],
            "desc": meta["desc"],
            "count": len(words),
            "base": len(words),
            "deriv": 0,
            "hasOutline": False,
            "ready": True,
            "public": True,
            "trial": True,
            "dataVersion": 3,
            "registryVersion": ja_reg["registryVersion"],
            "capabilities": caps,
        })

    # 3. Emit lazy-loaded migration map JS
    pos_map_path = ROOT / "data" / "migration" / "en_v2_pos_map.json"
    pos_map_raw = pos_map_path.read_text(encoding="utf-8").strip()
    en_pos_js = DECKS_DIR / "en_v2_pos_map.js"
    en_pos_js.write_text(f"window.KV_EN_V2_POS_MAP={pos_map_raw};\n", encoding="utf-8")

    # 4. Write www/data.js (preserves KV_WORDS for perf.js / single.js + registers kaoyan shard)
    decks_json = json.dumps(all_decks_manifest, ensure_ascii=False, separators=(",", ":"))
    kaoyan_json = json.dumps(kaoyan_words, ensure_ascii=False, separators=(",", ":"))
    data_js = (
        f"window.KV_DECKS={decks_json};\n"
        f"window.KV_WORDS={kaoyan_json};\n"
        "window.KV_DECK_SHARDS=window.KV_DECK_SHARDS||{};\n"
        f'window.KV_DECK_SHARDS["kaoyan"]={{"id":"kaoyan","lang":"en","dataVersion":3,"registryVersion":{en_reg["registryVersion"]},"words":window.KV_WORDS}};\n'
    )
    (ROOT / "www" / "data.js").write_text(data_js, encoding="utf-8")

    # 5. Integrity assertions
    en_abandon = {d: next(x["id"] for x in en_shards[d] if x["w"].lower() == "abandon") for d in EN_DECK_ORDER}
    assert len(set(en_abandon.values())) == 1, f"abandon id mismatch: {en_abandon}"
    en_credit = next(x["id"] for x in en_shards["kaoyan"] if x["w"].lower() == "credit")
    en_cred = next(x["id"] for x in en_shards["kaoyan"] if x["w"].lower() == "credibility")
    assert en_credit != en_cred
    ja_aku = ja_reg["items"]["開く|あく"]
    ja_hiraku = ja_reg["items"]["開く|ひらく"]
    assert ja_aku != ja_hiraku

    print(f"EN registry: {en_reg['nextId']} unique itemIds (abandon={next(iter(en_abandon.values()))}, credit={en_credit}, credibility={en_cred})")
    print(f"JA registry: {ja_reg['nextId']} unique itemIds (開く|あく={ja_aku}, 開く|ひらく={ja_hiraku})")
    print(f"Wrote www/data.js ({(ROOT / 'www' / 'data.js').stat().st_size / 1e6:.2f} MB) and 11 deck shards + en_v2_pos_map.js")


if __name__ == "__main__":
    main()
