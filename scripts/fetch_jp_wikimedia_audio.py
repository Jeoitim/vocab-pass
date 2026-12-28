# -*- coding: utf-8 -*-
"""Discover and verify CC BY-SA 4.0 Japanese word audio from Wikimedia Commons.

Category: Japanese_vocabulary_pronunciation_from_WaniKani_and_Tofugu
Only records files whose LicenseShortName is strictly open (CC BY-SA / CC BY / CC0;
rejecting empty, NC, or ND licenses). Matches cleanly against data/ja/item_registry.json.
"""
import argparse
import json
import re
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REG_PATH = ROOT / "data" / "ja" / "item_registry.json"
OUT_PATH = ROOT / "data" / "ja" / "wikimedia_audio_verified.json"
API_URL = "https://commons.wikimedia.org/w/api.php"
CATEGORY = "Category:Japanese_vocabulary_pronunciation_from_WaniKani_and_Tofugu"

# Typical filename format:
#   File:Ja-gakkō.oga, File:Ja-on'na.oga, File:Ja-WaniKaniTofuguFemale-eda.oga
FILE_JP_RE = re.compile(r"([\u3040-\u30ff\u4e00-\u9fff々ー]+)")
ROMAJI_FILE_RE = re.compile(
    r"^File:Ja-(?:WaniKaniTofugu(?:Female|Male)-)?([a-zA-ZāēīōūĀĒĪŌŪ'\-]+)\.(?:oga|ogg|wav|mp3)$",
    re.IGNORECASE,
)

DIGRAPHS = {
    "きゃ": "kya", "きゅ": "kyu", "きょ": "kyo",
    "しゃ": "sha", "しゅ": "shu", "しょ": "sho",
    "ちゃ": "cha", "ちゅ": "chu", "ちょ": "cho",
    "にゃ": "nya", "にゅ": "nyu", "にょ": "nyo",
    "ひゃ": "hya", "ひゅ": "hyu", "ひょ": "hyo",
    "みゃ": "mya", "みゅ": "myu", "みょ": "myo",
    "りゃ": "rya", "りゅ": "ryu", "りょ": "ryo",
    "ぎゃ": "gya", "ぎゅ": "gyu", "ぎょ": "gyo",
    "じゃ": "ja",  "じゅ": "ju",  "じょ": "jo",
    "びゃ": "bya", "びゅ": "byu", "びょ": "byo",
    "ぴゃ": "pya", "ぴゅ": "pyu", "ぴょ": "pyo",
}
MONOGRAPHS = {
    "あ": "a", "い": "i", "う": "u", "え": "e", "お": "o",
    "か": "ka", "き": "ki", "く": "ku", "け": "ke", "こ": "ko",
    "さ": "sa", "し": "shi", "す": "su", "せ": "se", "そ": "so",
    "た": "ta", "ち": "chi", "つ": "tsu", "て": "te", "と": "to",
    "な": "na", "に": "ni", "ぬ": "nu", "ね": "ne", "の": "no",
    "は": "ha", "ひ": "hi", "ふ": "fu", "へ": "he", "ほ": "ho",
    "ま": "ma", "み": "mi", "む": "mu", "め": "me", "も": "mo",
    "や": "ya", "ゆ": "yu", "よ": "yo",
    "ら": "ra", "り": "ri", "る": "ru", "れ": "re", "ろ": "ro",
    "わ": "wa", "を": "wo", "ん": "n",
    "が": "ga", "ぎ": "gi", "ぐ": "gu", "げ": "ge", "ご": "go",
    "ざ": "za", "じ": "ji", "ず": "zu", "ぜ": "ze", "ぞ": "zo",
    "だ": "da", "ぢ": "ji", "づ": "zu", "で": "de", "ど": "do",
    "ば": "ba", "び": "bi", "ぶ": "bu", "べ": "be", "ぼ": "bo",
    "ぱ": "pa", "ぴ": "pi", "ぷ": "pu", "ぺ": "pe", "ぽ": "po",
}


def kata_to_hira(s: str) -> str:
    return "".join(chr(ord(c) - 0x60) if 0x30A1 <= ord(c) <= 0x30F6 else c for c in (s or ""))


def norm_romaji(s: str) -> str:
    t = (s or "").lower().replace("'", "").replace("-", "")
    for src, dst in (("ā", "aa"), ("ī", "ii"), ("ū", "uu"), ("ē", "ee"), ("ō", "oo"), ("ou", "oo")):
        t = t.replace(src, dst)
    return t


