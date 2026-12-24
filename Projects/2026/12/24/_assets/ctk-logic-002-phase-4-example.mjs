// The examples of the report. The two halves of phase 4 were right alone. Their merge (17fc56c) and the finished combination (7784ac9)
// get the same programs. Then one line of the finished compiler is changed at a time.
// DIR is a checkout of compiler-toolkit that has both commits, with node_modules. Nothing is written there: the versions are made in a temporary folder.
//   node --conditions=ctk-source --stack-size=4000 ctk-logic-002-phase-4-example.mjs DIR
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

const MERGED = '17fc56c', FINISHED = '7784ac9', [dir] = process.argv.slice(2), folder = mkdtempSync(tmpdir() + '/ctk-phase-4-');
process.on('exit', () => rmSync(folder, { recursive: true, force: true }));
/** the packages and the four apps at a commit. The links of the workspace are copied, so that they lead into the copy */
function tree(commit) {
  const root = `${folder}/${commit}`;
  mkdirSync(`${root}/node_modules`, { recursive: true });
  execFileSync('bash', ['-c', 'git -C "$1" archive "$2" package.json packages apps/prolog apps/datalog apps/sqlite apps/wasm apps/c logic/textbook | tar -x -C "$3"', 'bash', dir, commit, root]);
  for (const x of readdirSync(`${dir}/node_modules`)) if (x !== '@go-go-golems' && !x.startsWith('.')) symlinkSync(`${dir}/node_modules/${x}`, `${root}/node_modules/${x}`);
  cpSync(`${dir}/node_modules/@go-go-golems`, `${root}/node_modules/@go-go-golems`, { recursive: true, verbatimSymlinks: true });
  return root;
}
let made = 0;
/** the finished app with changes to its source. Each text has to be there exactly once */
function changed(root, changes) {
  const src = `${root}/apps/prolog/changed-${++made}`;
  cpSync(`${root}/apps/prolog/src`, src, { recursive: true });
  for (const [file, from, to] of changes) {
    const text = readFileSync(`${src}/${file}`, 'utf8');
    if (text.split(from).length !== 2) throw Error(`${text.split(from).length - 1} times in ${file}: ${from}`);
    writeFileSync(`${src}/${file}`, text.replace(from, () => to));
  }
  return src;
}
const title = s => console.log(`\n=== ${s}`), CALLS = 'calls(app, log).  calls(app, web).  calls(log, db).  calls(web, db).  calls(db, web).\n';
/** the answers on WebAssembly */
function ask({ prolog }, text, goal, compile = {}) {
  const out = [];
  try { for (const a of prolog.open(text, { engine: 'wasm', compile }).query(goal)) { out.push(String(a)); if (out.length === 9) { out.push('...'); break; } } } catch (e) { out.push('error: ' + e.message.replace(/\n\s*/g, ' | ')); }
  return out.join(' ; ') || 'no answer';
}
const roots = { 'the merge': tree(MERGED), 'finished': tree(FINISHED) }, apps = {};
for (const [name, root] of Object.entries(roots)) apps[name] = await import(`${root}/apps/prolog/src/index.ts`);
const REACH = `:- table reach/1.\n${CALLS}reach(app).\nreach(Y) :- dif(Y, db), reach(X), calls(X, Y).\n`, APART = ':- table apart/2.\napart(X, Y) :- dif(X, Y).\n';
const USES = `:- table uses/2.\n${CALLS}uses(X, Y) :- calls(X, Y).\nuses(X, Z) :- uses(X, Y), calls(Y, Z).\n`, WOKEN = `:- table uses/1.\n${CALLS}uses(app).\nuses(Y) :- freeze(X, uses(X)), uses(X), calls(X, Y).\n`;
/** step/3 is a predicate that the program changes, so its clauses are data in the store */
const STORED = `:- table uses/1.\n:- dynamic(step/3).\n${CALLS}uses(app).\nuses(Y) :- freeze(Z, uses(Z)), uses(X), step(X, Z, Y).\nstep(X, X, Y) :- calls(X, Y).\nadd :- assertz(step(db, db, cache)).\n`;

for (const [what, text, goal] of [
  ['1. a test behind the goals', REACH.replace('dif(Y, db), reach(X), calls(X, Y)', 'reach(X), calls(X, Y), Y \\== db'), 'reach(S)'],
  ['1. a condition in front of them', REACH, 'reach(S)'],
  ['2. a condition on the variable of the caller', USES, 'dif(S, db), uses(app, S)'],
  ['2. and the table that it leaves behind', USES, 'findall(S, ( dif(S, db), uses(app, S) ), L), findall(S, uses(app, S), M)'],
  ['3. an answer with a condition', APART, 'apart(X, Y)'], ['3. an answer with a condition, used', APART, 'apart(X, Y), X = Y'], ['3. a decided condition', APART, 'apart(log, db)'],
  ['4. the ball of shift/1 has a condition', 'ask(done) :- shift(which(log)).\nfirst(S) :- reset(ask(_), which(S), _), !.\nfirst(none).\n', 'dif(S, log), first(S)'],
  ['5. a table and a predicate on texts, no condition', ':- table t/1.\nt(X) :- atom_codes(abc, X).\n', 't(X)'],
]) { title(`${what}   ?- ${goal}`); for (const [name, app] of Object.entries(apps)) console.log(`${name.padEnd(10)} ${ask(app, text, goal)}`); }

