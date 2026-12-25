"""Draws what one use of each ability costs, from processor-costs.txt beside this
script. Run: python3 processor-costs.py"""
import os
import re

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

here = os.path.dirname(os.path.abspath(__file__))
rows, line = [], None
for l in open(os.path.join(here, "processor-costs.txt")):
    if l.startswith("#") or not l.strip():
        continue
    kind, ns, name = re.match(r"(\w+)\s+([\d.]+)\s+(.*?)\s*\|", l).groups()
    if kind == "line":
        line = (float(ns), name)
    else:
        rows.append((float(ns), name, kind))

INK, MUTE, BLUE, GRAY = "#191919", "#666666", "#257de0", "#9c9c9c"


def text(ns):
    return f"{ns / 1000:.1f} µs" if ns >= 500 else f"{ns:.0f} ns" if ns >= 10 else f"{ns:.1f} ns"


fig, ax = plt.subplots(figsize=(8.4, 4.3), dpi=170)
y = range(len(rows), 0, -1)
for (ns, name, kind), at in zip(rows, y):
    ax.plot(ns, at, "o", ms=8, color=BLUE if kind == "ability" else GRAY, mec="white", mew=1.2, zorder=3)
    # the value stands on the other side where the line would run through it
    left = ns < line[0] < 4 * ns
    ax.annotate(text(ns), (ns, at), (-9 if left else 9, 0), textcoords="offset points", va="center",
                ha="right" if left else "left", color=INK, fontsize=9, bbox=dict(fc="white", ec="none", pad=1))
ax.axvline(line[0], color=MUTE, lw=1.5, ls=(0, (6, 4)), zorder=1)
ax.text(line[0] * 1.15, len(rows) + 0.62, f"{line[1]}: {text(line[0])}", color=MUTE, fontsize=9, va="center")
ax.set_xscale("log")
ax.set_xlim(0.1, 500000)
ax.set_ylim(0.4, len(rows) + 1)
ax.set_yticks(list(y), [r[1] for r in rows])
ax.set_xticks([0.1, 1, 10, 100, 1000, 10000, 100000], ["0.1 ns", "1 ns", "10 ns", "100 ns", "1 µs", "10 µs", "100 µs"])
ax.minorticks_off()
ax.grid(axis="x", color="#e6e8eb", lw=0.8)
ax.set_axisbelow(True)
for s in ("top", "right", "left"):
    ax.spines[s].set_visible(False)
ax.spines["bottom"].set_color("#c9ced6")
ax.tick_params(colors=MUTE, length=0)
for t in ax.get_yticklabels():
    t.set_color(INK)
fig.tight_layout()
fig.savefig(os.path.join(here, "processor-costs.png"))
