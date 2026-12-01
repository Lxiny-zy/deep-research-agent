"""Build the reader's optional local dictionary from a supplied, pinned ECDICT CSV (no network).

Usage: python scripts/build_reader_dictionary.py PATH/TO/ecdict.csv [--check]
Writes only frontend/src/assets/reader-words.json; --check compares without writing.
Source: skywind3000/ECDICT commit 39cfb9672c0906b63569e0453c2e6abfb9ab182a (MIT;
distributed notice in frontend/public/licenses/ECDICT.txt). No queries or PDFs are inputs.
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


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    data = args.csv.read_bytes()
    blob = hashlib.sha1(f"blob {len(data)}\0".encode() + data, usedforsecurity=False)
    if blob.hexdigest() != UPSTREAM_BLOB:
        parser.error("ecdict.csv does not match the documented upstream revision")
    words = {}
    for row in csv.DictReader(io.StringIO(data.decode("utf-8-sig"), newline="")):
        word = row["word"]
        if not re.fullmatch(r"[a-z]+(?:[-'][a-z]+)*", word):
            continue
        if not any(0 < int(row[k] or 0) <= 6000 for k in ("bnc", "frq")):
            continue
        if row["translation"].strip():
            words[word] = row["translation"].replace(r"\n", "\n")
    output = (json.dumps(words, ensure_ascii=False, sort_keys=True, indent=1) + "\n").encode()
    if args.check:
        if OUTPUT.read_bytes() != output:
            parser.error("reader dictionary is not up to date")
    else:
        OUTPUT.parent.mkdir(exist_ok=True)
        OUTPUT.write_bytes(output)
    print(f"{len(words)} entries, {len(output)} bytes")


if __name__ == "__main__":
    main()
