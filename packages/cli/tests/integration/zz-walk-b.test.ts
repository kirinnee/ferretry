import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';
// Throwaway: the program before, the new one, the one before, the new one, on one home.
setDefaultTimeout(400_000);
const NEW = join(import.meta.dir, '../../../..');
const OLD = process.env.OLD_TREE as string;
let daemon: RealDaemon;
const wrapper = (): string => join(daemon.home, '..', 'fyd-wrapper.sh');
const runs = async (tree: string): Promise<void> => {
  const now = await Bun.file(wrapper()).text();
  const fyd = 'packages/core/kernel/host/fyd.ts';
  await Bun.write(wrapper(), now.replace(/'[^']*packages\/core\/kernel\/host\/fyd\.ts'/u, `'${join(tree, fyd)}'`));
  const done = await daemon.fy('owner', ['daemon', 'restart']);
  expect([done.code, done.code === 0 ? '' : done.err]).toEqual([0, '']);
  await Bun.sleep(4_000);
  const pid = (JSON.parse(await Bun.file(join(daemon.home, 'run/daemon.json')).text()) as { pid: number }).pid;
  const cmd = (await Bun.file(`/proc/${String(pid)}/cmdline`).text()).replaceAll('\0', ' ');
  expect(cmd).toContain(join(tree, fyd));
  console.log('RUNS', tree === OLD ? 'old' : 'new');
};
const ran = async (who: string, ...args: string[]) => {
  const done = await daemon.fy(who, args);
  expect([args.join(' '), done.code, done.code === 0 ? '' : done.err]).toEqual([args.join(' '), 0, '']);
  return done;
};
const shown = async (id: string) => ((await ran('owner', 'task', 'show', id, '--json')).json as { task: any }).task;
const look = async (label: string, id: string): Promise<any> => {
  const task = await shown(id);
  console.log(label, id, JSON.stringify({ lane: task.lane, badges: task.badges, blocks: (task.worldBlocks ?? []).map((b: any) => b.kind), toRead: task.history.filter((h: any) => h.text?.startsWith('To read: ')).map((h: any) => h.text) }));
  return task;
};
const agenda = async () => (await daemon.call('GET', '/v1/agenda/asks?in=me')).text;
const until = async (holds: () => Promise<boolean>): Promise<boolean> => {
  for (const end = Date.now() + 40_000; Date.now() < end; await Bun.sleep(500)) if (await holds()) return true;
  return false;
};
const finished = async (ferret: string, title: string, words: string): Promise<string> => {
  const flags = ['--kind', 'chore', '--ask', `${title}.`, '--ask-source', 'the owner', '--assignee', ferret, '--json'];
  const { id } = ((await ran('owner', 'task', 'new', title, ...flags)).json as { task: any }).task;
  await ran(ferret, 'task', 'triage', id, '--kind', 'act', '--size', 'tiny', '--risk', 'low');
  await ran(ferret, 'task', 'stage', id, 'done', '--reason', words);
  expect((await daemon.call('POST', `/v1/ferrets/${ferret}/stop`, {})).status).toBe(200);
  return id;
};
beforeAll(async () => {
  daemon = await bootRealDaemon(['sol', 'mote', 'ivy'].map(id => ({ id, mode: 'auto' as const })), {}, {
    workOn: true, background: true, restartable: true, preload: join(import.meta.dir, 'support/quick-sweep-preload.ts'),
  });
});
afterAll(async () => await daemon?.dispose());

import { requiredSections, triageDepth } from '../../../plugins/board/contract/index.ts';
const planned = async (ferret: string, title: string): Promise<string> => {
  const flags = ['--kind', 'feature', '--ask', `${title}.`, '--ask-source', 'the owner', '--assignee', ferret, '--json'];
  const { id } = ((await ran('owner', 'task', 'new', title, ...flags)).json as { task: any }).task;
  await ran(ferret, 'task', 'triage', id, '--kind', 'make', '--size', 'small', '--risk', 'low');
  const task = await shown(id);
  const record = task.work.triage;
  const said: Record<string, string> = { Decisions: '- as it was [rule]', 'Done when': '- G1: it stands', 'Built check': '- run: bun test (proves G1)' };
  const text = ['# Spec', ...requiredSections(record.kind, triageDepth(record)).flatMap((name: string) => [`## ${name}`, said[name] ?? 'said', '']), '## Fits with the open work', '- nothing fits: another thing', ''].join('\n');
  const file = join(daemon.home, '..', `plan-${id}.md`);
  await Bun.write(file, text);
  const done = await daemon.fy(ferret, ['task', 'spec', id, '--file', file]);
  console.log('PLAN', id, done.code, done.out.slice(0, 700), done.err.slice(0, 500));
  return id;
};
const open = async (): Promise<string[]> => [...new Set([...(await agenda()).matchAll(/"title":"([^"]*)"/gu)].map(m => m[1] as string))];
describe('the way there and back', () => {
  it('old, new, old, new on one home', async () => {
    await runs(OLD);
    const clock = await finished('sol', 'Wind the kitchen clock', 'the clock runs again');
    const shed = await planned('ivy', 'Paint the garden shed');
    expect((await daemon.call('POST', '/v1/ferrets/ivy/stop', {})).status).toBe(200);
    await Bun.sleep(4_000);
    await Bun.write(join(daemon.home, '..', 'ahead'), '0.6');
    expect(await until(async () => (await agenda()).includes('kitchen clock'))).toBe(true);
    await until(async () => (await agenda()).includes('garden shed'));
    console.log('OLD AGENDA', await open());
    const item = /"id":"(A\d+)"[^{}]*kitchen clock|kitchen clock[^{}]*"id":"(A\d+)"/u.exec(await agenda());
    const items = [...new Set([...(await agenda()).matchAll(/"(A\d+)"/gu)].map(m => m[1] as string))];
    const reads: { id: string; etag: string; title: string }[] = [];
    for (const id of items) {
      const read = JSON.parse((await daemon.call('GET', `/v1/agendas/${id}`)).text) as any;
      if (read.etag !== undefined) reads.push({ id, etag: read.etag, title: JSON.stringify(read).match(/"title":"([^"]*)"/u)?.[1] ?? '' });
    }
    console.log('ITEMS', JSON.stringify(reads), item === null ? 'no id beside the title' : '');
    await look('old', clock); await look('old', shed);
    await runs(NEW);
    console.log('GOES', await until(async () => !(await agenda()).includes('kitchen clock') && !(await agenda()).includes('garden shed')));
    console.log('NEW AGENDA', await open());
    expect(await agenda()).not.toContain('kitchen clock');
    expect((await look('new', clock)).badges).toContain('needs-you');
    await look('new', shed);
    const old = reads.find(each => each.title.includes('kitchen clock'));
    if (old !== undefined) {
      const answered = await daemon.call('POST', `/v1/agendas/${old.id}/answer`, { etag: old.etag, reply: { type: 'got-it', text: 'It is ten minutes slow.' } }, { 'x-fy-request-id': crypto.randomUUID() });
      console.log('AN OLD PAGE ANSWERS', old.id, answered.status, answered.text.slice(0, 400));
      const plain = await daemon.call('POST', `/v1/agendas/${old.id}/answer`, { etag: old.etag, reply: { type: 'got-it' } }, { 'x-fy-request-id': crypto.randomUUID() });
      console.log('AN OLD PAGE ANSWERS PLAIN', plain.status, plain.text.slice(0, 400));
    }
    const gate = await finished('mote', 'Oil the garden gate', 'the gate is quiet now');
    expect(await until(async () => (await shown(gate)).badges.includes('needs-you')), await daemon.warnings()).toBe(true);
    await look('new', gate);
    expect(await agenda()).not.toContain('garden gate');
    await runs(OLD);
    await look('old', clock); await look('old', gate); await look('old', shed);
    await ran('owner', 'task', 'note', gate, 'written on the old program');
    await Bun.sleep(4_000);
    console.log('OLD AGENDA', await open());
    await runs(NEW);
    await Bun.sleep(5_000);
    console.log('NEW AGENDA', await open());
    const last = await look('new', clock);
    expect(new Set(last.history.filter((h: any) => h.text?.startsWith('To read: ')).map((h: any) => h.text)).size).toBe(last.history.filter((h: any) => h.text?.startsWith('To read: ')).length);
    expect((await look('new', gate)).badges).toContain('needs-you');
    await ran('owner', 'task', 'approve', shed);
    console.log('SHED', JSON.stringify((await shown(shed)).work?.spec?.approved), (await shown(shed)).work?.stage);
    expect((await shown(shed)).work.spec.approved.via).toBe('owner');
    await ran('owner', 'task', 'unblock', gate, '--kind', 'unread-result');
    expect((await look('new', gate)).badges).not.toContain('needs-you');
    console.log((await daemon.warnings()).slice(-1500));
  });
});
