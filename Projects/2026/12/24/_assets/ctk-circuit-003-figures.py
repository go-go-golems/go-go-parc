#!/usr/bin/env python3
"""The two figures of the project report on CTK-CIRCUIT-003, drawn from the texts beside this file.
python3 ctk-circuit-003-figures.py"""
import os, re
import matplotlib; matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib import font_manager
here = os.path.dirname(os.path.abspath(__file__))
name = lambda s: os.path.join(here, 'ctk-circuit-003-' + s)
INK, SOFT, GRID, BLUE, ORANGE, AQUA = '#191919', '#666666', '#e4e4e4', '#257de0', '#f47230', '#00b894'
for weight in ('Regular', 'SemiBold'):
  path = f'/usr/share/fonts/opentype/inter/Inter-{weight}.otf'
  if os.path.exists(path): font_manager.fontManager.addfont(path)
plt.rcParams.update({'font.family': ['Inter', 'DejaVu Sans'], 'font.size': 11, 'text.color': INK, 'axes.edgecolor': GRID, 'axes.labelcolor': SOFT, 'xtick.color': SOFT, 'ytick.color': SOFT, 'savefig.facecolor': 'white'})
def save(fig, s): fig.savefig(name(s), dpi=200, bbox_inches='tight', pad_inches=.15); plt.close(fig)

# 1. Newton's loop on one MOSFET: tries 2 to 5, whose guesses lie in the picture
text = open(name('traces.txt')).read().split('with a slope of 0')[0]
tries = [tuple(map(float, m)) for m in re.findall(r'guess (\S+) V, current (\S+) mA, slope (\S+) mS, next (\S+) V', text)]
on = lambda v: max(v - 1.5, 0) ** 2
current = lambda out: 2 * (on(4) - on(4 - out))
xs = [-4 + i * 13.2 / 400 for i in range(401)]
fig, ax = plt.subplots(figsize=(9.4, 5))
for side in ('top', 'right'): ax.spines[side].set_visible(False)
ax.tick_params(length=0); ax.grid(color=GRID, linewidth=1); ax.set_axisbelow(True)
ax.plot(xs, [9 - x for x in xs], color=SOFT, linewidth=1.5)
ax.plot(xs, [current(x) for x in xs], color=BLUE, linewidth=2.5)
for n, (at, i, g, to) in list(enumerate(tries, 1))[:4]:
  a, b = sorted((at, to))
  ax.plot([at, to], [i, i + g * (to - at)], color=ORANGE, linewidth=1.5)
  ax.plot([to, to], [9 - to, current(to)], color=ORANGE, linewidth=1, linestyle=(0, (2, 3)))
  ax.plot([at], [i], 'o', color=ORANGE, markersize=8, markeredgecolor='white', markeredgewidth=1.5, zorder=5)
ax.plot([1], [8], 'o', color=INK, markersize=9, markeredgecolor='white', markeredgewidth=1.5, zorder=6)
for n, dx, dy, ha in ((1, .0, 3.4, 'center'), (2, .3, -1.5, 'left'), (3, .35, -1.6, 'left'), (4, .22, -2.6, 'left')):
  at, i, *_ = tries[n - 1]
  ax.text(at + dx, i + dy, f'try {n}', ha=ha, va='center', fontsize=10, color=INK)
ax.plot([1.1, 2.75], [7.0, -7.0], color=SOFT, linewidth=1); ax.text(2.8, -8, 'the solution: 1 V, 8 mA', ha='left', va='center', fontsize=10)
ax.text(5.6, 14.6, 'current of the MOSFET', ha='center', color=INK); ax.text(6.6, 5.2, 'current of the resistor', ha='center', color=INK)
ax.set_xlim(-4, 9.4); ax.set_ylim(-64, 19); ax.set_xlabel('voltage at the drain, V'); ax.set_ylabel('current, mA')
save(fig, 'newton.png')

# 2. what derived slopes cost, in three stages
rows = [l.rstrip('\n').split('\t') for l in open(name('operations.txt')) if l[0] != '#']
fig, ax = plt.subplots(figsize=(9.4, 4.4))
for side in ('top', 'right', 'left'): ax.spines[side].set_visible(False)
ax.tick_params(length=0); ax.grid(axis='x', color=GRID, linewidth=1); ax.set_axisbelow(True)
stages = (('two slopes for each value', ORANGE, 'o', -.0), ('three slopes', AQUA, 's', 0), ('three slopes, constant factors apart', BLUE, 'D', 0))
for y, (circuit, *ops) in enumerate(reversed(rows)):
  hand, *rest = map(int, ops); at = [(x / hand - 1) * 100 for x in rest]
  ax.plot([min(at), max(at)], [y, y], color=GRID, linewidth=3, zorder=1, solid_capstyle='round')
  for x, (label, color, marker, _), size in zip(at, stages, (14, 8, 9)):
    ax.plot([x], [y], marker, color=color, markersize=size, markeredgecolor='white', markeredgewidth=1.2, zorder=3, label=label if not y else None)
  ax.text(at[2] - .3, y, f'{at[2]:.1f}', ha='right', va='center', fontsize=10)
ax.set_yticks(range(len(rows))); ax.set_yticklabels([r[0] for r in reversed(rows)], color=INK)
ax.set_xlim(-1.1, 13); ax.set_xticks([0, 4, 8, 12]); ax.set_xticklabels(['0 %', '+4 %', '+8 %', '+12 %'])
ax.set_xlabel('operations in Newton\u2019s loop, compared with slopes by hand')
ax.legend(loc='lower left', bbox_to_anchor=(-.62, 1.0), ncols=3, frameon=False, handletextpad=.3, columnspacing=1.6)
save(fig, 'operations.png')
