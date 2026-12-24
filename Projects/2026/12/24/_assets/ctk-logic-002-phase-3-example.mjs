// The examples of the report. One fact is removed from a Datalog database and from a running Prolog program. Then each engine runs
// again in two changed versions: one takes its cheap test for proof in both directions, the other never trusts it.
// DIR is a checkout of compiler-toolkit at 2f7cc4f with node_modules. Nothing is written there: the versions are made in a temporary folder.
//   node --conditions=ctk-source --stack-size=4000 ctk-logic-002-phase-3-example.mjs DIR
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const COMMIT = '2f7cc4f', [dir, only] = process.argv.slice(2), folder = mkdtempSync(tmpdir() + '/ctk-phase-3-');
process.on('exit', () => rmSync(folder, { recursive: true, force: true }));
/** a copy of the app, with changes to its source. Each text has to be there exactly once */
let made = 0;
function version(app, changes = []) {
  const root = `${folder}/${++made}`;
  mkdirSync(root);
  execFileSync('bash', ['-c', 'git -C "$1" archive "$2" "apps/$3" | tar -x -C "$4"', 'bash', dir, COMMIT, app, root]);
  for (const link of ['packages', 'node_modules']) symlinkSync(`${dir}/${link}`, `${root}/${link}`);
  for (const [file, from, to] of changes) {
    const path = `${root}/apps/${app}/src/${file}`, text = readFileSync(path, 'utf8');
    if (text.split(from).length !== 2) throw Error(`${text.split(from).length - 1} times in ${file}: ${from}`);
    writeFileSync(path, text.replace(from, () => to));
  }
  return file => import(`${root}/apps/${app}/src/${file}`);
}
const title = s => console.log(`\n=== ${s}`);
const FACTS = 'calls(app, log).  calls(app, web).  calls(log, db).  calls(web, db).  calls(db, web).';

// ------------------------------------------------------------------------------------------------------------ Datalog
const RULES = 'uses(X, Y) :- calls(X, Y).\nuses(X, Z) :- uses(X, Y), calls(Y, Z).';
const DATALOG = {
  'finished': [],
  'any other match lets a row stay': [['repair.ts', 'height < Infinity && heights!.get(r)! >= height', 'false']],
  'no match lets a row stay': [['repair.ts', 'if (!stays(held)) {', 'if (!stays(held) || true) {']],
};
/** all pairs that a path of calls connects, by a plain search */
function reachable(edges) {
  const next = new Map(), out = new Set();
  for (const [a, b] of edges) next.set(a, [...next.get(a) ?? [], b]);
  for (const a of next.keys()) for (const work = [...next.get(a)], seen = new Set(); work.length;) { const b = work.pop(); if (!seen.has(b)) { seen.add(b); out.add(`${a} ${b}`); work.push(...next.get(b) ?? []); } }
  return out;
}
async function datalogs() {
  console.log(FACTS + '\n' + RULES);
  for (const [name, changes] of Object.entries(DATALOG)) {
    const load = version('datalog', changes), { datalog } = await load('index.ts'), { rank } = await load('repair.ts');
    title(`Datalog, ${name}`);
    const program = datalog.compiler(FACTS + '\n' + RULES).get('program'), db = datalog.open(program, { repair: Infinity });
    const group = program.plans.findIndex(p => p.component.predicates.some(q => q.name === 'uses'));
    const rows = () => {
      const past = db.past[group], heights = past.heights ?? rank(program.plans[group], program.bound.predicates.map(p => db.relation(p.name)), past.order).heights;
      return db.relation('uses').rows().map(r => `${heights.get(r)}:(${r.join(',')})`).join('  ');
    };
    console.log(`at first             ${rows()}`);
    for (const row of [['app', 'web'], ['log', 'db']]) {
      db.apply(b => b.remove('calls', ...row));
      const c = db.report.components.find(c => c.predicates.includes('uses')), { added, removed } = db.changes('uses'), show = rs => rs.map(r => `(${r.join(',')})`).join(' ') || '-';
      console.log(`- calls(${row})`.padEnd(21) + rows() + `\n${' '.repeat(21)}${JSON.stringify(c.repair)}  added ${show(added)}  removed ${show(removed)}`);
    }
    // A graph with 100 nodes and 200 edges, which loses 40 edges, one at a time
    let seed = 7;
    const random = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; }, edges = new Map();
    while (edges.size < 200) { const e = [`n${random(100)}`, `n${random(100)}`]; edges.set(e.join(), e); }
    const big = datalog.open(datalog.compiler([...edges.values()].map(e => `calls(${e}).`).join(' ') + RULES).get('program'), { repair: Infinity }), sum = { out: 0, back: 0, searched: 0 };
    const first = big.relation('uses').size;
    let bad = 0, worst = 0;
    const sizes = [first], read = [0];
    for (const key of [...edges.keys()].slice(0, 40)) {
      big.apply(b => b.remove('calls', ...edges.get(key)));
      edges.delete(key);
      const { repair } = big.report.components.find(c => c.predicates.includes('uses')), right = reachable(edges.values()), have = big.relation('uses').rows().map(r => r.join(' '));
      if (repair) for (const k in sum) sum[k] += repair[k];
      const wrong = have.filter(r => !right.has(r)).length, missing = right.size - (have.length - wrong);
      if (missing) throw Error('rows are missing');
      if (wrong) bad++;
      worst = Math.max(worst, wrong);
      sizes.push(have.length); read.push(sum.searched);
    }
    console.log(`100 services, 200 calls, 40 of them removed one after the other: uses had ${first} rows and has ${sizes.at(-1)}`);
    console.log(`  rows taken out ${sum.out}, of them back at once ${sum.back}, back in any way ${sum.out - first + sizes.at(-1)}; rows read for that ${sum.searched}; wrong rows after ${bad} of 40 batches, at most ${worst}`);
    console.log(`  series rows: ${sizes.join(' ')}\n  series read: ${read.join(' ')}`);
  }
}

