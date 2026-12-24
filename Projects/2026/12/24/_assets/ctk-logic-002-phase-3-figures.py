#!/usr/bin/env python3
"""Draws the figure of the report on phase 3 of CTK-LOGIC-002 from ctk-logic-002-phase-3-example.txt.
  python3 ctk-logic-002-phase-3-figures.py"""
import re
from pathlib import Path
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import matplotlib.ticker
from matplotlib import font_manager

HERE = Path(__file__).resolve().parent
for face in ('Regular', 'SemiBold'):
    path = Path(f'/usr/share/fonts/opentype/inter/Inter-{face}.otf')
    if path.exists():
        font_manager.fontManager.addfont(str(path))
INK, SOFT, GRID, BLUE, ORANGE = '#191919', '#666666', '#e4e4e4', '#257de0', '#f47230'
names = {f.name for f in font_manager.fontManager.ttflist}
plt.rcParams.update({
    'font.family': 'Inter' if 'Inter' in names else 'DejaVu Sans', 'font.size': 11, 'text.color': INK, 'axes.edgecolor': SOFT,
    'axes.labelcolor': SOFT, 'xtick.color': SOFT, 'ytick.color': SOFT, 'axes.spines.top': False, 'axes.spines.right': False,
    'axes.spines.left': False, 'ytick.left': False, 'axes.titlesize': 12, 'axes.titlelocation': 'left', 'axes.titlepad': 12,
    'savefig.dpi': 200, 'savefig.bbox': 'tight',
})
parts = {p.split('\n')[0]: p for p in (HERE / 'ctk-logic-002-phase-3-example.txt').read_text().split('\n=== ')[1:]}


def series(part, what):
    return [int(x) for x in re.search(rf'series {what}: ([\d ]+)', parts[part])[1].split()]


def store(part):
    """bytes in the store after so many turns, up to the turn at which it was full"""
    return [(int(n), int(b), s) for n, s, b in re.findall(r'turn\((\d+)\): (yes|error).*?"bytes":(\d+)', parts[part])]


def end(ax, x, y, color, text, dy=0, va='center'):
    ax.plot([x], [y], 'o', color=color, markersize=8, markeredgecolor='white', markeredgewidth=2, clip_on=False, zorder=4)
    ax.annotate(text, (x, y), (-6, dy), textcoords='offset points', ha='right', va=va, fontsize=10, color=INK, bbox={'facecolor': 'white', 'edgecolor': 'none', 'pad': 1.5})


fig, axes = plt.subplots(1, 3, figsize=(12.6, 4.3))
right, wrong, unsure = 'Datalog, finished', 'Datalog, any other match lets a row stay', 'Datalog, no match lets a row stay'
for ax in axes:
    ax.grid(axis='y', color=GRID, linewidth=1)
    ax.set_axisbelow(True)

ax, xs = axes[0], range(41)
a, b = series(right, 'rows'), series(wrong, 'rows')
ax.plot(xs, a, color=BLUE, linewidth=2)
ax.plot(xs, b, color=ORANGE, linewidth=2)
end(ax, 40, a[-1], BLUE, f'finished, {a[-1]:,}', -15)
end(ax, 40, b[-1], ORANGE, f'always certain, {b[-1]:,}', 21)
ax.set(title='Datalog: rows in the table', ylim=(0, 8000), xlabel='calls removed so far')

ax = axes[1]
a, b = series(right, 'read'), series(unsure, 'read')
ax.plot(xs, a, color=BLUE, linewidth=2)
ax.plot(xs, b, color=ORANGE, linewidth=2)
end(ax, 40, a[-1], BLUE, f'finished, {a[-1]:,}', 15)
end(ax, 40, b[-1], ORANGE, f'never certain, {b[-1]:,}', 13)
ax.set(title='Datalog: rows read by all repairs', ylim=(0, 275000), xlabel='calls removed so far')

ax = axes[2]
a, b = store('Prolog, finished'), store('Prolog, no call counts as over')
ax.plot([n for n, _, _ in a], [y for _, y, _ in a], color=BLUE, linewidth=2)
b = [p for p in b if p[2] == 'yes'] + [(904, b[-1][1], 'full')]                 # 904 removed clauses were there when it was full
ax.plot([n for n, _, _ in b], [y for _, y, _ in b], color=ORANGE, linewidth=2)
end(ax, a[-1][0], a[-1][1], BLUE, f'finished, {a[-1][1]}', 14)
end(ax, b[-1][0], b[-1][1], ORANGE, 'never certain, full in turn 904', 9)
ax.set(title='Prolog: bytes in the store', ylim=(0, 75000), xlim=(-20, 1040), xlabel='turns of the loop')
for ax in axes:
    ax.yaxis.set_major_locator(matplotlib.ticker.MaxNLocator(5))
    ax.yaxis.set_major_formatter(lambda y, _: f'{y:,.0f}')
fig.tight_layout(w_pad=2.5)
fig.savefig(HERE / 'ctk-logic-002-phase-3-both-sides.png')
