#!/usr/bin/env python3
"""The figure of the project report on USB hubs in F12-OS, drawn from the text beside this file.
python3 usb-hub-figures.py"""
import os
import matplotlib; matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib import font_manager
here = os.path.dirname(os.path.abspath(__file__))
name = lambda s: os.path.join(here, 'usb-hub-' + s)
INK, SOFT, GRID, BLUE, ORANGE = '#191919', '#666666', '#e4e4e4', '#257de0', '#f47230'
for weight in ('Regular', 'SemiBold'):
  path = f'/usr/share/fonts/opentype/inter/Inter-{weight}.otf'
  if os.path.exists(path): font_manager.fontManager.addfont(path)
plt.rcParams.update({'font.family': ['Inter', 'DejaVu Sans'], 'font.size': 11, 'text.color': INK, 'axes.edgecolor': GRID, 'axes.labelcolor': SOFT, 'xtick.color': SOFT, 'ytick.color': SOFT, 'savefig.facecolor': 'white'})
order = [int(l) for l in open(name('arrival-order.txt')) if not l.startswith('#')]
early = lambda n: 224 <= n <= 277
fig, ax = plt.subplots(figsize=(9.4, 4.8))
for side in ('top', 'right'): ax.spines[side].set_visible(False)
ax.tick_params(length=0); ax.grid(color=GRID, linewidth=1); ax.set_axisbelow(True)
for keep, color, label in ((lambda n: not early(n), BLUE, 'lines 0 to 223 and 278 to 295'), (early, ORANGE, 'lines 224 to 277')):
  pts = [(i, n) for i, n in enumerate(order) if keep(n)]
  ax.plot(*zip(*pts), 'o', color=color, markersize=4.5, markeredgecolor='white', markeredgewidth=.4, label=label)
ax.text(118, 251, 'these overtook the others', ha='left', va='center')
ax.text(158, 72, 'sent first, still in order among themselves', ha='left', va='center')
ax.set_xlim(-5, 300); ax.set_ylim(-8, 305); ax.set_xlabel('order of arrival'); ax.set_ylabel('number of the line in the kernel’s log')
ax.legend(frameon=False, loc='lower right', fontsize=10, handletextpad=.3)
fig.savefig(name('arrival-order.png'), dpi=200, bbox_inches='tight', pad_inches=.15)
