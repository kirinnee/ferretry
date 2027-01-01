import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/** A TASK PUT ASIDE UNTIL A TIME, through the real `fy` on a real daemon whose clock is set ahead: the time is said once, and the task stays where it is. */
setDefaultTimeout(120_000);

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon(
    [{ id: 'reed', mode: 'auto' }],
    {},
    { workOn: true, background: true, preload: join(import.meta.dir, 'support/quick-sweep-preload.ts') },
  );
});
afterAll(async () => await daemon?.dispose());

interface Shown {
  readonly task: { readonly id: string; readonly work: { readonly stage: string } };
}
const ran = async (who: string, ...args: string[]) => {
  const done = await daemon.fy(who, args);
  expect([args.join(' '), done.code, done.code === 0 ? '' : done.err]).toEqual([args.join(' '), 0, '']);
  return done;
};
const stage = async (id: string): Promise<string> =>
  ((await ran('owner', 'task', 'show', id, '--json')).json as Shown).task.work.stage;
/** What the board remembers of what it has seen and said, as it writes it after every look. */
const memory = async (): Promise<{ readonly sweptAt: string | null; readonly nudged: Record<string, string> }> =>
  await Bun.file(join(daemon.home, 'state/board/sweep.json')).json();
const until = async (holds: () => Promise<boolean>): Promise<void> => {
  for (const end = Date.now() + 40_000; !(await holds()); await Bun.sleep(100))
    if (Date.now() > end) throw new Error(`not in 40 s: ${await daemon.warnings()}`);
};

it('the lead hears once that the time has come, not before it, and the task stays where it is', async () => {
  const flags = ['--kind', 'chore', '--ask', 'Open the shutters.', '--ask-source', 'the owner', '--assignee', 'reed'];
  const { id } = ((await ran('owner', 'task', 'new', 'Open the shutters', ...flags, '--json')).json as Shown).task;
  await ran('reed', 'task', 'triage', id, '--kind', 'act', '--size', 'tiny', '--risk', 'low');
  const stands = await stage(id);
  const at = new Date(Date.now() + 30 * 60_000).toISOString();

  await ran('reed', 'task', 'snooze', id, 'the shop opens', '--until', at);

  const mark = `${id}:due:snoozed:${at}`;
  const put = new Date().toISOString();
  await until(async () => ((await memory()).sweptAt ?? '') > put);
  expect((await memory()).nudged[mark]).toBeUndefined();

  await Bun.write(join(daemon.home, '..', 'ahead'), '1');
  await until(async () => (await memory()).nudged[mark] !== undefined);
  const said = (await memory()).nudged[mark];
  const seen = (await memory()).sweptAt ?? '';
  await until(async () => ((await memory()).sweptAt ?? '') > seen);
  expect((await memory()).nudged[mark]).toBe(said as string);
  expect(await stage(id)).toBe(stands);
  const waits = await daemon.call('GET', '/v1/agenda/asks?in=me');
  expect([waits.status, waits.text.includes('Open the shutters')]).toEqual([200, false]);
});