title('6. what a goal that waits for a table has in the store: reach/1 of example 1, at the first call of look/0');
{
  const root = roots['finished'], { engines, prolog } = apps['finished'], { TABLES } = await import(`${root}/apps/prolog/src/machine.ts`), { TABLE, WAIT } = await import(`${root}/apps/prolog/src/tables.ts`), { REC } = await import(`${root}/apps/prolog/src/store.ts`);
  const c = prolog.open(REACH.replace('reach(X), calls', 'reach(X), look, calls') + 'look :- write(x).\n', { compile: { heapBytes: 1 << 20, storeBytes: 1 << 20 } }).compile('reach(S)'), e = engines.wasm(c.program, c.at.end);
  if (e.start() !== 3) throw Error('no pause');
  const m = e.memory(), word = a => m.getInt32(a, true) >>> 0, w = word(word(c.at.tables + TABLES.open) + TABLE.waiting), end = w + (word(w + REC.size) & ~1), at = w + WAIT.cells;
  const text = x => {
    const a = (x & ~3) - w, n = x >>> 4;
    if ((x & 3) !== 3) return `${['variable', 'structure', 'list'][x & 3]} at +${a}`;
    return { 3: () => `atom ${c.symbols.names[n].name}`, 7: () => `integer ${x >> 4}`, 11: () => `functor ${c.symbols.names[n >>> 8].name}/${n & 255}`, 15: () => n === 0 ? 'cut' : `own(+${(n << 2) - w})` }[x & 15]();
  };
  console.log(`block of ${end - w} bytes`);
  for (let a = at; a < end; a += 4) console.log(`+${String(a - w).padEnd(4)} ${word(a).toString(16).padStart(8, '0')}  ${text(word(a))}`);
}

title('7. one line of the finished compiler changed');
for (const [name, changes] of [
  ['finished', []],
  ['the goals of a variable stay behind', [['side.ts', 'copies(c, bytes, () => {}, rt.waits)', 'copies(c, bytes, () => {}, false)']]],
  ['values and frames in one clause', [['library.ts', "'$hand'(W, A, F, R, I) :- '$go_on'(W, A, F),", "'$hand'(W, A, F, R, I) :- '$give'(W, A), '$resume'(F),"]]],
  ['no frame behind woken goals', [['compile.ts', 'frame: captures ? frameOfRest(name, words, barrier, symbols) : undefined', 'frame: undefined']]],
  ['a plain frame for a stored clause', [['capture.ts', "'$run_clause/5 1.0@2': [KIND.goal, 'Body'], '$run_clause/5 2.0@2': [KIND.goal, 'Body'],", '']]],
  ['no question about conditions', [['link.ts', 'waits ? body : body.filter', 'false ? body : body.filter']]],
]) {
  const app = await import(`${changed(roots['finished'], changes)}/index.ts`);
  console.log(name);
  for (const [text, goal] of [[REACH, 'reach(S)'], [WOKEN, 'uses(S)'], [STORED, 'add, uses(S)'], [APART, 'apart(X, Y), X = Y']]) console.log(`   ?- ${goal.padEnd(18)} ${ask(app, text, goal, { heapBytes: 1 << 20, storeBytes: 1 << 20 }).slice(0, 110)}`);
}

title('8. rules with a sum and a minimum, given to apps/sqlite');
{
  const road = [['a', 'b', 5], ['a', 'c', 5], ['a', 'c', 7], ['b', 'c', 1]], access = (table, _, arity) => ({ table, order: Array.from({ length: arity }, (_, i) => i), sorted: true });
  execFileSync('bash', ['-c', 'git -C "$1" archive "$2" apps/sqlite | tar -x --transform "s,^apps/sqlite,apps/sqlite-before," -C "$3"', 'bash', dir, FINISHED + '^', roots['finished']]);
  const { datalog } = await import(`${roots['finished']}/apps/datalog/src/index.ts`);
  for (const rule of ['total(X, sum(W)) :- road(X, Y, W).', 'total(X, min(W)) :- road(X, Y, W).']) {
    console.log(rule);
    console.log(`   apps/datalog                      ${[...datalog.open(datalog.compiler(road.map(r => `road(${r}).`).join(' ') + '\n' + rule).get('program')).relation('total').rows()].map(r => `(${r})`).join(' ')}`);
    for (const [name, app] of [['before the correction', 'sqlite-before'], ['after it', 'sqlite']]) {
      const { rules, run } = await import(`${roots['finished']}/apps/${app}/src/index.ts`);
      let out; try { out = run(rules({ access }, rule).get('vdbe'), { road }).map(r => `(${r})`).join(' '); } catch (e) { out = 'error: ' + e.message; }
      console.log(`   apps/sqlite ${name.padEnd(21)} ${out}`);
    }
  }
}
