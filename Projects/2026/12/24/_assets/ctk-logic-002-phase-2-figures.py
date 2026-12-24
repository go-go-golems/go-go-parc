#!/usr/bin/env python3
"""Draws the figures of the report on phase 2 of CTK-LOGIC-002.
ctk-logic-002-phase-2-example.txt and -heap.txt come from the .mjs files of the same names. The times of the third figure are
those of the tickets: sources/18-without-the-new-features.txt of CTK-DATALOG-003 (strategy delta, the middle one of three runs)
and sources/prolog-002-speed.md of CTK-PROLOG-002.
  python3 ctk-logic-002-phase-2-figures.py"""
import re
from pathlib import Path
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib import font_manager

HERE = Path(__file__).resolve().parent
for face in ('Regular', 'SemiBold'):
    path = Path(f'/usr/share/fonts/opentype/inter/Inter-{face}.otf')
    if path.exists():
        font_manager.fontManager.addfont(str(path))
INK, SOFT, GRID, BLUE, ORANGE = '#191919', '#666666', '#e4e4e4', '#257de0', '#f47230'
PLAIN = {'facecolor': 'white', 'edgecolor': 'none', 'pad': 1}     # behind a label, so that no line goes through it
names = {f.name for f in font_manager.fontManager.ttflist}
plt.rcParams.update({
    'font.family': 'Inter' if 'Inter' in names else 'DejaVu Sans', 'font.size': 11, 'text.color': INK, 'axes.edgecolor': SOFT,
    'axes.labelcolor': SOFT, 'xtick.color': SOFT, 'ytick.color': SOFT, 'axes.spines.top': False, 'axes.spines.right': False,
    'axes.spines.left': False, 'ytick.left': False, 'axes.titlesize': 12, 'axes.titlelocation': 'left', 'axes.titlepad': 12,
    'savefig.dpi': 200, 'savefig.bbox': 'tight',
})


def side_area():
    text = (HERE / 'ctk-logic-002-phase-2-example.txt').read_text()
    steps = ['findall/3\nbegins', 'answer\nweb', 'answer\nlog', 'answer\nhttp', 'error is\nthrown', 'handler\ntakes it', 'answer\nfailed(http)']
    fig, axes = plt.subplots(1, 2, figsize=(10.6, 4.3), sharey=True)
    for ax, title, head, color in ((axes[0], 'Before 8e57483: L = [failed(http)]', 'Prolog, before 8e57483', ORANGE),
                                   (axes[1], 'Finished: L = [web,log,http,failed(http)]', 'Prolog, finished', BLUE)):
        part = text.split(f'=== {head}')[1].split('===')[0]
        moves = [(int(a), int(b)) for a, b in re.findall(r'side area\s+(\d+) -> (\d+)', part)]
        ends = [moves[0][0]] + [b for _, b in moves[:-1]]            # the last move gives the list to the program
        x = range(len(ends))
        ax.grid(axis='y', color=GRID, linewidth=1)
        ax.set_axisbelow(True)
        ax.step(x, ends, where='post', color=color, linewidth=2)
        ax.plot(x, ends, 'o', color=color, markersize=6)
        for k, end in enumerate(ends):
            down = k > 0 and end < ends[k - 1]
            ax.annotate(str(end), (k, end), (-7, 6) if down else (0, 8), textcoords='offset points', ha='right' if down else 'center', fontsize=10, color=INK)
        ax.set_xticks(list(x), steps, fontsize=8.5)
        ax.set_xlim(-.4, 6.5)
        ax.set_title(title)
    old, new = axes
    old.axhline(2, color=INK, linewidth=1, linestyle=(0, (4, 3)), zorder=1)
    old.text(1.15, 1.45, 'noted when catch/3 began, and restored here', color=SOFT, fontsize=9.5, va='top')
    new.axhline(12, color=INK, linewidth=1, linestyle=(0, (4, 3)), zorder=1)
    new.text(-.35, 12.35, 'end of the answers, read when\nthe error is caught', color=SOFT, fontsize=9.5, va='bottom')
    old.set_ylabel('end of the side area, in words')
    old.set_ylim(0, 18)
    fig.tight_layout(w_pad=2.5)
    fig.savefig(HERE / 'ctk-logic-002-phase-2-side-area.png')


