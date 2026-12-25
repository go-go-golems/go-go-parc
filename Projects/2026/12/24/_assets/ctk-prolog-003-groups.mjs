// bagof/3 before and after 7bd9e46, for Section 9.5 of the report on the built-in predicates.
// DIR is a checkout of compiler-toolkit that has the commit, with node_modules. Nothing is written there.
//   node --conditions=ctk-source --stack-size=4000 ctk-prolog-003-groups.mjs DIR
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';

const [dir] = process.argv.slice(2), folder = mkdtempSync(tmpdir() + '/ctk-groups-');
process.on('exit', () => rmSync(folder, { recursive: true, force: true }));
for (const [name, commit] of [['before', '7bd9e46~1'], ['after', '7bd9e46']]) {
  const root = `${folder}/${name}`;
  mkdirSync(`${root}/node_modules`, { recursive: true });
  execFileSync('bash', ['-c', 'git -C "$1" archive "$2" package.json packages apps/prolog apps/datalog apps/wasm apps/c logic/textbook | tar -x -C "$3"', 'bash', dir, commit, root]);
  for (const x of readdirSync(`${dir}/node_modules`)) if (x !== '@go-go-golems' && !x.startsWith('.')) symlinkSync(`${dir}/node_modules/${x}`, `${root}/node_modules/${x}`);
  cpSync(`${dir}/node_modules/@go-go-golems`, `${root}/node_modules/@go-go-golems`, { recursive: true, verbatimSymlinks: true });
  const { prolog } = await import(`${root}/apps/prolog/src/index.ts`);
  for (const mark of ["'$v'(0)", 'v(0)']) {
    const text = `key(1, f(_, ${mark})).\nkey(2, f(A, A)).\n`;
    console.log(`${name}, key(1, f(_, ${mark})), key(2, f(A, A)):   ${[...prolog.open(text, { engine: 'wasm' }).query('bagof(X, key(X, K), L)')].map(String).join(' ; ')}`);
  }
}
