import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';
setDefaultTimeout(120_000);
let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon([{ id: 'f1', mode: 'auto' }], {}, { workOn: 'work: on\nplugins:\n  loops: on\n' });
});
afterAll(async () => await daemon?.dispose());
const say = (k: string, v: unknown) => console.log(`SAW ${k}: ${typeof v === 'string' ? v.replaceAll('\n', ' ') : JSON.stringify(v)}`);
const fy = async (who: string, label: string, ...args: string[]) => {
  const d = await daemon.fy(who, args);
  say(`${label} rc ${d.code}`, (d.err + ' ' + d.out).slice(0, 420));
  return d;
};
const SAID: Readonly<Record<string, string>> = {
  '## Done when': '- G1: the corners are round',
  '## Built check': '- run: bun test (proves G1)',
  '## Fits with the open work': 'nothing fits: a look of its own',
};
it('an old review does not carry new work', async () => {
  const flags = ['--kind', 'feature', '--ask', 'Make the map corners round.', '--ask-source', 'the owner', '--assignee', 'f1', '--json'];
  const id = ((await daemon.fy('owner', ['task', 'new', 'Round map corners', ...flags])).json as { task: { id: string } }).task.id;
  await fy('f1', 'triage', 'task', 'triage', id, '--kind', 'make', '--size', 'small', '--risk', 'low', '--loop', 'yes', '--loop-why', 'a second look');
  await fy('f1', 'spec', 'task', 'stage', id, 'spec', '--reason', 'triaged');
  const template = await daemon.fy('f1', ['task', 'spec', '--template', 'make']);
  const file = join(mkdtempSync(join(tmpdir(), 'fy-plan-')), 'plan.md');
  writeFileSync(file, template.out.split('\n').flatMap(l => (l.startsWith('## ') ? [l, SAID[l] ?? 'said', ''] : [l])).join('\n'));
  await fy('f1', 'plan', 'task', 'spec', id, '--file', file);
  await fy('owner', 'yes', 'task', 'approve', id);
  const stage = async (label: string, to: string, why: string) => await fy('f1', `${label} -> ${to}`, 'task', 'stage', id, to, '--reason', why);
  const marks = join(daemon.home, 'state', 'board', 'reviews.json');
  say('marks before', existsSync(marks) ? readFileSync(marks, 'utf8') : 'none');
  const pass = (sha: string) => writeFileSync(marks, JSON.stringify({ format: 1, tasks: { [id]: { specVersion: 1, sha: sha.repeat(40), at: new Date().toISOString() } } }));
  const a = await stage('a nobody looked', 'built', 'it is built');
  pass('a');
  const b = await stage('b a review passed', 'built', 'a review passed');
  const c = await stage('c back', 'work', 'the wrong folder');
  const d = await stage('d on the OLD pass', 'built', 'it is built');
  const e = await stage('e done on the OLD pass', 'done', 'it is finished');
  pass('b');
  const f = await stage('f after a NEW pass', 'built', 'a review passed the new work');
  const t = (await daemon.fy('owner', ['task', 'show', id, '--json'])).json as { task: { work: { stage: string }; history: { type: string; from: string; to: string; reason: string }[] } };
  say('then', [t.task.work.stage, ...t.task.history.filter(h => h.type === 'staged').map(h => `${h.from}>${h.to}: ${h.reason}`)]);
  expect([a.code !== 0, b.code, c.code, d.code !== 0, e.code !== 0, f.code]).toEqual([true, 0, 0, true, true, 0]);
});