def heap():
    text = (HERE / 'ctk-logic-002-phase-2-heap.txt').read_text()
    fig, ax = plt.subplots(figsize=(9.4, 4.7))
    ax.grid(axis='y', color=GRID, linewidth=1)
    ax.set_axisbelow(True)
    curves = {}
    for head in ('before phase 2', 'finished'):
        part = text.split(f'=== {head}')[1].split('===')[0]
        curves[head] = [(int(a), int(b)) for a, b in re.findall(r'^(\d+) (\d+) \S.*$', part, re.M)]
    END, MARGIN = 262144, 131072 // 4
    ax.axhspan(END, 300000, color='#fdebe2', zorder=0)
    ax.axhline(END, color=ORANGE, linewidth=1)
    ax.axhline(END - MARGIN, color=BLUE, linewidth=1, linestyle=(0, (4, 3)))
    ax.plot(*zip(*curves['before phase 2']), color=ORANGE, linewidth=2)
    ax.plot(*zip(*curves['finished']), color=BLUE, linewidth=3.2, alpha=.9)
    ax.plot(*curves['finished'][-1], 'o', color=BLUE, markersize=7)
    ax.plot(*curves['before phase 2'][-1], 'o', color=ORANGE, markersize=7)
    ax.axvline(40002, color=SOFT, linewidth=1)
    ax.text(39300, 152500, 'calls of f/2:\nthe heap is tested\nat each of them', ha='right', color=SOFT, fontsize=10, bbox=PLAIN)
    ax.text(44500, 9000, 'clauses that go on after their call:\nno test before phase 2, now one at each return', color=SOFT, fontsize=10)
    ax.text(300, END + 5000, 'environments, behind the end of the heap', color=ORANGE, fontsize=10)
    ax.text(300, END - MARGIN - 12500, 'limit of the finished code', color=BLUE, fontsize=10)
    ax.annotate('before phase 2: answer no', curves['before phase 2'][-1], (-12, -4), textcoords='offset points', color=INK, fontsize=10, ha='right')
    ax.annotate('finished:\nresource_error(memory)', curves['finished'][-1], (10, -30), textcoords='offset points', color=INK, fontsize=10, ha='left', bbox=PLAIN)
    ax.set_xlim(0, 80000)
    ax.set_ylim(0, 300000)
    ax.set_xticks(range(0, 80001, 20000), [f'{x:,}' for x in range(0, 80001, 20000)])
    ax.set_yticks(range(0, 300001, 50000), [f'{y:,}' for y in range(0, 300001, 50000)])
    ax.set_xlabel('function entries')
    ax.set_title('Top of the heap in cells, f(40000, X) in a heap of 1 MB')
    fig.savefig(HERE / 'ctk-logic-002-phase-2-heap.png')


def cost():
    datalog = [('paths, two recursive goals', 1436, 1527, 1302), ('same generation', 692, 785, 526), ('paths, one recursive goal', 459, 534, 313)]
    prolog = [('nrev', 4.4, 21.1), ('tak', 1.5, 6.2), ('qsort', 8.1, 4.7), ('queens', 1.8, 14.3), ('deriv', -.1, .5), ('zebra', 2.2, 1.2), ('primes', 5.8, 7.8)]
    fig, (left, right) = plt.subplots(1, 2, figsize=(10.6, 4.4), gridspec_kw={'width_ratios': [1, 1.15]})
    for ax, rows in ((left, datalog), (right, prolog)):
        ax.grid(axis='x', color=GRID, linewidth=1)
        ax.set_axisbelow(True)
        ax.axvline(0, color=SOFT, linewidth=1.2)
        ax.set_yticks(range(len(rows)), [r[0] for r in rows], color=INK)
        ax.set_ylim(len(rows) - .5, -.9)
        ax.set_xlabel('change of the time, %')
    for y, (_, a, first, now) in enumerate(datalog):
        p, q = 100 * (first / a - 1), 100 * (now / a - 1)
        left.plot([q, p], [y, y], color=GRID, linewidth=3, zorder=1)
        left.plot(p, y, 'o', color='white', markeredgecolor=ORANGE, markeredgewidth=2, markersize=8)
        left.plot(q, y, 'o', color=BLUE, markersize=9)
        left.annotate(f'{p:+.0f}', (p, y), (9, -4), textcoords='offset points', fontsize=10)
        left.annotate(f'{q:+.0f}', (q, y), (-9, -4), textcoords='offset points', fontsize=10, ha='right')
    left.set_xlim(-45, 30)
    left.text(4, -.55, 'first version', color=ORANGE, fontsize=10, va='center')
    left.text(-4, -.55, 'finished', color=BLUE, fontsize=10, va='center', ha='right')
    left.set_title('Datalog database, first evaluation')
    for y, (_, n, w) in enumerate(prolog):
        right.plot([n, w], [y, y], color=GRID, linewidth=3, zorder=1)
        right.plot(n, y, 'o', color=INK, markersize=8)
        right.plot(w, y, 'o', color='white', markeredgecolor=INK, markeredgewidth=2, markersize=8)
        low, high = sorted((n, w))
        right.annotate(f'{low:+.1f}', (low, y), (-9, -4), textcoords='offset points', fontsize=10, ha='right', bbox=PLAIN)
        right.annotate(f'{high:+.1f}', (high, y), (9, -4), textcoords='offset points', fontsize=10)
    right.set_xlim(-4, 25)
    right.text(4.4, -.55, 'machine code', color=INK, fontsize=10, va='center', ha='center')
    right.text(21, -.55, 'WebAssembly', color=INK, fontsize=10, va='center', ha='center')
    right.set_title('Prolog, finished code')
    fig.tight_layout(w_pad=2.5)
    fig.savefig(HERE / 'ctk-logic-002-phase-2-cost.png')


side_area()
heap()
cost()
