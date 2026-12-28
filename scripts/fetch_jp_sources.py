# -*- coding: utf-8 -*-
"""Fetch pinned open-licensed Japanese source snapshots into data/raw/ja/.

Sources (all gitignored under data/raw/):
  1. evanclan/OpenJLPT (pinned commit cc55e75f14e911fa2ad6eb4d6fdfdf93e8779c40, CC BY-SA 4.0)
     - NOTICE.md, LICENSE
     - data/json/vocab/n5..n1.json
     - data/json/kanji/n5..n1.json
  2. Tatoeba bulk exports (CC BY 2.0 FR / CC0 text; per-recording audio license filter)
     - jpn-cmn_links.tsv.bz2
     - jpn_sentences_detailed.tsv.bz2
     - cmn_sentences.tsv.bz2
     - jpn_sentences_with_audio.tsv.bz2
  3. Kaikki.org Chinese Wiktionary dumps (CC BY-SA 4.0)
     - kaikki.org-dictionary-日语.jsonl (~34.6 MB)
     - kaikki.org-dictionary-日語.jsonl (~86.7 MB)
"""
import argparse
import hashlib
import json
import urllib.error
import urllib.request
from pathlib import Path

OPENJLPT_COMMIT = "cc55e75f14e911fa2ad6eb4d6fdfdf93e8779c40"
BASE_RAW = f"https://raw.githubusercontent.com/evanclan/OpenJLPT/{OPENJLPT_COMMIT}"

EXPECTED_COUNTS = {
    "n5": 674,
    "n4": 630,
    "n3": 1658,
    "n2": 1776,
    "n1": 3070,
}

TATOEBA_FILES = {
    "jpn-cmn_links.tsv.bz2": "https://downloads.tatoeba.org/exports/per_language/jpn/jpn-cmn_links.tsv.bz2",
    "jpn-eng_links.tsv.bz2": "https://downloads.tatoeba.org/exports/per_language/jpn/jpn-eng_links.tsv.bz2",
    "eng-cmn_links.tsv.bz2": "https://downloads.tatoeba.org/exports/per_language/eng/eng-cmn_links.tsv.bz2",
    "jpn_sentences_detailed.tsv.bz2": "https://downloads.tatoeba.org/exports/per_language/jpn/jpn_sentences_detailed.tsv.bz2",
    "cmn_sentences.tsv.bz2": "https://downloads.tatoeba.org/exports/per_language/cmn/cmn_sentences.tsv.bz2",
    "jpn_sentences_with_audio.tsv.bz2": "https://downloads.tatoeba.org/exports/per_language/jpn/jpn_sentences_with_audio.tsv.bz2",
}

KAIKKI_FILES = {
    "zh_ja_simp.jsonl": "https://kaikki.org/zhwiktionary/%E6%97%A5%E8%AF%AD/kaikki.org-dictionary-%E6%97%A5%E8%AF%AD.jsonl",
    "zh_ja_trad.jsonl": "https://kaikki.org/zhwiktionary/%E6%97%A5%E8%AA%9E/kaikki.org-dictionary-%E6%97%A5%E8%AA%9E.jsonl",
}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def download_to(url: str, dest: Path, force: bool = False, timeout: int = 120) -> dict:
    if dest.exists() and dest.stat().st_size > 0 and not force:
        return {
            "url": url,
            "bytes": dest.stat().st_size,
            "sha256": sha256_file(dest),
            "cached": True,
        }
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "VocabPass-JP-Pipeline/0.2 (local build)"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp, open(tmp, "wb") as out:
        while True:
            chunk = resp.read(1 << 18)
            if not chunk:
                break
            out.write(chunk)
    tmp.replace(dest)
    return {
        "url": url,
        "bytes": dest.stat().st_size,
        "sha256": sha256_file(dest),
        "cached": False,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--skip-kaikki", action="store_true")
    parser.add_argument("--skip-tatoeba", action="store_true")
    args = parser.parse_args()

    root = Path(__file__).resolve().parent.parent
    raw_dir = root / "data" / "raw" / "ja"
    oj_dir = raw_dir / "openjlpt"
    kanji_dir = oj_dir / "kanji"
    tat_dir = raw_dir / "tatoeba"
    kai_dir = raw_dir / "kaikki"

    manifest = {
        "openjlpt": {"source": "evanclan/OpenJLPT", "commit": OPENJLPT_COMMIT, "license": "CC BY-SA 4.0", "files": {}, "counts": {}},
        "tatoeba": {"source": "Tatoeba exports", "license": "CC BY 2.0 FR / CC0 (text); per-recording license (audio)", "files": {}},
        "kaikki": {"source": "Kaikki.org zhwiktionary", "license": "CC BY-SA 4.0", "files": {}},
    }

    # 1. OpenJLPT meta & vocab
    for meta_name in ("NOTICE.md", "LICENSE"):
        url = f"{BASE_RAW}/{meta_name}"
        info = download_to(url, oj_dir / meta_name, args.force, timeout=45)
        manifest["openjlpt"]["files"][meta_name] = info
        print(f"[OpenJLPT] {meta_name}: {info['bytes']:,} bytes (cached={info['cached']})")

    total = 0
    for lvl in ["n5", "n4", "n3", "n2", "n1"]:
        url = f"{BASE_RAW}/data/json/vocab/{lvl}.json"
        dest = oj_dir / f"{lvl}.json"
        info = download_to(url, dest, args.force, timeout=60)
        items = json.loads(dest.read_text(encoding="utf-8"))
        cnt = len(items)
        total += cnt
        manifest["openjlpt"]["files"][f"vocab/{lvl}.json"] = info
        manifest["openjlpt"]["counts"][lvl] = cnt
        print(f"[OpenJLPT] vocab/{lvl}.json: {cnt} entries (expected {EXPECTED_COUNTS[lvl]}), cached={info['cached']}")

        # Kanji N5-N1
        k_url = f"{BASE_RAW}/data/json/kanji/{lvl}.json"
        k_dest = kanji_dir / f"{lvl}.json"
        k_info = download_to(k_url, k_dest, args.force, timeout=60)
        manifest["openjlpt"]["files"][f"kanji/{lvl}.json"] = k_info
        print(f"[OpenJLPT] kanji/{lvl}.json: {k_info['bytes']:,} bytes (cached={k_info['cached']})")

    manifest["openjlpt"]["total"] = total

    # 2. Tatoeba bulk exports
    if not args.skip_tatoeba:
        for fname, url in TATOEBA_FILES.items():
            dest = tat_dir / fname
            info = download_to(url, dest, args.force, timeout=120)
            manifest["tatoeba"]["files"][fname] = info
            print(f"[Tatoeba] {fname}: {info['bytes']:,} bytes (cached={info['cached']})")

    # 3. Kaikki.org Chinese Wiktionary dumps
    if not args.skip_kaikki:
        for fname, url in KAIKKI_FILES.items():
            dest = kai_dir / fname
            info = download_to(url, dest, args.force, timeout=300)
            manifest["kaikki"]["files"][fname] = info
            print(f"[Kaikki] {fname}: {info['bytes']:,} bytes (cached={info['cached']})")

    manifest_path = raw_dir / "source_manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {manifest_path.relative_to(root)}")


if __name__ == "__main__":
    main()
