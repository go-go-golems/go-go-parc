// The two examples of the report, and what they look like in memory: the rows, heirs and origins of a Datalog program,
// and the side area of a Prolog program. Each runs with the finished code and with the code before a repair.
// DIR is a checkout of compiler-toolkit at 8bd2c17 with node_modules. The older sources are written to DIR/apps/.before.
//   node --conditions=ctk-source --stack-size=4000 ctk-logic-002-phase-2-example.mjs DIR
import { execSync } from 'node:child_process';
const [root] = process.argv.slice(2), load = file => import(`file://${root}/${file}`);
const before = (commit, app) => {
  execSync(`mkdir -p apps/.before/${commit} && git archive ${commit} apps/${app}/src | tar -x -C apps/.before/${commit}`, { cwd: root });
  return `apps/.before/${commit}/apps/${app}/src`;
};
const { instantiate } = await load('packages/run/src/runtime.ts');

const FACTS = `service(app). service(web). service(log). service(http). service(old).
calls(app, web, 1). calls(app, log, 3). calls(web, http, 9). calls(log, http, 2).
start(app, 0).`;
const RULES = `time(X, min(T))     :- start(X, T).
time(Y, min(T + D)) :- time(X, T), calls(X, Y, D).
used(X)             :- time(X, T).
unused(X)           :- service(X), not used(X).`;

async function rows(title, src, batches) {
  const { datalog } = await load(src + '/index.ts'), { withMid } = await load(src + '/mid.ts'), { Constants } = await load(src + '/constants.ts');
  const lowered = withMid(datalog.compiler(FACTS + '\n' + RULES), { rows: 16 }).get('mid');
  const vm = instantiate(lowered.program), names = lowered.program.ir.meta.fnNames, constants = new Constants(lowered.constants), memory = vm.mem0().dv;
  const word = at => memory.getInt32(at, true), area = name => lowered.relations.find(r => r.name === name);
  const own = name => vm.invoke(name, [])[0], from = at => at ? `row ${(at - area('time').rows) / 8}` : '-';
  console.log(`\n=== ${title}`);
  const call = vm.call.bind(vm);
  vm.call = (f, args) => {                                       // show every row that a rule proposes for time
    const out = call(f, args);
    if (names[f] === 'insert time') console.log(`  proposed: time(${constants.value(args[0])}, ${constants.value(args[1])}) from ${from(args[2])}`);
    return out;
  };
  batches.forEach((batch, version) => {
    console.log(version ? `version ${version}: ${batch.map(([name, ...row]) => `${name}(${row.join(', ')})`).join(', ')}` : 'version 0: the facts of the program');
    vm.invoke('begin', [version ? 0 : 1]);
    for (const [name, ...row] of batch) vm.invoke('insert ' + name, row.map(v => constants.word(v)));
    vm.invoke('update', [64]);
    for (const name of ['time', 'unused']) {
      const t = area(name);
      console.log(`  ${name}: base ${own('base of ' + name)}, end ${own('size of ' + name)}, valid ${own('valid of ' + name)}`);
      for (let r = 0; r < own('size of ' + name); r++) {
        const values = Array.from({ length: t.arity }, (_, k) => constants.value(word(t.rows + 4 * (r * t.arity + k)))), heir = word(t.heirs + 4 * r);
        console.log(`    row ${r}: ${values.join(' ').padEnd(8)}${t.origins ? ' made from ' + from(word(t.origins + 4 * r)).padEnd(6) : ''}${heir ? ` replaced by row ${heir - 1}` : ''}`);
      }
    }
  });
}
const facts = (await load('apps/datalog/src/index.ts')).datalog.compiler(FACTS + '\n' + RULES).get('program').bound.facts.map(f => [f.predicate.name, ...f.row]);
console.log(FACTS + '\n' + RULES);
await rows('Datalog, finished', 'apps/datalog/src', [facts, [['calls', 'app', 'http', 4n]], [['calls', 'http', 'old', 1n]]]);
// The open database around the same module: three snapshots, one of each version, that are read after the last batch.
{
  const { datalog } = await load('apps/datalog/src/index.ts'), { open, withMid } = await load('apps/datalog/src/mid.ts');
  const db = open(withMid(datalog.compiler(FACTS + '\n' + RULES)).get('mid')), kept = [], keep = () => kept.push(['time', 'unused'].map(name => db.relation(name)));
  keep();
  for (const row of [['app', 'http', 4n], ['http', 'old', 1n]]) { db.apply(b => b.insert('calls', ...row)); keep(); }
  console.log('\n=== Datalog, finished: snapshots of the three versions, read after the last batch');
  kept.forEach((all, version) => console.log(`  version ${version}: ${all.map(s => `${s.name} ${s.rows().map(r => r.join(' ')).join(', ') || '-'}`).join(' | ')}`));
  console.log(`  last batch: ${['time', 'unused'].map(name => { const { added, removed } = db.changes(name); return `${name} +(${added.map(r => r.join(' '))}) -(${removed.map(r => r.join(' '))})`; }).join(', ')}`);
}
await rows('Datalog, before 9279e87', before('313a3b7', 'datalog'), [facts]);

const PROLOG = `calls(app, web).  calls(app, log).  calls(web, http).  calls(log, http).
calls(http, _) :- throw(unknown(http)).
uses(X, Y) :- calls(X, Y).
uses(X, Z) :- calls(X, Y), uses(Y, Z).`;
const GOAL = 'findall(S, catch(uses(app, S), unknown(P), S = failed(P)), L)', EACH = 'catch(findall(S, uses(app, S), L), unknown(P), L = failed(P))';
async function side(title, src) {
  const { prolog, trace } = await load(src + '/index.ts'), program = prolog.open(PROLOG);
  console.log(`\n=== ${title}`);
  for (const goal of [GOAL, EACH]) console.log(`?- ${goal}.\n   ${program.query(goal).all().join('\n   ')}`);
  const sizes = { heapBytes: 1 << 20, envBytes: 1 << 16, choiceBytes: 1 << 16, sideBytes: 1 << 16, trace: 200 };
  const c = prolog.open(PROLOG, { compile: sizes }).compile(GOAL), vm = instantiate(c.program), names = c.program.ir.meta.fnNames, at = c.at, m = vm.mem0().dv;
  const end = () => (m.getInt32(at.side, true) - at.sides) / 4, call = vm.call.bind(vm);
  vm.call = (f, args) => {
    const was = end(), out = call(f, args);
    if (/^\$(push|throw|fetch)$/.test(names[f])) console.log(`  ${names[f].padEnd(6)} end of the side area ${String(was).padStart(2)} -> ${end()}`);
    return out;
  };
  vm.invoke('start', []);
  for (const t of trace(c, { memory: () => m })) if (/^(catch\/3|throw\/1|\$catch\/4 or .*)$/.test(t.name)) console.log(`  heap in use at the entry of ${t.name}: ${t.h} cells`);
}
console.log('\n' + PROLOG);
await side('Prolog, finished', 'apps/prolog/src');
await side('Prolog, before 8e57483', before('4609b34', 'prolog'));
