# -*- coding: utf-8 -*-
"""Fetch pinned open-licensed Japanese source snapshots into data/raw/ja/.

Downloads from pinned commit of evanclan/OpenJLPT (CC BY-SA 4.0) via raw.githubusercontent.com
and records exact SHA-256 checksums, sizes, and entry counts in data/raw/ja/source_manifest.json.
Note: data/raw/ is gitignored and never committed directly.
"""
import hashlib
import json
import sys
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


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def download(url: str, timeout: int = 30) -> bytes:
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "VocabPass-JP-Pipeline/0.1 (local build)"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def try_download_any(candidates):
    last_err = None
    for rel in candidates:
        url = f"{BASE_RAW}/{rel}"
        try:
            data = download(url)
            return rel, url, data
        except urllib.error.HTTPError as e:
            last_err = f"{url} -> HTTP {e.code}"
        except Exception as e:
            last_err = f"{url} -> {e}"
    raise RuntimeError(f"Failed to download any of {candidates}: {last_err}")


def main():
    root = Path(__file__).resolve().parent.parent
    out_dir = root / "data" / "raw" / "ja" / "openjlpt"
    out_dir.mkdir(parents=True, exist_ok=True)

    manifest = {
        "source": "evanclan/OpenJLPT",
        "commit": OPENJLPT_COMMIT,
        "license": "CC BY-SA 4.0",
        "files": {},
        "counts": {},
    }

    # Fetch NOTICE.md and LICENSE if available
    for meta_name, candidates in [
        ("NOTICE.md", ["NOTICE.md", "notice.md"]),
        ("LICENSE", ["LICENSE", "LICENSE.md", "LICENSE.txt"]),
    ]:
        try:
            rel, url, data = try_download_any(candidates)
            dest = out_dir / meta_name
            dest.write_bytes(data)
            manifest["files"][meta_name] = {
                "path": rel,
                "url": url,
                "bytes": len(data),
                "sha256": sha256_bytes(data),
            }
            print(f"Downloaded {meta_name}: {len(data)} bytes ({rel})")
        except RuntimeError as e:
            print(f"Warning: {e}")

    # Fetch vocab N5-N1
    total = 0
    for lvl in ["n5", "n4", "n3", "n2", "n1"]:
        candidates = [
            f"data/json/vocab/{lvl}.json",
            f"data/json/vocab/jlpt_{lvl}.json",
            f"data/json/vocab/{lvl.upper()}.json",
        ]
        rel, url, data = try_download_any(candidates)
        dest = out_dir / f"{lvl}.json"
        dest.write_bytes(data)
        parsed = json.loads(data.decode("utf-8"))
        if isinstance(parsed, list):
            items = parsed
        elif isinstance(parsed, dict):
            # Support common envelope shapes
            for k in ("words", "entries", "vocab", "data", "items"):
                if isinstance(parsed.get(k), list):
                    items = parsed[k]
                    break
            else:
                items = list(parsed.values())
        else:
            items = []
        cnt = len(items)
        total += cnt
        manifest["files"][f"vocab/{lvl}.json"] = {
            "path": rel,
            "url": url,
            "bytes": len(data),
            "sha256": sha256_bytes(data),
        }
        manifest["counts"][lvl] = cnt
        expected = EXPECTED_COUNTS[lvl]
        status = "MATCH" if cnt == expected else f"DIFF (expected {expected})"
        print(f"Downloaded {lvl}.json: {cnt} entries [{status}], {len(data)} bytes ({rel})")

        if lvl == "n5" and items:
            print("Sample N5 keys:", sorted(items[0].keys()) if isinstance(items[0], dict) else type(items[0]))

    manifest["total"] = total
    # Record structural coverage stats
    with_jmdict = 0
    with_examples = 0
    for lvl in ["n5", "n4", "n3", "n2", "n1"]:
        parsed = json.loads((out_dir / f"{lvl}.json").read_text(encoding="utf-8"))
        items = parsed if isinstance(parsed, list) else next(
            (parsed[k] for k in ("words", "entries", "vocab", "data", "items") if isinstance(parsed.get(k), list)),
            [],
        )
        for it in items:
            if isinstance(it, dict):
                if it.get("jmdict_id") or it.get("jmdictId") or it.get("jmdict"):
                    with_jmdict += 1
                exs = it.get("examples") or it.get("example_sentences") or it.get("sentences")
                if exs:
                    with_examples += 1
    manifest["coverage"] = {
        "withJmdictId": with_jmdict,
        "withExamples": with_examples,
    }

    manifest_path = root / "data" / "raw" / "ja" / "source_manifest.json"
    manifest_path.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(f"Total entries: {total} (withJmdictId={with_jmdict}, withExamples={with_examples})")
    print(f"Wrote {manifest_path.relative_to(root)}")


if __name__ == "__main__":
    main()
