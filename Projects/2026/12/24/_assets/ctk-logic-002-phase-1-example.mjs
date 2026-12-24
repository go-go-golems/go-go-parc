// The example of the project report on phase 1 of CTK-LOGIC-002: one program in Datalog and in Prolog, and what becomes of it in Mid.
//   git worktree add --detach DIR 86832aa   (with node_modules)
//   node --conditions=ctk-source --stack-size=4000 ctk-logic-002-phase-1-example.mjs DIR > ctk-logic-002-phase-1-example.txt
const [root] = process.argv.slice(2), load = f => import(`file://${root}/${f}`);
const { datalog } = await load('apps/datalog/src/index.ts'), { open, withMid } = await load('apps/datalog/src/mid.ts');
const { prolog, engines, trace, optimize } = await load('apps/prolog/src/index.ts');
const { mid } = await load('packages/mid/src/index.ts'), { compileMid } = await load('packages/backend/src/index.ts');
const { compileRv32Mid } = await load('packages/backend/src/rv32.ts').catch(() => load('packages/backend/src/rv32/index.ts'));
const { wasmBinary } = await load('packages/backend/src/wasm.ts').catch(() => load('packages/backend/src/wasm/index.ts'));
const { instantiate } = await load('packages/run/src/runtime.ts'), { nativeInstance } = await load('packages/run/src/native/instance.ts');

const TEXT = `needs(app, web).
needs(app, log).
needs(web, http).
needs(log, http).
uses(X, Y) :- needs(X, Y).
uses(X, Z) :- needs(X, Y), uses(Y, Z).
`;
const title = s => console.log('\n== ' + s), pair = r => r.join('-');

title('the program'); console.log(TEXT.trimEnd());

title('Datalog: the rows of uses, then one more fact');
{
  const db = open(withMid(datalog.compiler(TEXT), { rows: 16 }).get('mid'), { engine: 'wasm' });
  console.log(db.relation('uses').size, 'rows:', db.relation('uses').rows().map(pair).join(' '));
  db.apply(b => b.insert('needs', 'http', 'app'));
  console.log('needs(http, app) added:', db.relation('uses').size, 'rows,', db.changes('uses').added.length, 'of them new:', db.changes('uses').added.map(pair).join(' '));
}
title('Prolog: the answers to uses(app, X), then with one more fact the first twelve');
console.log(prolog.open(TEXT).query('uses(app, X)').all().map(String).join(' ; '));
console.log(prolog.open(TEXT + 'needs(http, app).\n').query('uses(app, X)').all(12).map(String).join(' ; '));

title('Datalog: every function that runs, with the marks (start lo hi n) after it');
const low = withMid(datalog.compiler(TEXT), { rows: 16 }).get('mid');
console.log(low.relations.map(r => `${r.name}: rows at ${r.rows}, room ${r.room}`).join('; ') + `; memory ends at ${low.bytes}`);
{
  const vm = instantiate({ ...low.program, ir: low.program.ir.clone() }), words = [], word = v => words.includes(v) ? words.indexOf(v) : words.push(v) - 1;
  const mark = (id, k) => vm.globals[4 * id + k].value, call = vm.call.bind(vm);
  let found = [], matches = 0;
  vm.call = (f, args) => {
    const name = low.program.ir.meta.fnNames[f], r = call(f, args);
    if (name === 'insert uses') { matches++; found.push(args.map(x => words[x]).join('-') + (r[0] ?? r ? '' : ' (known)')); }
    else if (/^(rule|advance)/.test(name)) { console.log(`${name.padEnd(17)} ${low.relations.map(({ name, id }) => `${name} ${[0, 1, 2, 3].map(k => mark(id, k)).join(' ')}`).join(' | ')}  ${found.join(', ')}`.trimEnd()); found = []; }
    return r;
  };
  vm.invoke('begin', []); console.log('(begin is done, the four facts are inserted)');
  for (const { row } of low.facts) vm.invoke('insert needs', row.map(word));
  matches = 0; vm.invoke('update', []);
  console.log('words:', words.map((w, k) => `${w} ${k}`).join(', '), '| matches', matches, '| rows of uses in memory:', Array.from({ length: mark(1, 3) }, (_, k) => [0, 1].map(c => words[vm.mem0().dv.getInt32(low.relations[1].rows + 8 * k + 4 * c, true)]).join('-')).join(' '));
}

title('Prolog: every call, continuation and return to a choice point, with the state on entry');
{
  const c = prolog.open(TEXT, { compile: { trace: 1000 } }).compile('uses(app, X)'), e = engines.mid(c.program, c.at.end);
  console.log(Object.entries(c.at).map(([k, v]) => `${k} ${v}`).join('  '));
  for (let r = e.start(), seen = 0; ; r = e.redo()) {
    const all = trace(c, e);
    for (const x of all.slice(seen)) console.log(`${x.name.padEnd(20)} heap ${x.h}  environment ${String(x.e).padEnd(2)} choice point ${String(x.b).padEnd(3)} trail ${x.tr}  then ${x.cp}`);
    seen = all.length;
    console.log(r === 1 ? `-- answer: X = ${c.symbols.read(e.memory(), c.at.heap).value}` : `-- result ${r}`);
    if (r !== 1) break;
  }
}

