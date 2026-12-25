import { expect, test } from 'bun:test';
import { HEAD_A, HEAD_B } from '../support/rounds-facts.ts';
import { NEED, type Rig, review, rig, toReviewing } from '../support/rounds-rig.ts';

const NOTE = { ...NEED, lens: 'words', severity: 'low', text: 'a word could be shorter', evidence: [] };
const dump = (r: Rig) => {
  const names = r.w.db.rows<{ name: string }>("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
  return Object.fromEntries(names.map(({ name }) => [name, r.w.db.rows(`SELECT * FROM "${name}"`)] as const).filter(([name, rows]) => rows.length > 0 && name !== 'loops'));
};
const say = (what: string, r: Rig) => {
  for (const [table, rows] of Object.entries(dump(r))) for (const row of rows) console.log(`OLDROW ${what} ${table} ${JSON.stringify(row)}`);
};

test('a finished old loop', async () => {
  const r = await rig();
  const first = await toReviewing(r, HEAD_A);
  await review(r, first, 1, HEAD_A, 'blocked', [NEED, NOTE]);
  r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] };
  await r.ticks(2);
  r.fakes.end(r.fakes.ferretOf(1, 'quick-fix'));
  await r.ticks(4);
  r.fakes.end(r.fakes.ferretOf(2, 'fixer'));
  r.fakes.head = { ok: true, value: HEAD_B };
  r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_B, status: 'pass' }] };
  await r.ticks(2);
  await review(r, r.fakes.ferretOf(2, 'reviewer-0'), 2, HEAD_B, 'ready', [], [{ finding: 'fnd-1', outcome: 'resolved' }]);
  await r.ticks(3);
  say('finished', r);
  expect((await r.run())?.state).toBe('passed');
});

test('a running old loop', async () => {
  const r = await rig();
  const reviewer = await toReviewing(r, HEAD_A);
  const written = await r.rounds.submitFindings({ caller: reviewer, requestId: 'f-1' }, { task: 'F12', round: 1, sha: HEAD_A, findings: [NEED] as never });
  expect(written.ok).toBe(true);
  expect((await r.run())?.state).toBe('active');
  say('running', r);
});
