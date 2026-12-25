// The examples of the report "What an operation needs besides its arguments".
// DIR is a clone of compiler-toolkit that has the three commits. Nothing is written there: the versions of the toolkit are
// unpacked into a temporary folder. The toolkit has no dependencies, so its sources run as they are (Node 22.18 or later).
//   node ctk-regions-001-example.mjs DIR
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const [dir] = process.argv.slice(2), folder = mkdtempSync(tmpdir() + '/ctk-regions-');
process.on('exit', () => rmSync(folder, { recursive: true, force: true }));
const load = async commit => {
  mkdirSync(`${folder}/${commit}`);
  execFileSync('bash', ['-c', 'git -C "$1" archive "$2" packages/toolkit/src packages/toolkit/package.json | tar -x -C "$3"', 'bash', dir, commit, `${folder}/${commit}`]);
  return (await import(`${folder}/${commit}/packages/toolkit/src/index.ts`)).tk;
};
const BEFORE_139 = 'b7e86ec8', BEFORE_143 = '1f606c42', MAIN = '8641b84';
const tk = await load(MAIN);
const title = s => console.log(`\n=== ${s}`);
const attempt = f => { try { return f(); } catch (e) { return `${e.name}: ${e.message.split('\n')[0]}`; } };
const counts = (fn, kinds) => kinds.map(k => `${k} ${fn.values(k).length}`).join(', ');

// ---------------------------------------------------------------- 1. a clock cycle
const circuit = (tk, and = { commutative: true }, next = { into: 0 }) => tk.ir('circuit').use(tk.frag.cfg)
  .op('and', { args: 2, ...and, eval: ([a, b]) => a & b })
  .op('reg', { attrs: { key: 'str' }, eval: (_, { key }, m) => m.now[key] })
  .op('next', { args: 2, effect: 'write', ...next, result: false, eval: ([, bit], _, m, v) => { m.next[v.arg(0).key] = bit; } })
  .op('out', { args: 1, attrs: { pin: 'str' }, effect: 'write', result: false, eval: ([bit], { pin }, m) => { m.pins[pin] = bit; } });
const step = ir => ir.module().fn('step', ['a', 'b'], (b, x, y) => {
  const bit = b.and(x, y);
  b.out(bit, 'left');
  b.out(b.and(y, x), 'right');
  b.next(b.reg('unused'), bit);
  b.ret(bit);
});
title('1. one cycle, as it is written');
const f1 = step(circuit(tk));
console.log(String(f1));
title('1. after cse');
f1.apply(tk.std.cse);
console.log(String(f1));
title('1. after sweep');
f1.apply(tk.std.sweep);
console.log(String(f1));
title('1. what each declaration is worth: operations left after cse, dce and sweep');
for (const [name, ir] of [['commutative and into', circuit(tk)], ['without commutative', circuit(tk, {})], ['without into', circuit(tk, undefined, {})]])
  console.log(`${name}: ${counts(step(ir).apply(tk.std.cse).apply(tk.std.dce).apply(tk.std.sweep), ['and', 'out', 'reg', 'next'])}`);
console.log(`dce alone: ${counts(step(circuit(tk)).apply(tk.std.dce), ['and', 'out', 'reg', 'next'])}`);

// ---------------------------------------------------------------- 2. words and bits
const cut = (x, w) => (x & (2 ** w - 1)) >>> 0;
const clocked = tk.fragment('clocked').define(ir => ir
  .op('input', { attrs: { pin: 'str', w: 'int?' }, eval: (_, { pin }, m) => m.in[pin] })
  .op('reg', { attrs: { reg: 'str', w: 'int?' }, eval: (_, { reg }, m) => m.now[reg] ?? 0 })
  .op('next', { args: '*', effect: 'write', into: 0, result: false, eval: ([q, d, enable = 1], _, m, v) => { m.next[v.arg(0).reg] = enable ? d : q; } })
  .op('output', { args: 1, attrs: { pin: 'str' }, effect: 'write', result: false, eval: ([x], { pin }, m) => { m.out[pin] = x; } })
  .op('end', { terminator: true, control: () => ({ ret: 0 }) }));
