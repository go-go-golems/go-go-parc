// What a deep recursion answers when returns fill the heap. The right answer is `yes` for every depth, or a stop for full memory.
// The program is the one of scripts/08-heap-overrun-by-returns.mjs in the ticket CTK-LOGIC-002, with more depths.
//   node --conditions=ctk-source --stack-size=4000 ctk-logic-002-phase-1-overrun.mjs DIR > ctk-logic-002-phase-1-overrun.txt
const [root] = process.argv.slice(2), m = await import(`file://${root}/apps/prolog/src/index.ts`), { conjuncts } = await import(`file://${root}/apps/prolog/src/reader.ts`);
const areas = { heapBytes: 1 << 20, envBytes: 1 << 21, choiceBytes: 1 << 20, trailBytes: 1 << 20 };
const TEXT = `f(0, a) :- !.
f(N, X) :- M is N - 1, f(M, Y), X = g(Y, N, N, N, N, N).
ok(a, _) :- !.
ok(g(Y, N, N, N, N, N), N) :- M is N - 1, ok(Y, M).`;
console.log(TEXT);
for (let n = 2500; n <= 60000; n += 2500) {
  const c = m.compile(m.readProgram(TEXT).clauses, conjuncts(m.readGoal(`f(${n}, X), ok(X, ${n})`)), areas), e = m.engines.wasm(c.program, c.at.end);
  if (n === 2500) console.log(Object.entries(c.at).map(([k, v]) => `${k} ${v}`).join('  '), '\n');
  let outcome, heap = '';
  try { outcome = ['no', 'yes', 'error'][e.start()]; if (outcome === 'yes') heap = `, ${e.heap() / 4} words of the heap in use`; } catch (x) { outcome = x.message; }
  console.log(`N = ${n}: ${outcome}${heap}`);
}
