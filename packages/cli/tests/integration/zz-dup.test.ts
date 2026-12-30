import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootShop, steps } from './support/ddd-steps.ts';
import type { RealDaemon } from './support/real-daemon.ts';
setDefaultTimeout(120_000);
let daemon: RealDaemon;
beforeAll(async () => { daemon = await bootShop(''); });
afterAll(async () => await daemon?.dispose());
const item = async (title: string, more: string) => {
  const file = join(mkdtempSync(join(tmpdir(), 'zz-')), 'i.yaml');
  writeFileSync(file, more.replaceAll('TITLE', title));
  const r = await daemon.fy('f1', ['agenda', 'add', '--file', file]);
  console.log(`DUP   fy agenda add rc=${r.code} ${(r.out + r.err).trim().split('\n').slice(0, 3).join(' / ').slice(0, 330)}`);
  return r;
};
const got = (id: string, words = 'You asked for this last week, because your guests asked about it. I looked at how it works today, and I wrote down what I will change.') => `type: got-it\nnewTopic: "TITLE topic"\ntitle: "TITLE"\noverview: [{label: "Context", text: "Your shop."}]\nnow: "${words}"\ntabs: not-needed\nafter: "I build it after your yes."\n${id === '' ? '' : `links: {tasks: [${id}]}\n`}`;
const choice = (id: string) => `type: choice\nnewTopic: "TITLE topic"\ntitle: "TITLE"\noverview: [{label: "Context", text: "Your shop."}]\nnow: "Your fence is grey now. You wrote that it should be blue before the summer party, so I looked at the wood and chose a paint that lasts.\\n\\nSay whether I build it."\ntabs: not-needed\nafter: "I build it."\noptions: [{label: "Build it", detail: "I start."}, {label: "No", detail: "Nothing changes."}]\nrecommended: "Build it"\nwhy: "It is what you asked for."\nlinks: {tasks: [${id}]}\n`;
const tab = (id: string) => got(id).replace('tabs: not-needed', `tabs: [{id: plan, from-work: spec, task: ${id}}]`);
const seen = new Set<string>();
const waiting = async (id: string) => {
  const all = JSON.parse((await daemon.call('GET', '/v1/agenda/asks?in=me')).text) as { rows: { id: string; title: string; state: string; raisedBy?: string }[] };
  const open = all.rows.filter(x => x.state === 'open' && !seen.has(x.id));
  console.log(`DUP   open for ${id}: ${open.length}: ${open.map(x => `${x.id} by ${x.raisedBy} "${x.title}"`).join(' | ')}`);
  for (const x of open) seen.add(x.id);
  return open.length;
};
const WISH = ['Delivery day on orders', 'Paint the garden fence', 'Louder doorbell chime', 'Bread recipe scaling', 'Quiet night lamp'];
const rows: [string, (id: string, s: ReturnType<typeof steps>) => Promise<void>][] = [
  ['1 item with the task first (Got it), plan after', async (id, s) => { await item('Delivery day on orders', got(id)); await s.triage(id); await s.plan(id); }],
  ['2 item that asks "Build it?" first, plan after', async (id, s) => { await item('Paint the fence?', choice(id)); await s.triage(id); await s.plan(id); }],
  ['3 plan first, item with the task after', async (id, s) => { await s.triage(id); await s.plan(id); await item('Doorbell chime, louder', got(id)); }],
  ['4 plan first, item that names the task in words only', async (id, s) => { await s.triage(id); await s.plan(id); await item('Bread for more people', got('', `The plan of &${id} is ready. You asked for this because more people come on Sunday, and I wrote down what I will change.`)); }],
  ['5 item with a spec tab of the task, plan after', async (id, s) => { await item('A lamp for the night', tab(id)); await s.triage(id); await s.plan(id); }],
];
for (const [name, go] of rows) it(name, async () => {
  const s = steps(daemon); const w = WISH.shift() as string; const id = ((await s.ran('owner', 'task', 'new', w, '--kind', 'feature', '--ask', `Please do this: ${w}.`, '--ask-source', 'the owner', '--assignee', 'f1', '--json')).json as { task: { id: string } }).task.id; console.log(`DUP ${name}`); await go(id, s);
  expect(await waiting(id)).toBe(1);
});
