"""Draws the count of the TCO timer over time, from the two .txt files beside
this script. Run: python3 watchdog-figures.py"""
import os
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

here = os.path.dirname(os.path.abspath(__file__))


def rows(name):
    for l in open(os.path.join(here, name)):
        if not l.startswith("#"):
            t, c, s = l.split()
            yield float(t), int(c), s


sim = list(rows("watchdog-count-simulator.txt"))
lap = list(rows("watchdog-count-laptop.txt"))
INK, MUTE = "#22262b", "#6b7280"
fig, ax = plt.subplots(figsize=(8.4, 3.6), dpi=170)
up = [r for r in sim if r[0] <= 30]
ax.plot([r[0] for r in lap], [r[1] for r in lap], color="#2a78d6", lw=2)
ax.plot([r[0] for r in up], [r[1] for r in up], color="#eb6834", lw=2, marker="o", ms=3)
ax.axvline(30, color=MUTE, lw=1, ls=(0, (3, 3)))
ax.text(31, 1.2, "second time at zero: the machine resets", color=INK, fontsize=9)
ax.text(1.5, 2.2, "simulator", color=INK, fontsize=10)
ax.text(52, 22.6, "laptop: 25 at every reading", color=INK, fontsize=10, ha="center")
ax.set_xlim(0, 76)
ax.set_ylim(0, 28)
ax.set_xlabel("seconds since the last reload", color=MUTE)
ax.set_ylabel("count, in steps of 0.6 s", color=MUTE)
ax.grid(axis="y", color="#e6e8eb", lw=0.8)
ax.set_axisbelow(True)
for s in ("top", "right"):
    ax.spines[s].set_visible(False)
for s in ("left", "bottom"):
    ax.spines[s].set_color("#c9ced6")
ax.tick_params(colors=MUTE)
fig.tight_layout()
fig.savefig(os.path.join(here, "watchdog-count.png"))