// ------------------------------------------------------------------------------------------------------------ Prolog
const TEXT = ':- dynamic(calls/2).\n' + FACTS, small = { heapBytes: 1 << 20, envBytes: 1 << 18, choiceBytes: 1 << 18, sideBytes: 1 << 18, storeBytes: 1 << 16 };
const PROLOG = {
  'finished': [],
  'every call counts as over': [['store.ts', '    reads(newest, now);\n', '    c.branchOut(c.i(1), now);\n']],
  'no call counts as over': [['store.ts', '      c.branchOut(c.eq(end, at.readers), out);\n      const choice', '      c.branchOut(c.i(1), out);\n      const choice']],
};
async function prologs() {
  console.log('\n' + TEXT);
  for (const [name, changes] of Object.entries(PROLOG)) {
    const load = version('prolog', changes), { engines, prolog, solutions, writeq } = await load('index.ts'), { PROC, READER, REC, STORE } = await load('store.ts');
    title(`Prolog, ${name}`);
    /** the clauses in the store, and the calls that can come back */
    const look = ({ at, symbols }, e, print) => {
      const m = e.memory(), word = a => m.getInt32(a, true), long = a => m.getBigUint64(a, true), when = a => long(a) === 2n ** 64n - 1n ? '-' : `${long(a)}`, n = { clauses: 0, removed: 0, bytes: 0 };
      const text = x => writeq(symbols.read(m, x + REC.copy));
      for (let x = at.store + STORE.blocks; x < at.readers - 8; x += word(x) & ~1) if (word(x) & 1) {
        n[when(x + REC.died) === '-' ? 'clauses' : 'removed']++; n.bytes += word(x) & ~1;
        if (print) console.log(`   ${text(x).padEnd(18)} born ${when(x + REC.born)}   died ${when(x + REC.died)}`);
      } else if (print) console.log('   free');
      if (print) for (let r = at.readers, i = 0; r < word(at.store + STORE.readers); r += READER.size) {
        const waits = [];
        for (let x = word(r + READER.waiting); x; x = word(x + REC.wait)) waits.push(text(x));
        console.log(`   call ${i++} began at ${long(r)}; waiting for its end: ${waits.join(', ') || '-'}`);
      }
      return n;
    };
    const compile = (goal, text = TEXT, options = {}) => prolog.open(text, { compile: { ...small, ...options } }).compile(goal);
    const ask = (goal, text, options, engine = 'mid') => {
      const c = compile(goal, text, options), e = engines[engine](c.program, c.at.end), out = [];
      try { for (const v of solutions(c, e)) { out.push(c.query.map((q, i) => `${q.name} = ${writeq(v[i])}`).join(', ') || 'yes'); if (out.length === 1 && options?.print) look(c, e, true); if (out.length > 5) break; } }
      catch (x) { out.push(x.name === 'Uncaught' || x.term ? `error ${writeq(x.term)}` : `stopped: ${x.message.split('\n')[0]}`); }
      if (options?.print) { const n = look(c, e, false); console.log(`   behind the last answer: ${n.clauses} clauses, ${n.removed} removed ones`); }
      return out.join(' ; ') || 'no';
    };
    for (const [goal, print] of [['calls(app, S), retractall(calls(app, web))', true], ['calls(app, S), retractall(calls(app, web)), assertz(calls(app, cache))', false]]) {
      const answers = ask(goal, TEXT, { print });
      console.log(`?- ${goal}.\n   ${answers}`);
    }
    console.log(`   the same with a collection at every call: ${ask('calls(app, S), retractall(calls(app, web))', TEXT, { collect: 'stress' })}`);
    // Each step asks for one answer, does not want the others, and replaces the clause.
    const LOOP = '\nturn(0) :- !.\nturn(N) :- once(calls(app, S)), once(retract(calls(app, S))), assertz(calls(app, S)), M is N - 1, turn(M).';
    for (const n of [1, 10, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]) {
      const c = compile(`turn(${n})`, TEXT + LOOP), e = engines.wasm(c.program, c.at.end);
      let r; try { r = e.start(); } catch (x) { r = x.message; }
      console.log(`turn(${n}): ${r === 1 ? 'yes' : r === 2 ? `error ${writeq(c.symbols.read(e.memory(), e.memory().getInt32(c.at.error, true)))}` : r}, in the store: ${JSON.stringify(look(c, e, false))}`);
    }
  }
}

