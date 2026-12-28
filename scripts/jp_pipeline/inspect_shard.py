# -*- coding: utf-8 -*-
"""Deep quality audit inspector for any built JLPT deck shard."""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT))

from scripts.jp_pipeline.normalize import T2S_MAP, is_clean_zh_meaning

TRAD_SET = {chr(k) for k, v in T2S_MAP.items() if chr(k) != v}
EXTRA_TRAD_RE = re.compile(
    r"[國學語書買賣說長門開關間時間車馬鳥魚龍東風電頭飯飲館駅驛廣點體邊過還這進達選運鄰郵鐵銀錢鏡鐘響頁題願顔類飛餅餓鮮點齊齒齡]"
)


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
    print(f"=== DEEP AUDIT {lvl.upper()} (n={len(words)}) ===")

    bad_clean = [x for x in words if not is_clean_zh_meaning(x.get("m", ""))]
    print(f"\n[1] is_clean_zh_meaning==False ({len(bad_clean)}):")
    for x in bad_clean[:40]:
        print(f"  {x['w']} ({x['r']}): m={x.get('m','')!r} src={x.get('source')}")

    no_lic = sum(1 for x in words if not x.get("license"))
    no_src = sum(1 for x in words if not x.get("source"))
    no_pos = sum(1 for x in words if not x.get("pos"))
    no_jaread = sum(
        1 for x in words
        if not any(e.get("jaRead") for s in (x.get("s") or []) for e in (s.get("e") or []))
    )
    print(f"\n[2] Field gaps: no_license={no_lic}, no_source={no_src}, no_pos={no_pos}, no_jaRead={no_jaread}")

    kana_m = [x for x in words if re.search(r"[\u3040-\u30ff]", x.get("m", ""))]
    print(f"\n[3] Kana in m ({len(kana_m)}):")
    for x in kana_m[:40]:
        print(f"  {x['w']} ({x['r']}): {x.get('m','')!r}")

    wiki_noise = [
        x for x in words
        if any(t in x.get("m", "") for t in ["===", "【", "】", "音节", "年级", "尚未创建", "参见", "见「", "同「", "汉字写法", "假名写法", "表外", "常用汉字", "替代", "（旧", "（古"])
    ]
    print(f"\n[4] Wiki noise in m ({len(wiki_noise)}):")
    for x in wiki_noise[:40]:
        print(f"  {x['w']} ({x['r']}): {x.get('m','')!r}")

    en_leak = [x for x in words if re.search(r"[A-Za-z]{3,}", x.get("m", ""))]
    print(f"\n[5] Latin words (len>=3) in m ({len(en_leak)}):")
    for x in en_leak[:40]:
        print(f"  {x['w']} ({x['r']}): {x.get('m','')!r}")

    trad_hits = []
    for x in words:
        m = x.get("m", "")
        hits = sorted(set(c for c in m if c in TRAD_SET) | set(EXTRA_TRAD_RE.findall(m)))
        # Exclude chars that are genuinely same in JP/CN or explicitly in `w`? No, check all.
        if hits:
            trad_hits.append((x["w"], x["r"], "".join(hits), m))
    print(f"\n[6] Possible Traditional chars in m ({len(trad_hits)}):")
    for w, r, hits, m in trad_hits[:40]:
        print(f"  {w} ({r}) [{hits}]: {m!r}")

    # Check Chinese example translations for Traditional chars too
    zh_trad = 0
    for x in words:
        for s in (x.get("s") or []):
            for e in (s.get("e") or []):
                zh = e.get("zh", "")
                if any(c in TRAD_SET for c in zh):
                    zh_trad += 1
    print(f"\n[7] Examples with mapped Traditional chars in zh: {zh_trad}")

    # Check duplicate (w,r)
    seen = set()
    dups = []
    for x in words:
        k = (x["w"], x["r"])
        if k in seen:
            dups.append(k)
        seen.add(k)
    print(f"[8] Duplicate (w,r): {len(dups)}")

    # Check suspect short/equal meanings
    suspect = [x for x in words if len(x.get("m", "")) == 1 or (x.get("m", "") == x.get("w", "") and len(x.get("w", "")) >= 1)]
    print(f"\n[9] Very short / m==w ({len(suspect)}):")
    for x in suspect[:40]:
        print(f"  {x['w']} ({x['r']}): {x.get('m','')!r} src={x.get('source',{}).get('gloss')}")


if __name__ == "__main__":
    main()
