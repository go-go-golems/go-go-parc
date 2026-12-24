#!/usr/bin/env python3
"""The two figures of the project report on phase 1 of CTK-LOGIC-002, drawn from the outputs beside this file.
python3 ctk-logic-002-phase-1-figures.py"""
import os, re
import matplotlib; matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib import font_manager
from matplotlib.patches import Rectangle
here = os.path.dirname(os.path.abspath(__file__))
name = lambda s: os.path.join(here, 'ctk-logic-002-phase-1-' + s)
INK, SOFT, GRID, BLUE, ORANGE = '#191919', '#666666', '#e4e4e4', '#257de0', '#f47230'
WASH = {'heap': '#e3effb', 'env': '#fdebe2'}
for weight in ('Regular', 'SemiBold'):                                    # if it is installed; DejaVu Sans otherwise
  path = f'/usr/share/fonts/opentype/inter/Inter-{weight}.otf'
  if os.path.exists(path): font_manager.fontManager.addfont(path)
plt.rcParams.update({'font.family': ['Inter', 'DejaVu Sans'], 'font.size': 11, 'text.color': INK, 'axes.edgecolor': GRID, 'axes.labelcolor': SOFT, 'xtick.color': SOFT, 'ytick.color': SOFT, 'savefig.facecolor': 'white'})
def save(fig, s): fig.savefig(name(s), dpi=200, bbox_inches='tight', pad_inches=.15); plt.close(fig)
def bare(ax):
  for side in ('top', 'right', 'left'): ax.spines[side].set_visible(False)
  ax.tick_params(length=0); ax.grid(axis='y', color=GRID, linewidth=1); ax.set_axisbelow(True)
text = open(name('example.txt')).read()

# 1. the same program: what each language does with its memory
rows = [(4, 0)] + [(int(a), int(b)) for a, b in re.findall(r'^(?:advance|rule) .*needs \d+ \d+ \d+ (\d+) \| uses \d+ \d+ \d+ (\d+)', text.split('(begin is done')[1].split('== Prolog')[0], re.M)]
part, state, answers = text.split('with the state on entry')[1].split('== what each')[0], [], []
for line in part.split('\n'):
  if (m := re.match(r'.{20} heap (\d+)\s+environment (\d+)\s+choice point (\d+)\s+trail (\d+)', line)): state.append([int(x) for x in m.groups()])
  elif line.startswith('-- answer'): answers.append((len(state) - 1, line.split('= ')[1]))
fig = plt.figure(figsize=(9.4, 5.6)); grid = fig.add_gridspec(4, 2, width_ratios=[1, 1.75], wspace=.24, hspace=.5)
def steps(ax, ys, color, title, top, first=1):
  bare(ax); ax.step(range(first, len(ys) + first), ys, where='mid', color=color, linewidth=2)
  ax.set_title(title, loc='left', fontsize=11, color=INK, pad=5); ax.set_ylim(-.06 * top, top * 1.08); ax.set_xlim(first - .5, len(ys) + first - .5)
for k, title in enumerate(('Rows of needs', 'Rows of uses')):
  ax = fig.add_subplot(grid[2 * k:2 * k + 2, 0]); steps(ax, [r[k] for r in rows], BLUE, title, 5, 0); ax.set_yticks([0, 4, 5] if k else [0, 4]); ax.set_xticks([0, 8] if k else [])
  if k: ax.set_xlabel('functions that ran')
  else: ax.text(0, 1.31, 'Datalog', transform=ax.transAxes, fontsize=13, weight='semibold')
for k, (title, top) in enumerate((('Heap, words in use', 4), ('Newest environment, word', 8), ('Newest choice point, word', 16), ('Trail, entries', 2))):
  ax = fig.add_subplot(grid[k, 1]); steps(ax, [s[k] for s in state], ORANGE, title, top); ax.set_yticks([0, top]); ax.set_xticks([1, len(state)] if k == 3 else [])
  for at, who in answers:
    ax.axvline(at + 1.5, color=SOFT, linewidth=1, linestyle=(0, (2, 3)))
    if not k: ax.text(at + 1.5, top * 1.62, who, ha={'web': 'right', 'log': 'left'}.get(who, 'center'), va='bottom', fontsize=10, color=SOFT)
  if not k: ax.text(0, 1.82, 'Prolog', transform=ax.transAxes, fontsize=13, weight='semibold')
  if k == 3: ax.set_xlabel('functions that were entered; dashed lines: answers')
save(fig, 'memory.png')

# 2. the same recursion, deeper and deeper, in a heap of 1 MB
raw = open(name('overrun.txt')).read(); at = {k: int(v) for k, v in re.findall(r'(\w+) (\d+)(?=  )', raw)}
runs = [(int(n), what) for n, what in re.findall(r'^N = (\d+): ([a-z ]+)', raw, re.M)]
kinds = [('yes', 'yes: the right answer', 'o', BLUE), ('unreachable', 'stopped by the heap test', 's', BLUE), ('out of bounds', 'stopped somewhere else:\nout of bounds', 'D', ORANGE), ('no', 'no: a wrong answer', 'X', ORANGE)]
MB = lambda n: (8 * n + 1) * 4 / 2 ** 20                                    # 8 words for each level, and one
size, margin = (at['env'] - at['heap']) / 2 ** 20, 65536 / 2 ** 20
fig, ax = plt.subplots(figsize=(9.4, 3.9)); bare(ax); ax.set_xlim(0, 2); ax.set_ylim(-.6, 5.1); ax.grid(False)
ax.add_patch(Rectangle((0, 4.1), size, .7, color=WASH['heap'])); ax.add_patch(Rectangle((size, 4.1), 1, .7, color=WASH['env']))
ax.text(size / 2 - .03, 4.45, 'the heap, 1 MB', ha='center', va='center'); ax.text(1.5, 4.45, 'the environments, 2 MB', ha='center', va='center')
ax.plot([size, size], [-.6, 4.8], color=INK, linewidth=1.5)
ax.plot([size - margin] * 2, [-.6, 4.1], color=SOFT, linewidth=1, linestyle=(0, (2, 3)))
ax.text(size - margin - .012, 3.72, 'a call stops here', ha='right', va='center', fontsize=10, color=SOFT)
for y, (key, label, marker, color) in enumerate(reversed(kinds)):
  ax.axhline(y, color=GRID, linewidth=1, zorder=0)
  xs = [MB(n) for n, what in runs if (what.strip() == key if key != 'out of bounds' else what.strip().endswith(key))]
  ax.scatter(xs, [y] * len(xs), marker=marker, s=110 if marker == 'X' else 62, color=color, edgecolor='white', linewidth=1, zorder=3)
ax.set_yticks(range(4), [k[1] for k in reversed(kinds)]); ax.tick_params(axis='y', labelcolor=INK)
shown = [10000, 20000, 30000, 40000, 50000, 60000]
ax.set_xticks([MB(n) for n in shown], [f'{n:,}' for n in shown]); ax.set_xlabel('levels of the recursion, at the place that their terms reach')
save(fig, 'overrun.png')
print(len(rows), 'steps of Datalog,', len(state), 'of Prolog, answers', answers, '| runs', len(runs), [sum(1 for _, w in runs if (w.strip() == k[0] or k[0] == 'out of bounds' and w.strip().endswith(k[0]))) for k in kinds])