/** jumps to a block that is on the path from the entry to the jump: one for each loop of these functions */
function jumpsBack(text) {
  const next = new Map(); let at;
  for (const line of text.split('\n')) { const label = /^  (\S+):$/.exec(line); if (label) next.set(at = label[1], []); else if (/^    (jump|br) /.test(line)) for (const [, to] of line.matchAll(/ ([^\s(,]+)\(/g)) next.get(at).push(to); }
  const path = new Set(), done = new Set(); let count = 0;
  const visit = b => { path.add(b); for (const to of next.get(b)) if (path.has(to)) count++; else if (!done.has(to)) visit(to); path.delete(b); done.add(b); };
  visit('entry');
  return count;
}
const compiled = prolog.open(TEXT).compile('uses(app, X)'), programs = { Datalog: low.program, Prolog: compiled.program };
title('what each module is made of, before the optimizer');
for (const [name, { ir }] of Object.entries(programs)) {
  const text = ir.fns.map(String).join('\n'), n = re => (text.match(re) ?? []).length;
  const loops = ir.fns.reduce((sum, f) => sum + jumpsBack(String(f)), 0);
  console.log(`${name}: ${ir.fns.length} functions, ${loops} jumps back, ${n(/^    (%\d+ = )?call /gm)} call, ${n(/^    (%\d+ = )?call_indirect /gm)} call_indirect, ${n(/tail\.call /g)} tail.call, ${n(/tail\.call_indirect /g)} tail.call_indirect, ${n(/\.load /g)} loads, ${n(/\.store /g)} stores, ${n(/global\.set /g)} global.set`);
  console.log('   ' + ir.fns.map(f => f.name).join(' | '));
}
const RULE = 'rule 0 insert 0', RETRY = 'uses/2 or 2 #0', NEXT = 'uses/2 2.1';
title(`Mid from the compiler: ${RULE}`); console.log(String(low.program.ir.fn(RULE)));
title(`Mid from the compiler: ${RETRY}`); console.log(String(compiled.program.ir.fn(RETRY)));
for (const p of Object.values(programs)) mid.standard.run(p.ir, {});
title(`after mid.standard: ${RULE}`); console.log(String(low.program.ir.fn(RULE)));
title(`after mid.standard: ${NEXT}`); console.log(String(compiled.program.ir.fn(NEXT)));
title(`after mid.standard: ${RETRY}`); console.log(String(compiled.program.ir.fn(RETRY)));

const asm = ({ module, ir }, target) => compileMid(module, ir.clone(), { target }).asm;
const body = (text, at) => { const lines = text.split('\n'), from = lines.indexOf(`__ctkw_f${at}:`); return lines.slice(from, lines.findIndex((l, i) => i > from && l.includes(`.size __ctkw_f${at}`))).join('\n'); };
for (const [target, what] of [['x64', 'x86-64'], ['a64', 'AArch64']]) for (const [p, name] of [[low.program, RULE], [compiled.program, RETRY], [compiled.program, NEXT]]) { title(`${what}: ${name}`); console.log(body(asm(p, target), p.ir.meta.fnNames.indexOf(name))); }

title('the size of each module on every target, after mid.standard');
for (const [name, p] of Object.entries(programs)) console.log(`${name}: ${p.ir.fns.length} functions, Wasm ${wasmBinary(p).length} bytes, ${['x64', 'a64'].map(t => `${t} ${asm(p, t).split('\n').filter(l => /^\s+[a-z]/.test(l)).length} instructions`).join(', ')}, RV32 ${compileRv32Mid(p.module, p.ir.clone()).assembled.bytes.length} bytes`);

title('the same modules, run: Mid\'s interpreter, Wasm, x86-64');
{
  const run = { mid: p => { const vm = instantiate({ ...p, ir: p.ir.clone() }); return [(n, ...xs) => vm.invoke(n, xs)[0], () => vm.mem0().dv]; },
    wasm: p => { const { exports } = new WebAssembly.Instance(new WebAssembly.Module(wasmBinary(p))); return [(n, ...xs) => exports[n](...xs), () => new DataView(exports.memory.buffer)]; },
    native: p => { const vm = nativeInstance(p), sig = new Map(p.module.exports.map(e => [e.name, e])); return [(n, ...xs) => vm.invoke(n, xs, { params: xs.map(() => 'i32'), results: /^(insert|size)/.test(n) ? ['i32'] : [] })[0], at => vm.snapshot(at, 128), () => vm.close()]; } };
  for (const [name, make] of Object.entries(run)) {
    const words = [], word = v => words.includes(v) ? words.indexOf(v) : words.push(v) - 1, [call, memory, close] = make(low.program), { rows } = low.relations[1];
    call('begin'); for (const { row } of low.facts) call('insert needs', ...row.map(word)); call('update');
    const n = call('size of uses'), dv = memory(rows), base = name === 'native' ? 0 : rows;
    console.log(`Datalog, ${name}: ${Array.from({ length: n }, (_, k) => [0, 4].map(c => words[dv.getInt32(base + 8 * k + c, true)]).join('-')).join(' ')}`); close?.();
  }
  for (const engine of ['mid', 'wasm', 'native']) console.log(`Prolog, ${engine}: ${prolog.open(TEXT, { engine }).query('uses(app, X)').all().map(String).join(' ; ')}`);
}
