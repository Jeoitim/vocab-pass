# -*- coding: utf-8 -*-
"""Dump remaining missing_zh and missing_ex entries for any built JLPT level shard."""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent


def load_shard(lvl: str):
    fp = ROOT / "www" / "decks" / f"jlpt-{lvl}.js"
    raw = fp.read_text(encoding="utf-8")
    comma = raw.find(",", raw.find('("'))
    brace = raw.find("{", comma)
    obj, _ = json.JSONDecoder().raw_decode(raw[brace:])
    return obj["words"]


def main():
    lvl = sys.argv[1].lower()
    words = load_shard(lvl)
    mzh = [x for x in words if not x.get("m") or x.get("source", {}).get("gloss") == "missing"]
    mzh_set = {(x["w"], x["r"]) for x in mzh}
    mex = [x for x in words if not any(s.get("e") for s in (x.get("s") or []))]
    mex_only = [x for x in mex if (x["w"], x["r"]) not in mzh_set]
    print(f"=== {lvl.upper()} TOTAL={len(words)} | MISSING_ZH={len(mzh)} | MISSING_EX_ONLY={len(mex_only)} ===")
    if len(sys.argv) > 2 and sys.argv[2] == "zh":
        for x in mzh:
            print(f"{x['w']}\t{x['r']}\t{x.get('enFallback','')}")
    elif len(sys.argv) > 2 and sys.argv[2] == "ex":
        for x in mex_only:
            print(f"{x['w']}\t{x['r']}\t{x.get('m','')[:32]}")
    else:
        print("--- MISSING ZH ---")
        for x in mzh:
            print(f"{x['w']}\t{x['r']}\t{x.get('enFallback','')}")
        print("--- MISSING EX ONLY ---")
        for x in mex_only:
            print(f"{x['w']}\t{x['r']}\t{x.get('m','')[:32]}")


if __name__ == "__main__":
    main()
