# -*- coding: utf-8 -*-
"""Export clean JSON gap batches (both, zh_only, ex_only, noisy) for a JLPT level shard."""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT))

from scripts.jp_pipeline.audit_gaps import load_shard
from scripts.jp_pipeline.normalize import is_clean_zh_meaning

LATIN_WORD_RE = re.compile(r"[A-Za-z]{3,}")
NOISE_RE = re.compile(r"(?:Template:|===|【|】|音节|年级|尚未创建|参见|见「|同「|汉字写法|假名写法|表外|常用汉字)")


def main():
    lvl = sys.argv[1].lower()
    out_dir = Path(sys.argv[2])
    out_dir.mkdir(parents=True, exist_ok=True)
    ws = load_shard(lvl)

    both, zh_only, ex_only, noisy = [], [], [], []
    for x in ws:
        m = (x.get("m") or "").strip()
        has_zh = bool(m and x.get("source", {}).get("gloss") != "missing" and is_clean_zh_meaning(m))
        has_ex = any(s.get("e") for s in (x.get("s") or []))
        is_noisy = has_zh and (bool(NOISE_RE.search(m)) or bool(LATIN_WORD_RE.search(m)))
        if not has_zh and not has_ex:
            both.append({"w": x["w"], "r": x["r"], "en": x.get("enFallback", ""), "pos": x.get("pos", "")})
        elif not has_zh:
            zh_only.append({"w": x["w"], "r": x["r"], "en": x.get("enFallback", ""), "pos": x.get("pos", "")})
        elif not has_ex:
            ex_only.append({"w": x["w"], "r": x["r"], "m": m, "pos": x.get("pos", "")})
        elif is_noisy:
            noisy.append({"w": x["w"], "r": x["r"], "m": m, "pos": x.get("pos", "")})

    for name, data in (("both", both), ("zh_only", zh_only), ("ex_only", ex_only), ("noisy", noisy)):
        (out_dir / f"{lvl}_{name}.json").write_text(
            json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n"
        )
    print(f"[{lvl.upper()}] both={len(both)}, zh_only={len(zh_only)}, ex_only={len(ex_only)}, noisy={len(noisy)} -> {out_dir}")


if __name__ == "__main__":
    main()
