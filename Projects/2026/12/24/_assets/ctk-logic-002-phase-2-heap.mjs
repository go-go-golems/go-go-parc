// The top of the heap at each function entry of a deep recursion, with the code before phase 2 and with the finished code.
// DIR is a checkout of compiler-toolkit at 8bd2c17 with node_modules. The older sources are written to DIR/apps/.before.
//   node --conditions=ctk-source --stack-size=4000 ctk-logic-002-phase-2-heap.mjs DIR
import { execSync } from 'node:child_process';
const [root] = process.argv.slice(2), load = file => import(`file://${root}/${file}`);
const before = commit => {
  execSync(`mkdir -p apps/.before/${commit} && git archive ${commit} apps/prolog/src | tar -x -C apps/.before/${commit}`, { cwd: root });
  return `apps/.before/${commit}/apps/prolog/src`;
};
const TEXT = `f(0, a) :- !.
f(N, X) :- M is N - 1, f(M, Y), X = g(Y, N, N, N, N, N).
ok(a, _) :- !.
ok(g(Y, N, N, N, N, N), N) :- M is N - 1, ok(Y, M).`;
const sizes = { heapBytes: 1 << 20, envBytes: 1 << 21, choiceBytes: 1 << 20, trailBytes: 1 << 20 }, N = 40000, EVERY = 1000;
console.log(TEXT + `\n\n?- f(${N}, X), ok(X, ${N}).   in a heap of 1 MB, WebAssembly, not optimized`);
for (const [title, src] of [['before phase 2 (55c61fb)', before('55c61fb')], ['finished (8bd2c17)', 'apps/prolog/src']]) {
  const { prolog, engines, trace, writeq } = await load(src + '/index.ts');
  const c = prolog.open(TEXT, { compile: { ...sizes, trace: 200000 } }).compile(`f(${N}, X), ok(X, ${N})`), engine = engines.wasm(c.program, c.at.end), out = engine.start();
  const word = at => engine.memory().getInt32(at, true);
  const entries = trace(c, engine), returns = entries.findIndex(e => e.name === 'f/2 2.1');
  console.log(`\n=== ${title}`);
  console.log(`result ${['no', 'yes', 'error ' + (out === 2 ? writeq(c.symbols.read(engine.memory(), word(c.at.error))) : '')][out]}`);
  console.log(`heap ${(c.at.env - c.at.heap) / 4} cells${c.at.collections ? `, ${word(c.at.collections)} collections` : ''}; ${entries.length} function entries, the first return is entry ${returns}`);
  console.log(`highest top of the heap at a function entry: ${entries.reduce((m, e) => Math.max(m, e.h), 0)} cells`);
  console.log('entry top function');
  entries.forEach((e, i) => { if (i % EVERY === 0 || i === returns || i === entries.length - 1) console.log(`${i} ${e.h} ${e.name}`); });
}
