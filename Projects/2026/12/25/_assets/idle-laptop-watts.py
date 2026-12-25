"""Draws where a laptop's watts go, from idle-laptop-watts.txt beside this
script. Run: python3 idle-laptop-watts.py"""
import os

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

here = os.path.dirname(os.path.abspath(__file__))
rows = []
for l in open(os.path.join(here, "idle-laptop-watts.txt")):
    if l.startswith("#") or not l.strip():
        continue
    p, c, w, name = [x.strip() for x in l.split("|")]
    p, c, w = int(p) / 1000, int(c) / 1000, int(w) / 1000
    rows.append((name, (c, p - c, w - p), w))

INK, MUTE = "#191919", "#666666"
PARTS = (("the cores", "#257de0"), ("what the cores share", "#f47230"), ("the rest of the laptop", "#00b894"))
fig, ax = plt.subplots(figsize=(8.4, 3.9), dpi=170)
for y, (name, parts, whole) in enumerate(rows):
    x = 0
    for (label, color), v in zip(PARTS, parts):
        ax.barh(-y, v, left=x, height=0.56, color=color, ec="white", lw=1.5, label=label if y == 0 else None)
        if v > 1.6:
            ax.text(x + v / 2, -y, f"{v:.1f}", ha="center", va="center", fontsize=8.5, color=INK)
        x += v
    ax.text(x + 0.35, -y, f"{whole:.1f} W", va="center", fontsize=9, color=INK)
ax.set_yticks([-y for y in range(len(rows))], [r[0] for r in rows])
ax.set_xlim(0, 38)
ax.set_xticks([0, 10, 20, 30], ["0", "10 W", "20 W", "30 W"])
ax.grid(axis="x", color="#e6e8eb", lw=0.8)
ax.set_axisbelow(True)
for s in ("top", "right", "left"):
    ax.spines[s].set_visible(False)
ax.spines["bottom"].set_color("#c9ced6")
ax.tick_params(colors=MUTE, length=0)
for t in ax.get_yticklabels():
    t.set_color(INK)
ax.legend(loc="upper center", bbox_to_anchor=(0.36, 1.14), ncol=3, frameon=False, fontsize=9, labelcolor=INK,
          handlelength=1, handleheight=1, columnspacing=1.6)
fig.tight_layout()
fig.savefig(os.path.join(here, "idle-laptop-watts.png"))