def hira_to_norm_romaji(r: str) -> str:
    h = kata_to_hira(r)
    out = []
    i = 0
    gem = False
    while i < len(h):
        ch = h[i]
        if ch == "っ":
            gem = True
            i += 1
            continue
        if i + 1 < len(h) and h[i:i + 2] in DIGRAPHS:
            syl = DIGRAPHS[h[i:i + 2]]
            i += 2
        elif ch == "ー" and out:
            last = out[-1][-1]
            out.append(last if last in "aeiou" else "")
            gem = False
            i += 1
            continue
        elif ch in MONOGRAPHS:
            syl = MONOGRAPHS[ch]
            i += 1
        else:
            gem = False
            i += 1
            continue
        if gem and syl:
            out.append("t" if syl.startswith("ch") else syl[0])
            gem = False
        out.append(syl)
    return norm_romaji("".join(out))


def is_open_license(lic: str) -> bool:
    s = (lic or "").strip().lower()
    if not s or "nc" in s or "nd" in s:
        return False
    return any(tok in s for tok in ("cc by-sa", "cc-by-sa", "cc by", "cc-by", "cc0", "public domain"))


def api_get(params: dict, timeout: int = 30) -> dict:
    qs = urllib.parse.urlencode(params)
    req = urllib.request.Request(
        f"{API_URL}?{qs}",
        headers={"User-Agent": "VocabPass-JP-AudioAudit/1.0 (https://github.com/vocab-pass; local build)"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--max-pages", type=int, default=8, help="Max API pagination batches (50 files each)")
    args = parser.parse_args()

    if not REG_PATH.exists():
        print("Missing data/ja/item_registry.json")
        return
    reg = json.loads(REG_PATH.read_text(encoding="utf-8"))
    # Index registry by headword AND by unambiguous normalized Hepburn romaji
    by_w = {}
    by_romaji = {}
    for key, item_id in reg.get("items", {}).items():
        if "|" not in key:
            continue
        w, r = key.split("|", 1)
        by_w.setdefault(w, []).append((item_id, w, r))
        rk = hira_to_norm_romaji(r)
        if len(rk) >= 3:
            by_romaji.setdefault(rk, []).append((item_id, w, r))

    matched = {}
    scanned = 0
    rejected_lic = 0
    cmcontinue = None
    error_msg = None

    for _ in range(args.max_pages):
        params = {
            "action": "query",
            "format": "json",
            "generator": "categorymembers",
            "gcmtitle": CATEGORY,
            "gcmtype": "file",
            "gcmlimit": "50",
            "prop": "imageinfo",
            "iiprop": "url|sha1|size|extmetadata",
        }
        if cmcontinue:
            params["gcmcontinue"] = cmcontinue
        try:
            data = api_get(params)
        except urllib.error.HTTPError as e:
            error_msg = f"HTTP {e.code}: {e.reason}"
            print(f"[Wikimedia] API error: {error_msg}")
            break
        except Exception as e:
            error_msg = str(e)
            print(f"[Wikimedia] Request failed: {error_msg}")
            break

        pages = (data.get("query") or {}).get("pages") or {}
        for _, pg in pages.items():
            scanned += 1
            title = pg.get("title") or ""
            infos = pg.get("imageinfo") or []
            if not infos:
                continue
            ii = infos[0]
            url = ii.get("url") or ""
            ext = ii.get("extmetadata") or {}
            lic = (ext.get("LicenseShortName") or {}).get("value") or ""
            if not url or not is_open_license(lic):
                rejected_lic += 1
                continue
            # 1. Match Japanese word token in filename (only unambiguous single-reading words)
            hit = None
            jp_tokens = FILE_JP_RE.findall(title)
            for tok in jp_tokens:
                if tok in by_w and len(by_w[tok]) == 1:
                    hit = by_w[tok][0]
                    break
            # 2. Match WaniKani/Tofugu Hepburn romaji filenames (only unambiguous single-item readings)
            if not hit:
                m_ro = ROMAJI_FILE_RE.match(title)
                if m_ro:
                    rk = norm_romaji(m_ro.group(1))
                    cands = by_romaji.get(rk) or []
                    if len(cands) == 1:
                        hit = cands[0]
            if hit:
                item_id, w, r = hit
                mkey = f"{item_id}:{r}"
                if mkey not in matched:
                    matched[mkey] = {
                        "url": url,
                        "kind": "human",
                        "verified": True,
                        "author": "Tofugu / WaniKani (via Wikimedia Commons)",
                        "license": lic.strip(),
                        "filePage": ii.get("descriptionurl") or "",
                        "sha1": ii.get("sha1") or "",
                        "size": ii.get("size") or 0,
                        "word": w,
                        "reading": r,
                    }

        cont = data.get("continue") or {}
        cmcontinue = cont.get("gcmcontinue")
        if not cmcontinue:
            break

    out = {
        "schemaVersion": 1,
        "source": CATEGORY,
        "license": "CC BY-SA 4.0",
        "scannedFiles": scanned,
        "rejectedByLicense": rejected_lic,
        "matchedCount": len(matched),
        "error": error_msg,
        "items": matched,
    }
    OUT_PATH.write_text(json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(f"[Wikimedia] scanned={scanned}, rejected_lic={rejected_lic}, matched={len(matched)}, error={error_msg} -> {OUT_PATH.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