const Words = tk.ir('words').use(tk.frag.cfg, clocked)
  .op('const', { attrs: { value: 'int' }, eval: (_, { value }) => value })
  .op('add', { args: 2, attrs: { w: 'int' }, commutative: true, eval: ([a, b], { w }) => cut(a + b, w) })
  .op('eq', { args: 2, attrs: { w: 'int' }, commutative: true, eval: ([a, b]) => +(a === b) })
  .op('mux', { args: 3, attrs: { w: 'int' }, eval: ([s, a, b]) => (s ? a : b) });
const Gates = tk.ir('gates').use(tk.frag.cfg, clocked)
  .op('const', { attrs: { value: 'int' }, eval: (_, { value }) => value })
  .op('and', { args: 2, commutative: true, eval: ([a, b]) => a & b })
  .op('xor', { args: 2, commutative: true, eval: ([a, b]) => a ^ b })
  .op('not', { args: 1, eval: ([a]) => a ^ 1 });
const words = Words.module();
words.fn('top', [], b => {
  const on = b.input({ pin: 'on', w: 1 }), n = b.reg({ reg: 'n', w: 4 }).named('n');
  const up = b.mux(b.eq(n, b.const(9), { w: 4 }), b.const(0), b.add(n, b.const(1), { w: 4 }), { w: 4 });
  b.next(n, b.mux(on, up, n, { w: 4 }));
  b.output(n, { pin: 'digit' });
  b.end();
});
const bits = tk.lower(Words, Gates, 'bits', { many: true })
  .op('const', (v, b) => [0, 1, 2, 3].map(k => b.const(v.value >> k & 1)))
  .op('input', (v, b) => b.input({ pin: v.pin }))
  .op('reg', (v, b) => Array.from({ length: v.w }, (_, k) => b.reg({ reg: `${v.reg}[${k}]` })))
  .op('add', (v, b, [x, y]) => {
    let carry = b.const(0);
    return x.map((p, k) => {
      const half = b.xor(p, y[k]), sum = b.xor(half, carry);
      carry = b.not(b.and(b.not(b.and(p, y[k])), b.not(b.and(half, carry))));
      return sum;
    });
  })
  .op('eq', (v, b, [x, y]) => x.map((p, k) => b.not(b.xor(p, y[k]))).reduce((p, q) => b.and(p, q)))
  .op('mux', (v, b, [[s], x, y]) => x.map((p, k) => b.xor(y[k], b.and(s, b.xor(p, y[k])))))
  .op('next', (v, b, [q, d, enable]) => { q.forEach((r, k) => b.next(r, d[k], ...(enable || []))); })
  .op('output', (v, b, [x]) => { x.forEach((p, k) => b.output(p, { pin: `${v.pin}[${k}]` })); })
  .same('end');
const gates = bits.run(words);
const tidy = tk.pass('tidy').rules(tk.rules('tidy', Gates)
  .rule('and-0').match('and(x, const 0)').to((_, b) => b.const(0))
  .rule('and-1').match('and(x, const 1)').to(({ x }) => x)
  .rule('xor-0').match('xor(x, const 0)').to(({ x }) => x)
  .rule('xor-1').match('xor(x, const 1)').to(({ x }, b) => b.not(x))
  .rule('not-not').match('not(not(x))').to(({ x }) => x));
// every state and every input: 16 x 2 cycles, each compared on the output and on what the register holds next
const word = (o, name) => [0, 1, 2, 3].reduce((n, k) => n | o[`${name}[${k}]`] << k, 0);
const sameCircuit = gates => {
  let same = 0;
  for (let n = 0; n < 16; n++) for (const on of [0, 1]) {
    const a = { in: { on }, now: { n }, next: {}, out: {} }, g = { in: { on }, now: Object.fromEntries([0, 1, 2, 3].map(k => [`n[${k}]`, n >> k & 1])), next: {}, out: {} };
    words.run('top', [], a);
    gates.run('top', [], g);
    if (a.out.digit === word(g.out, 'digit') && a.next.n === word(g.next, 'n')) same++;
  }
  return `${same} of 32 cycles agree`;
};
const top = gates.fn('top'), logic = () => ['and', 'xor', 'not'].reduce((n, k) => n + top.values(k).length, 0);
title('2. a decimal counter: gates after each pass');
console.log(`words: ${counts(words.fn('top'), ['add', 'eq', 'mux'])}`);
console.log(`lowered to bits: ${logic()} gates; ${sameCircuit(gates)}`);
for (let round = 1, before = -1; before !== logic(); round++) {
  before = logic();
  const line = [];
  for (const [name, p] of [['fold', tk.std.fold], ['tidy', tidy], ['cse', tk.std.cse], ['sweep', tk.std.sweep]]) { gates.apply(p); line.push(`${name} ${logic()}`); }
  console.log(`round ${round}: ${line.join(', ')}`);
}
console.log(`at the end: ${counts(top, ['and', 'xor', 'not', 'reg', 'next', 'output'])}; ${sameCircuit(gates)}`);

