"""Draws three starts of a kernel, from f12-boot-three-starts.txt beside this
script. Run: python3 f12-boot-three-starts.py"""
import os

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

here = os.path.dirname(os.path.abspath(__file__))
starts = []
for line in open(os.path.join(here, "f12-boot-three-starts.txt")):
    line = line.strip()
    if not line or line.startswith("#"):
        continue
    if "|" not in line:
        starts.append((line, {}))
        continue
    name, a, b = [x.strip() for x in line.split("|")]
    starts[-1][1][name] = float(a), float(b)

INK, MUTE, REST = "#191919", "#666666", "#c9ced6"
PARTS = (
    ("the kernel before ends", "#257de0", ("its services stop",)),
    ("the mark “memory”", "#f47230", ("memory",)),
    ("two clocks are measured", "#00b894", ("the counter's rate", "the timer's rate")),
    ("USB", "#f2a600", ("usb",)),
)
SAYS = {
    "generation 10": "generation 10\nno change yet",
    "generation 13": "generation 13\nclocks from CPUID",
    "generation 22": "generation 22\nand step A",
}
fig, ax = plt.subplots(figsize=(9.2, 4.3), dpi=170)
for y, (name, p) in enumerate(starts):
    end = p["kernel"][1]
    ax.barh(-y, end, height=0.4, color=REST, label="everything else" if not y else None)
    for label, color, names in PARTS:
        for i, n in enumerate(names):
            a, b = p[n]
            ax.barh(-y, b - a, left=a, height=0.4, color=color, ec="white", lw=1.2,
                    label=label if not y and not i else None)
            if b - a > 90:
                ax.text((a + b) / 2, -y, f"{b - a:.0f}", ha="center", va="center", fontsize=8.5, color=INK)
    ax.text(end, -y - 0.34, f"services begin, {end:.0f}", ha="center", va="top", fontsize=8.5, color=INK,
            bbox=dict(fc="white", ec="none", pad=1.5))
    ax.plot([end, p["first picture"][1]], [-y, -y], color=REST, lw=2, zorder=0)
    for n, m, says in (("web", "o", "web server ready"), ("first picture", "D", "first picture")):
        x = p[n][1]
        ax.plot(x, -y, m, ms=8, color=INK, mec="white", mew=1.5)
        ax.text(x, -y + 0.2, f"{says}\n{x:.0f}" if not y else f"{x:.0f}", ha="center", va="bottom",
                fontsize=8.5, color=INK, linespacing=1.3)
ax.set_yticks([-y for y in range(len(starts))], [SAYS[s[0]] for s in starts])
ax.set_xlim(0, 2700)
ax.set_ylim(-2.75, 0.75)
ax.set_xticks([0, 500, 1000, 1500, 2000, 2500], ["the order", "500", "1000", "1500", "2000", "2500 ms"])
ax.grid(axis="x", color="#e6e8eb", lw=0.8)
ax.set_axisbelow(True)
for s in ("top", "right", "left"):
    ax.spines[s].set_visible(False)
ax.spines["bottom"].set_color("#c9ced6")
ax.tick_params(colors=MUTE, length=0)
for t in ax.get_yticklabels():
    t.set_color(INK)
h, l = ax.get_legend_handles_labels()
h, l = h[1:] + h[:1], l[1:] + l[:1]
ax.legend(h, l, loc="lower center", bbox_to_anchor=(0.42, 1.0), ncol=5, frameon=False, fontsize=8.8, labelcolor=INK,
          handlelength=1, handleheight=1, columnspacing=1.3)
fig.tight_layout()
fig.savefig(os.path.join(here, "f12-boot-three-starts.png"))