// ------------------------------------------------------------------------------------------------------------ what a program contains
const LINK = {
  'finished': [],
  'only what the text names is compiled': [['link.ts', 'if (NAMING.has(key) && !naming) {', 'if (false) {']],
  'everything is always compiled': [['link.ts', '  let naming = false;', '  let naming = true;'], ['link.ts', "  let auxiliaries = 0;", "  let auxiliaries = 0;\n  follow(cmp('$run', variable('_')));"]],
};
async function links() {
  const { wasmBinary } = await import(`${dir}/packages/backend/src/wasm/index.ts`).catch(() => import(`${dir}/node_modules/@go-go-golems/ctk-backend/src/wasm.ts`));
  for (const [name, changes] of Object.entries(LINK)) {
    const load = version('prolog', changes), { optimize, prolog } = await load('index.ts');
    title(`Linker, ${name}`);
    for (const goal of ['calls(app, S)', 'atom_chars(P, [c, a, l, l, s]), call(P, app, S)']) {
      const p = prolog.open(FACTS), c = p.compile(goal), functions = c.names.functions.length;
      optimize(c);
      let said; try { said = p.query(goal).all(5).map(String).join(' ; ') || 'no'; } catch (x) { said = x.message; }
      console.log(`?- ${goal}.\n   ${said}\n   ${functions} functions, ${wasmBinary(c.program).length} bytes of WebAssembly`);
    }
  }
}

// ------------------------------------------------------------------------------------------------------------ what a run leaves behind
const RUN = {
  'finished': [],
  'without the zeros': [['compile.ts', 'c.branchOut(c.eq(a, known), out); c.store(a, c.i(0));', 'c.branchOut(c.i(1), out); c.store(a, c.i(0));']],
};
async function runs() {
  const GOAL = "atom_concat(calls_, v2, N), G =.. [N, app, cache], catch(( call(G), Before = known ), error(Before, _), true), assertz(G), findall(S, call(N, app, S), After)";
  for (const [name, changes] of Object.entries(RUN)) {
    const load = version('prolog', changes), { engines, optimize, prolog, writeq } = await load('index.ts');
    title(`One compiled question that runs three times, ${name}`);
    const c = prolog.open(FACTS, { compile: small }).compile(GOAL); optimize(c);
    const e = engines.wasm(c.program, c.at.end), word = a => e.memory().getInt32(a, true);
    if (name === 'finished') console.log(`?- ${GOAL}.`);
    for (let i = 1; i <= 3; i++) {
      const rows = (word(c.at.nextRow) - c.at.symbols) / 16;
      let r; try { r = e.start(); } catch (x) { r = x.message; }
      const m = e.memory(), v = q => writeq(c.symbols.read(m, c.at.heap + 4 * c.query.findIndex(x => x.name === q)));
      console.log(`run ${i}: ${rows} -> ${(word(c.at.nextRow) - c.at.symbols) / 16} rows of names; ${r === 1 ? `Before = ${v('Before')}, After = ${v('After')}` : r === 0 ? 'no answer' : r}`);
    }
  }
}

// ------------------------------------------------------------------------------------------------------------ a limit that counts nothing
async function cycles() {
  title('Terms that contain themselves, with 5 seconds for each goal');
  for (const goal of ['X = f(X, a), Y = f(Y, a), X = Y', 'X = f(X), Y = f(Y), X = Y']) {
    const start = performance.now(), p = spawnSync(process.execPath, ['--conditions=ctk-source', '--stack-size=4000', fileURLToPath(import.meta.url), dir, 'goal ' + goal], { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL', env: { ...process.env, TMPDIR: folder } });
    console.log(`?- ${goal}.\n   ${p.signal ? 'stopped after 5 s' : p.stdout.trim()}`);
  }
}
if (only?.startsWith('goal ')) {
  const { prolog } = await version('prolog')('index.ts');
  try { console.log(prolog.open('').query(only.slice(5)).all(1).length ? 'yes' : 'no'); } catch (x) { console.log(x.message); }
} else for (const [name, f] of Object.entries({ datalogs, prologs, links, runs, cycles })) if (!only || only === name) await f();