// ---------------------------------------------------------------- 3. bodies
const sums = tk => tk.ir('sums').use(tk.frag.cfg, tk.frag.regions)
  .op('const', { attrs: { value: 'i32' }, type: 'i32', eval: (_, { value }) => value })
  .op('add', { args: 2, type: v => { if (v.args[0].type !== v.args[1].type) throw new TypeError(`add of ${v.args[0].type} and ${v.args[1].type}`); return v.args[0].type; }, eval: ([x, y]) => x + y })
  .op('mul', { args: 2, type: 'i32', commutative: true, eval: ([x, y]) => Math.imul(x, y) })
  .op('div', { args: 2, type: 'i32', speculate: false, eval: ([x, y]) => { if (y === 0) throw new RangeError('division by zero'); return (x / y) | 0; } })
  .op('load', { args: 2, type: 'i32', ambient: true, speculate: false, eval: ([t, i]) => t[i] })
  .op('sum', { args: 1, type: 'i32', regions: () => [['i32']], eval: ([n], _a, _c, _v, [body]) => { let r = 0; for (let i = 0; i < n; ++i) r = (r + body(i)[0]) | 0; return r; } })
  .op('sum1', { args: 1, type: 'i32', regions: () => [['i32']], runs: () => true, eval: ([n], _a, _c, _v, [body]) => { let r = 0, i = 0; do r = (r + body(i)[0]) | 0; while (++i < n); return r; } });
const Sums = sums(tk);
title('3. the sum of a prefix');
const m3 = Sums.module();
m3.fn('prefix', ['n', 't'], (b, n, t) => { b.ret(b.sum(n, (sub, i) => sub.load(t, i))); }, { types: ['i32', 'array'] });
console.log(String(m3.fn('prefix')));
console.log('prefix(0, t), prefix(4, t) =', m3.run('prefix', [0, [3, 1, 4, 1]]), m3.run('prefix', [4, [3, 1, 4, 1]]));

title('3. two bodies beside each other: a pass that knows no scopes, and cse');
const beside = () => { const m = Sums.module(); m.fn('f', ['n', 'm', 'x'], (b, n, m, x) => { b.ret(b.add(b.sum(n, (s, i) => s.add(i, s.mul(x, x))), b.sum(m, (s, i) => s.mul(i, s.mul(x, x))))); }, { types: ['i32', 'i32', 'i32'] }); return m; };
const naive = tk.pass('naive').run(fn => {
  const seen = new Map();
  for (const v of fn.values()) {
    if (!v.pure || !v.hasResult || v.regions || v.kind === 'arg') continue;
    const key = `${v.kind}(${v.args.map(a => a.id)})${JSON.stringify(v.attrs)}`;
    if (seen.has(key)) v.replaceWith(seen.get(key)); else seen.set(key, v);
  }
});
const wrong = beside();
wrong.fn('f').apply(naive);
console.log(String(wrong.fn('f')));
try { wrong.fn('f').apply(tk.std.verifySSA); console.log('verifySSA: accepted'); } catch (e) { console.log(`verifySSA: ${e.message}`); }
const show = m => ['f(3, 3, 5) = ' + attempt(() => m.run('f', [3, 3, 5])), 'f(0, 3, 5) = ' + attempt(() => m.run('f', [0, 3, 5]))].join(', ');
console.log(`as written: ${show(beside())}`);
console.log(`the pass without scopes: ${show(wrong)}`);
const right = beside();
right.fn('f').apply(tk.std.cse).apply(tk.std.verifySSA);
console.log(`cse: ${counts(right.fn('f'), ['mul'])}; ${show(right)}`);
right.fn('f').apply(tk.std.hoist).apply(tk.std.cse).apply(tk.std.verifySSA);
console.log(`hoist and cse: ${counts(right.fn('f'), ['mul'])}; ${show(right)}`);
console.log(String(right.fn('f')));

