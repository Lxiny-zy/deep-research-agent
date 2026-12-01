"""Build the reader's optional local dictionary from a supplied, pinned ECDICT CSV (no network).

Usage: python scripts/build_reader_dictionary.py PATH/TO/ecdict.csv [--check]
Writes only frontend/src/assets/reader-words.json; --check compares without writing.
Source: skywind3000/ECDICT commit 39cfb9672c0906b63569e0453c2e6abfb9ab182a (MIT;
distributed notice in frontend/public/licenses/ECDICT.txt). No queries or PDFs are inputs.

Output: {"forms": {inflected: headword}, "words": {headword: translation}}. ``forms`` comes
from ECDICT's ``exchange`` field and keeps only inflections that the reader's regular rules
(``regularLemmas`` in frontend/src/lib/readerWordLookup.ts, mirrored below) cannot recover.
"""

import argparse
import csv
import hashlib
import io
import json
import re
from pathlib import Path

OUTPUT = Path(__file__).resolve().parents[1] / "frontend/src/assets/reader-words.json"
UPSTREAM_BLOB = "0e527e22e0e0d22f012b0ed251a8dddd5891773b"
WORD = re.compile(r"[a-z]+(?:[-'][a-z]+)*")
# ECDICT exchange keys: p past, d past participle, i -ing, 3 third person, r comparative,
# t superlative, s plural. 0/1 describe a lemma link and are not inflections of this row.
INFLECTIONS = frozenset("pdi3rts")
DOUBLED = re.compile(r"([b-df-hj-np-tv-z])\1$")


def regular_lemmas(word: str) -> list[str]:
    """Mirror of regularLemmas() in readerWordLookup.ts; candidates, most likely first."""
    out: list[str] = []

    def add(stem: str, tail: str = "") -> None:
        if len(stem) >= 2:
            out.append(stem + tail)

    def strip(suffix: str, keep: int, tails: list[str]) -> None:
        if not word.endswith(suffix):
            return
        stem = word[: len(word) - len(suffix)]
        if keep:
            add(word[: len(word) - len(suffix) + keep])
        for tail in tails:
            add(stem, tail)
        if DOUBLED.search(stem):
            add(stem[:-1])

    for suffix, cut in (("ies", 3), ("ied", 3), ("ier", 3), ("iest", 4)):
        if word.endswith(suffix):
            add(word[:-cut], "y")
    if not word.endswith("ss"):
        strip("s", 0, [""])
    strip("es", 0, [""])
    strip("ed", 1, [""])
    strip("ing", 0, ["e", ""])
    strip("er", 1, [""])
    strip("est", 1, [""])
    return out


def recovered(form: str, lemma: str, words: dict[str, str]) -> bool:
    """True when the reader's rules already reach ``lemma`` before any other headword."""
    for candidate in regular_lemmas(form):
        if candidate in words:
            return candidate == lemma
    return False


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    data = args.csv.read_bytes()
    blob = hashlib.sha1(f"blob {len(data)}\0".encode() + data, usedforsecurity=False)
    if blob.hexdigest() != UPSTREAM_BLOB:
        parser.error("ecdict.csv does not match the documented upstream revision")
    words: dict[str, str] = {}
    exchanges: dict[str, str] = {}
    for row in csv.DictReader(io.StringIO(data.decode("utf-8-sig"), newline="")):
        word = row["word"]
        if not WORD.fullmatch(word):
            continue
        if not any(0 < int(row[k] or 0) <= 6000 for k in ("bnc", "frq")):
            continue
        if row["translation"].strip():
            words[word] = row["translation"].replace(r"\n", "\n")
            exchanges[word] = row["exchange"] or ""
    forms: dict[str, str] = {}
    for lemma, exchange in exchanges.items():
        for item in exchange.split("/"):
            kind, _, form = item.partition(":")
            form = form.lower()
            if kind not in INFLECTIONS or not WORD.fullmatch(form) or form in words:
                continue
            if form not in forms and not recovered(form, lemma, words):
                forms[form] = lemma
    table = {"forms": forms, "words": words}
    output = (json.dumps(table, ensure_ascii=False, sort_keys=True, indent=1) + "\n").encode()
    if args.check:
        if OUTPUT.read_bytes() != output:
            parser.error("reader dictionary is not up to date")
    else:
        OUTPUT.parent.mkdir(exist_ok=True)
        OUTPUT.write_bytes(output)
    print(f"{len(words)} entries, {len(forms)} irregular forms, {len(output)} bytes")


if __name__ == "__main__":
    main()
