# -*- coding: utf-8 -*-
"""Freeze legacy English v2 six-deck positional mappings for P1 migration.

Reads www/data.js and www/decks/{kaoyan,cet4,cet6,ielts,toefl,gre}.js and outputs:
  data/migration/en_v2_legacy_manifest.json
  data/migration/en_v2_pos_map.json
"""
import hashlib
import json
import os
import re
from collections import defaultdict
from pathlib import Path

BASELINE_COMMIT = "45c8265"
DECK_ORDER = ["kaoyan", "cet4", "cet6", "ielts", "toefl", "gre"]


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def parse_js_assignment(path: Path, var_name: str):
    raw = path.read_text(encoding="utf-8")
    prefix = f"window.{var_name}="
    idx = raw.find(prefix)
    if idx < 0:
        raise ValueError(f"{path}: missing {prefix}")
    sub = raw[idx + len(prefix):]
    dec = json.JSONDecoder()
    obj, _ = dec.raw_decode(sub.lstrip())
    return obj


def main():
    root = Path(__file__).resolve().parent.parent
    data_js = root / "www" / "data.js"
    decks_meta = parse_js_assignment(data_js, "KV_DECKS")
    meta_by_id = {d["id"]: d for d in decks_meta}

    out_dir = root / "data" / "migration"
    out_dir.mkdir(parents=True, exist_ok=True)

    shard_records = {}
    deck_summaries = []
    word_to_decks = defaultdict(set)
    all_words_set = set()
    max_len = 0
    total_entries = 0

    for deck_id in DECK_ORDER:
        shard_path = root / "www" / "decks" / f"{deck_id}.js"
        words = parse_js_assignment(shard_path, "KV_DECK_WORDS")
        meta = meta_by_id[deck_id]

        # Sanity check shard vs manifest
        assert len(words) == meta["count"], f"{deck_id}: len mismatch {len(words)} vs {meta['count']}"
        base_cnt = sum(1 for x in words if x.get("k") == "b")
        deriv_cnt = sum(1 for x in words if x.get("k") == "d")
        assert base_cnt == meta["base"], f"{deck_id}: base mismatch {base_cnt} vs {meta['base']}"
        assert deriv_cnt == meta["deriv"], f"{deck_id}: deriv mismatch {deriv_cnt} vs {meta['deriv']}"

        ids = [x["i"] for x in words]
        min_i, max_i = min(ids), max(ids)
        assert max_i - min_i + 1 == len(words), f"{deck_id}: non-contiguous global i range"

        shard_records[deck_id] = words
        total_entries += len(words)
        max_len = max(max_len, len(words))

        for x in words:
            nw = x["w"].strip().lower()
            all_words_set.add(nw)
            word_to_decks[nw].add(deck_id)

        first_words = [
            {"pos": pos, "i": x["i"], "w": x["w"], "k": x["k"]}
            for pos, x in enumerate(words[:5])
        ]
        last_words = [
            {"pos": len(words) - 3 + idx, "i": x["i"], "w": x["w"], "k": x["k"]}
            for idx, x in enumerate(words[-3:])
        ]

        deck_summaries.append({
            "id": deck_id,
            "name": meta["name"],
            "sha256": sha256_file(shard_path),
            "count": len(words),
            "base": base_cnt,
            "deriv": deriv_cnt,
            "minI": min_i,
            "maxI": max_i,
            "firstWords": first_words,
            "lastWords": last_words,
        })

    # Detect positional collisions across decks
    collision_count = 0
    for pos in range(max_len):
        seen = set()
        for deck_id in DECK_ORDER:
            ws = shard_records[deck_id]
            if pos < len(ws):
                seen.add(ws[pos]["w"].strip().lower())
        if len(seen) > 1:
            collision_count += 1

    sample_positions = [0, 1, 42, 100]
    sample_collisions = []
    for pos in sample_positions:
        entry = {}
        for deck_id in DECK_ORDER:
            ws = shard_records[deck_id]
            if pos < len(ws):
                x = ws[pos]
                entry[deck_id] = {"i": x["i"], "w": x["w"], "k": x["k"]}
        sample_collisions.append({"pos": pos, "decks": entry})

    shared_words = sum(1 for ds in word_to_decks.values() if len(ds) > 1)

    manifest = {
        "baselineCommit": BASELINE_COMMIT,
        "schemaVersion": 2,
        "dataJsSha256": sha256_file(data_js),
        "decks": deck_summaries,
        "stats": {
            "totalShardEntries": total_entries,
            "uniqueNormalizedWords": len(all_words_set),
            "sharedWordsAcrossDecks": shared_words,
            "maxDeckLength": max_len,
            "positionalIndexCollisions": collision_count,
            "sampleCollisions": sample_collisions,
        },
    }

    vocab = sorted(all_words_set)
    vocab_idx = {w: idx for idx, w in enumerate(vocab)}

    decks_map = {}
    kinds_map = {}
    global_ranges = {}
    for deck_id in DECK_ORDER:
        ws = shard_records[deck_id]
        decks_map[deck_id] = [vocab_idx[x["w"].strip().lower()] for x in ws]
        kinds_map[deck_id] = "".join(x["k"] for x in ws)
        global_ranges[deck_id] = [ws[0]["i"], ws[-1]["i"]]

    pos_map = {
        "baselineCommit": BASELINE_COMMIT,
        "schemaVersion": 2,
        "vocab": vocab,
        "decks": decks_map,
        "kinds": kinds_map,
        "globalRanges": global_ranges,
    }

    manifest_path = out_dir / "en_v2_legacy_manifest.json"
    pos_map_path = out_dir / "en_v2_pos_map.json"

    manifest_path.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    pos_map_path.write_text(
        json.dumps(pos_map, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )

    # Verify lossless round-trip
    loaded = json.loads(pos_map_path.read_text(encoding="utf-8"))
    lv = loaded["vocab"]
    mismatches = 0
    for deck_id in DECK_ORDER:
        ws = shard_records[deck_id]
        d_idxs = loaded["decks"][deck_id]
        d_kinds = loaded["kinds"][deck_id]
        g_start, g_end = loaded["globalRanges"][deck_id]
        assert len(d_idxs) == len(ws)
        assert len(d_kinds) == len(ws)
        assert g_end - g_start + 1 == len(ws)
        for pos, x in enumerate(ws):
            if lv[d_idxs[pos]] != x["w"].strip().lower() or d_kinds[pos] != x["k"] or (g_start + pos) != x["i"]:
                mismatches += 1
    assert mismatches == 0, f"Round-trip mismatches: {mismatches}"

    size_kb = pos_map_path.stat().st_size / 1024
    print(f"Wrote {manifest_path.relative_to(root)} ({manifest_path.stat().st_size} bytes)")
    print(f"Wrote {pos_map_path.relative_to(root)} ({size_kb:.1f} KiB)")
    print(f"Stats: total={total_entries}, unique={len(all_words_set)}, shared={shared_words}, collisions={collision_count}/{max_len}")
    print("Round-trip verification: 0 mismatches")


if __name__ == "__main__":
    main()