title('3. a loop that never runs, and a division');
for (const kind of ['sum', 'sum1']) {
  const m = Sums.module();
  const fn = m.fn('f', ['n', 'x', 'y'], (b, n, x, y) => { b.ret(b[kind](n, (s, i) => s.add(i, s.div(x, y)))); }, { types: ['i32', 'i32', 'i32'] });
  const runs = () => `f(0, 6, 0) = ${attempt(() => m.run('f', [0, 6, 0]))}; f(3, 6, 2) = ${m.run('f', [3, 6, 2])}`;
  console.log(`${kind}, as written: ${runs()}`);
  fn.apply(tk.std.hoist).apply(tk.std.verifySSA);
  console.log(`${kind}, after hoist: the division is ${fn.values('div')[0].block.owner ? 'still in the body' : 'in front of the loop'}; ${runs()}`);
}

title('3. a write inside a body');
const Step = tk.ir('step').use(tk.frag.cfg, tk.frag.regions)
  .op('reg', { attrs: { key: 'str' }, eval: (_, { key }, ctx) => ctx.now[key] })
  .op('next', { args: 2, effect: 'write', into: 0, result: false, eval: ([, x], _, ctx, v) => { ctx.next[v.arg(0).key] = x; } })
  .op('enabled', { args: 1, regions: () => [['bit']], result: false, eval: ([on], _, _c, _v, [body]) => { if (on) body(on); } });
const fs = Step.module().fn('step', ['on'], (b, on) => {
  const live = b.reg('live'), dead = b.reg('dead');
  b.enabled(on, (s, bit) => { s.next(live, bit); });
  b.enabled(on, (s, bit) => { s.next(dead, bit); });
  b.ret(live);
});
console.log(String(fs));
fs.apply(tk.std.sweep).apply(tk.std.verifySSA);
console.log(String(fs));

// ---------------------------------------------------------------- 4. copies
title('4. one body, lowered four times, and written as text');
const Plain = tk.ir('plain').use(tk.frag.cfg)
  .op('const', { attrs: { value: 'i32' }, eval: (_, { value }) => value })
  .op('add', { args: 2, eval: ([x, y]) => (x + y) | 0 })
  .op('load', { args: 2, eval: ([xs, i]) => xs[i] });
const four = tk.lower(Sums, Plain, 'four terms').same('load')
  .op('sum', (v, b, _args, _blocks, inner) => {
    let total = b.const(0);
    for (let i = 0; i < 4; ++i) total = b.add(total, inner.body(v.regions[0], b, [b.const(i)])[0]);
    return total;
  }).run(m3);
console.log(String(four.fn('prefix')));
console.log('prefix(4, t) =', four.run('prefix', [4, [3, 1, 4, 1]]));
const js = tk.emit(Sums)
  .op('load', (_, [xs, i]) => `${xs}[${i}]`)
  .op('sum', (v, [n], out) => {
    const acc = out.fresh('sum'), i = out.fresh('i');
    out.line(`let ${acc} = 0;`);
    out.line(`for (let ${i} = 0; ${i} < ${n}; ++${i}) {`);
    out.indented(() => { out.line(`${acc} = (${acc} + ${out.body(v.regions[0], [i])[0]}) | 0;`); });
    out.line('}');
    return acc;
  })
  .op('ret', (_, [x], out) => out.line(`return ${x};`));
console.log(js.run(m3.fn('prefix'), ['n', 't']));

