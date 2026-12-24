#!/usr/bin/env python3
"""How often does a comment find its line again after the file was edited?

  python3 source-reader-anchoring.py REPO [NEED [SEED]]

Takes the kernel's C files, edits copies of them at random while keeping track of
where every original line went, and asks three rules for the new place of a
comment: the old line number, the nearest line with the same text, and the
reader's own rule (reader/store.py: same text, then surroundings, then
distance). NEED is how many old neighbours the reader's rule asks for before it
trusts a common line; 0 gives its first version. A seed repeats exactly.
"""
import glob
import random
import sys

sys.path.insert(0, sys.argv[1] + "/reader")
import store  # noqa: E402

rng = random.Random(int(sys.argv[3]) if len(sys.argv) > 3 else 14)
if len(sys.argv) > 2:  # NEED=0 is the first version of the rule
    store.NEED = int(sys.argv[2])
FILES = sorted(glob.glob(sys.argv[1] + "/book/kern/devloop/kernel/*.c"))
SOURCE = [open(f, encoding="utf-8").read().rstrip("\n").split("\n") for f in FILES]
POOL = [s for f in SOURCE for s in f]  # inserted lines are real lines too


def edit(lines, blocks):
    """Random edits in blocks of 1 to 12 lines: a third insert, a third delete,
    a third rewrite. Returns the new lines, each with its old number or None."""
    out = [(i, s) for i, s in enumerate(lines)]
    for _ in range(blocks):
        at, n = rng.randrange(max(1, len(out))), rng.randint(1, 12)
        kind = rng.choice("idr")
        if kind != "i":
            del out[at : at + n]
        if kind != "d":
            j = rng.randrange(len(POOL) - n)
            out[at:at] = [(None, s) for s in POOL[j : j + n]]
    return out


def nearest(t, lines):
    hits = [i for i, s in enumerate(lines) if s == t["quote"][0]]
    if not hits:
        return None
    return min(hits, key=lambda i: abs(i + 1 - t["line"])) + 1


def trial(blocks, only=None, count=4000):
    kept = gone = 0
    right = {"number": 0, "nearest": 0, "reader": 0}
    flagged = 0
    for _ in range(count // 40):
        lines = rng.choice(SOURCE)
        new = edit(lines, blocks)
        where = {o: i + 1 for i, (o, _) in enumerate(new) if o is not None}
        text = [s for _, s in new]
        dup = {s for s in lines if lines.count(s) > 1}
        for _ in range(40):
            i = rng.randrange(len(lines))
            if not lines[i].strip() or (only == "repeated" and lines[i] not in dup):
                continue
            t = {"line": i + 1, "end": i + 1, "quote": [lines[i]],
                 "before": lines[max(0, i - 3) : i], "after": lines[i + 1 : i + 4]}
            at, _, exact = store.locate(t, text)
            if i in where:
                kept += 1
                right["number"] += where[i] == i + 1
                right["nearest"] += where[i] == nearest(t, text)
                right["reader"] += where[i] == at and exact
            else:
                gone += 1
                flagged += not exact
    return kept, gone, right, flagged


print(f"{len(FILES)} files, {sum(map(len, SOURCE))} lines;",
      f"{sum(s.count(x) > 1 for s in SOURCE for x in s if x.strip())} non-blank lines occur more than once in their file")
print("edits  lines      comments  old number  nearest text  reader's rule | deleted  shown as changed")
for only in (None, "repeated"):
    for blocks in (3, 10, 30):
        k, g, r, f = trial(blocks, only)
        print(f"{blocks:5}  {only or 'all':9} {k:9}  {r['number']/k:10.1%}  {r['nearest']/k:12.1%}  {r['reader']/k:13.1%} | {g:7}  {f/max(g,1):.1%}")
