// A quoted name that the reader changes, in the app and in its reference, the textbook's system.
//   node --conditions=ctk-source --stack-size=4000 ctk-logic-002-phase-1-reader.mjs DIR > ctk-logic-002-phase-1-reader.txt
const [root] = process.argv.slice(2), { readGoal, writeq } = await import(`file://${root}/apps/prolog/src/index.ts`), { con } = await import(`file://${root}/apps/prolog/src/cells.ts`);
const { Prolog } = await import(`file://${root}/apps/prolog/test/reference.ts`), name = con('a""b');
console.log('the name has', name.value.length, 'characters; writeq gives', writeq(name));
console.log('the app reads that text as', writeq(readGoal(writeq(name))), 'with', readGoal(writeq(name)).value.length, 'characters');
console.log('the textbook answers', Prolog.runner()('', `X = ${writeq(name)}`));