// ---------------------------------------------------------------- 5. what the reviews found, before and after
title('5. the reviews: the same program on two versions of the toolkit');
const both = async (name, before, f) => { console.log(`${name}\n  before ${before}: ${attempt(() => f(old[before]))}\n  after: ${attempt(() => f(tk))}`); };
const old = { [BEFORE_139]: await load(BEFORE_139), [BEFORE_143]: await load(BEFORE_143) };
await both('the target of a branch, copied with .same(\'br\')', BEFORE_139, tk => {
  const ir = tk.ir('jump').use(tk.frag.cfg), m = ir.module();
  m.fn('f', ['x'], (b, x) => { const next = b.block('next'); b.br(next); b.at(next).ret(x); });
  return tk.lower(ir, ir, 'copy').same('br', 'ret').run(m).run('f', [7]);
});
await both('sweep, on an expression whose last operation writes a register', BEFORE_139, tk => {
  const b = tk.ir('e').op('in', { attrs: { pin: 'str' } }).op('reg').op('set', { args: 2, into: 0, effect: 'write' }).builder(), root = b.set(b.reg(), b.in('x'));
  root.apply(tk.std.sweep);
  return `the last operation is ${root.erased ? 'erased' : 'there'}`;
});
const Big = tk => tk.ir('big').use(tk.frag.cfg).op('lit', { attrs: { value: 'any' }, eval: (_, { value }) => value }).op('pair', { args: 2, eval: ([x, y]) => [x, y] });
await both('cse, attributes 1n and 1n', BEFORE_139, tk => { const m = Big(tk).module(), f = m.fn('f', [], b => { b.ret(b.pair(b.lit(1n), b.lit(1n))); }); f.apply(tk.std.cse); return `${f.values('lit').length} lit`; });
await both('cse, attributes Symbol(x) and Symbol(y)', BEFORE_139, tk => {
  const m = Big(tk).module(), f = m.fn('f', [], b => { b.ret(b.pair(b.lit(Symbol('x')), b.lit(Symbol('y')))); });
  f.apply(tk.std.cse);
  return `f() = [${m.run('f', []).map(String)}]`;
});
await both('an analysis of the parameter types, after typed(\'f64\')', BEFORE_143, tk => {
  const m = sums(tk).module(), f = m.fn('f', ['x'], (b, x) => { b.ret(b.add(x, x)); }, { types: ['i32'] }), types = tk.analysis('types', fn => fn.params.map(p => String(p.type)).join());
  f.get(types);
  f.params[0].typed('f64');
  return `the parameter is ${f.params[0].type}, the analysis says ${f.get(types)}, the addition is ${f.values('add')[0].type}`;
});
await both('typed(\'f64\') on a snapshot', BEFORE_143, tk => {
  const m = sums(tk).module();
  m.fn('f', ['x'], (b, x) => { b.ret(x); }, { types: ['i32'] });
  const s = m.snapshot();
  s.fn('f').params[0].typed('f64');
  return `the snapshot says ${s.fn('f').params[0].type}`;
});
for (const [name, copy] of [['clone', (m) => m.clone()], ['.same(\'sum\', …)', (m, tk) => tk.lower(m.ir, m.ir).same('sum', 'load', 'ret').run(m)]])
  await both(`a note on a body, after ${name}`, BEFORE_143, tk => {
    const m = sums(tk).module(), note = tk.attr('note');
    m.fn('f', ['n', 't'], (b, n, t) => { b.ret(b.sum(n, (s, i) => s.load(t, i))); }, { types: ['i32', 'array'] });
    note.set(m.fn('f').values('sum')[0].regions[0], 'at most 8 rounds');
    return String(note.get(copy(m, tk).fn('f').values('sum')[0].regions[0]));
  });

title('5. what verifySSA says about two of the results before');
{
  const tk = old[BEFORE_143], check = f => { try { f.apply(tk.std.verifySSA); return 'accepted'; } catch (e) { return e.message.split('\n').slice(1).map(l => l.trim()).join(' '); } };
  const m = sums(tk).module(), f = m.fn('f', ['x'], (b, x) => { b.ret(b.add(x, x)); }, { types: ['i32'] });
  f.params[0].typed('f64');
  console.log(`a parameter with a second type: ${check(f)}`);
  const n = sums(tk).module(), note = tk.attr('note');
  n.fn('f', ['n', 't'], (b, n, t) => { b.ret(b.sum(n, (s, i) => s.load(t, i))); }, { types: ['i32', 'array'] });
  note.set(n.fn('f').values('sum')[0].regions[0], 'at most 8 rounds');
  console.log(`a copy that has lost a note: ${check(n.clone().fn('f'))}`);
}
