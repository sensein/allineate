#!/usr/bin/env python3
"""Lists of anatomical terms for the reviews of labeled structures (issue #288): terms/<id>.json in an assembled site.

    python3 scripts/build_terms.py SITE [--cache DIR] [--strict]

Ontologies are not kept in this repository. scripts/terms.lock.json names the published file, its version, license and SHA-256 of each
one; this script fetches the file (or takes it from the cache), refuses other bytes, and writes a small list: id, name, abbreviation,
synonyms and parent of each term. The page loads a list when a person searches for a name. Without the network the site is made without
the lists (--strict: that is an error), and the page then offers free text only. Only the standard library is used.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import os
import re
import sys
import time
import urllib.request
from pathlib import Path

LOCK = Path(__file__).with_name("terms.lock.json")


def fetch(src: dict, cache: Path | None) -> bytes:
    at = cache / f"{src['id']}-{src['sha256'][:16]}" if cache else None
    if at and at.is_file() and hashlib.sha256(at.read_bytes()).hexdigest() == src["sha256"]:
        return at.read_bytes()
    for k in range(3):
        try:
            with urllib.request.urlopen(src["url"], timeout=120) as r:
                data = r.read()
            break
        except OSError:
            if k == 2:
                raise
            time.sleep(5 * (k + 1))
    got = hashlib.sha256(data).hexdigest()
    if got != src["sha256"]:
        raise ValueError(f"{src['url']} holds other bytes than scripts/terms.lock.json names (sha256 {got})")
    if at:
        at.parent.mkdir(parents=True, exist_ok=True)
        tmp = at.with_suffix(".part")
        tmp.write_bytes(data)
        tmp.replace(at)
    return data


def allen_csv(data: bytes, src: dict) -> list[dict]:
    """The terminology table of the Allen Institute: identifier, parent_identifier, name, abbreviation."""
    csv.field_size_limit(10**9)
    return [
        {"id": r["identifier"], "name": r["name"].strip(), "abbr": r["abbreviation"].strip(), "syn": [], "parent": r["parent_identifier"]}
        for r in csv.DictReader(io.StringIO(data.decode("utf-8")))
    ]


def obo(data: bytes, src: dict) -> list[dict]:
    """The terms of an OBO file that are, or are part of, one of `roots`, and those of `add`."""
    terms: dict[str, dict] = {}
    for block in data.decode("utf-8").split("\n\n"):
        lines = block.strip().split("\n")
        if lines[0] != "[Term]":
            continue
        t: dict = {"syn": [], "abbr": "", "up": [], "parent": ""}
        for line in lines[1:]:
            key, _, value = line.partition(": ")
            value = value.split(" ! ")[0].split(" {")[0] if key in ("is_a", "relationship") else value
            if key == "id":
                t["id"] = value
            elif key == "name":
                t["name"] = value
            elif key == "is_obsolete":
                t["old"] = True
            elif key == "is_a":
                t["up"].append(value)
            elif key == "relationship" and value.startswith("part_of "):
                t["up"].insert(0, value[8:])  # what it is part of says more to a reader than what kind it is
            elif key == "synonym" and (m := re.match(r'"((?:[^"\\]|\\.)*)" EXACT( ABBREVIATION| abbreviation)?', value)):
                name = m[1].replace('\\"', '"')
                if m[2] and not t["abbr"]:
                    t["abbr"] = name
                elif not re.search(r"[<>\[\]]", name) and len(name) <= 80:
                    t["syn"].append(name)
        if "name" in t and not t.get("old") and t["id"].startswith(src["prefix"] + ":"):
            terms[t["id"]] = t
    below: dict[str, list[str]] = {}
    for t in terms.values():
        for up in t["up"]:
            below.setdefault(up, []).append(t["id"])
    keep, todo = set(src.get("add", [])), list(src["roots"])
    while todo:
        k = todo.pop()
        if k in keep or k not in terms:
            continue
        keep.add(k)
        todo += below.get(k, [])
    for t in terms.values():
        t["parent"] = next((u for u in t["up"] if u in keep and u in terms), "")
    return [t for k, t in terms.items() if k in keep]


def small(src: dict, terms: list[dict]) -> dict:
    """What the page reads: each term as [local id, name, abbreviation, synonyms, index of its parent or -1]."""
    cut = len(src["prefix"]) + 1
    at = {t["id"]: i for i, t in enumerate(terms)}
    rows = []
    for t in terms:
        syn = sorted({s for s in t["syn"] if s.lower() != t["name"].lower()})[:8]
        rows.append([t["id"][cut:], t["name"], t["abbr"], syn, at.get(t["parent"], -1)])
    said = {k: src[k] for k in ("id", "title", "prefix", "iri", "version", "license", "credit", "url")}
    return {"v": 1, **said, "terms": rows}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("site", type=Path)
    ap.add_argument("--cache", type=Path, default=os.environ.get("TERMS_CACHE") or None)
    ap.add_argument("--strict", action="store_true", help="fail when a list cannot be fetched")
    a = ap.parse_args()
    out = a.site / "terms"
    out.mkdir(parents=True, exist_ok=True)
    for src in json.loads(LOCK.read_text()):
        try:
            data = fetch(src, a.cache and Path(a.cache))
        except OSError as e:
            print(f"::warning::the terms of {src['id']} could not be fetched ({e}): the site has no list of them", file=sys.stderr)
            if a.strict:
                return 1
            continue
        made = small(src, {"allen-csv": allen_csv, "obo": obo}[src["format"]](data, src))
        if len(made["terms"]) < 100:
            raise ValueError(f"{src['id']}: only {len(made['terms'])} terms were read")
        text = json.dumps(made, ensure_ascii=False, separators=(",", ":"))
        (out / f"{src['id']}.json").write_text(text, encoding="utf-8")
        print(f"terms/{src['id']}.json: {len(made['terms'])} terms, {len(text.encode()) / 1024:.0f} KB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
