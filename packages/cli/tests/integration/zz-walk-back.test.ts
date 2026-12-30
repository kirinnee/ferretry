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
describe('the way there and back', () => {
  it('old, new, old, new on one home', async () => {
    await runs(OLD);
    const clock = await finished('sol', 'Wind the kitchen clock', 'the clock runs again');
    // The program before told the ferret first, and raised its item after ten minutes.
    await Bun.sleep(4_000);
    await Bun.write(join(daemon.home, '..', 'ahead'), '0.3');
    expect(await until(async () => (await agenda()).includes('kitchen clock')), `${(await agenda()).slice(0, 1500)} ${(await daemon.fy('owner', ['agenda', 'list'])).out.slice(0, 1500)} ${JSON.stringify((await shown(clock)).history).slice(-1500)}`).toBe(true);
    await look('old', clock);
    await runs(NEW);
    await Bun.sleep(4_000);
    // The item of before stands, and the task is not marked beside it.
    expect(await agenda()).toContain('kitchen clock');
    expect((await look('new', clock)).badges).not.toContain('needs-you');
    const item = /"(A\d+)"/u.exec(await agenda())?.[1] ?? '';
    const etag = (JSON.parse((await daemon.call('GET', `/v1/agendas/${item}`)).text) as { etag: string }).etag;
    const answered = await daemon.call('POST', `/v1/agendas/${item}/answer`, { etag, reply: { type: 'got-it', text: 'It is ten minutes slow.' } }, { 'x-fy-request-id': crypto.randomUUID() });
    console.log('ANSWER', item, answered.status, answered.text.slice(0, 300));
    console.log('WORDS ON THE TASK', await until(async () => (await shown(clock)).badges.includes('needs-you')));
    await look('new', clock);
    const gate = await finished('mote', 'Oil the garden gate', 'the gate is quiet now');
    expect(await until(async () => (await shown(gate)).badges.includes('needs-you')), await daemon.warnings()).toBe(true);
    await look('new', gate);
    expect(await agenda()).not.toContain('garden gate');
    await runs(OLD);
    await look('old', clock);
    await look('old', gate);
    await ran('owner', 'task', 'note', gate, 'written on the old program');
    console.log('OLD AGENDA HAS THE GATE', (await agenda()).includes('garden gate'));
    const pot = await finished('ivy', 'Paint the round pot', 'the pot is blue');
    await Bun.sleep(4_000);
    await Bun.write(join(daemon.home, '..', 'ahead'), '0.6');
    console.log('OLD RAISES', await until(async () => (await agenda()).includes('round pot')));
    await runs(NEW);
    await look('new', clock);
    expect((await look('new', gate)).badges).toContain('needs-you');
    await look('new', pot);
    await ran('owner', 'task', 'unblock', gate, '--kind', 'unread-result');
    expect((await look('new', gate)).badges).not.toContain('needs-you');
    console.log((await daemon.warnings()).slice(-1500));
  });
});
