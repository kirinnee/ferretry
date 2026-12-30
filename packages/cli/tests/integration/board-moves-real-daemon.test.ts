import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/** THE BOARD MOVES NOTHING BY ITSELF, through the real `fy` on a real daemon: it tells a task's lead, and the lead moves the task. */
setDefaultTimeout(120_000);

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon(
    [
      { id: 'reed', mode: 'auto' },
      { id: 'wren', mode: 'auto', parent: 'reed' },
      // One the owner chats with, as they do with most leads.
      { id: 'sage', mode: 'interactive' },
    ],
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
const shown = async (id: string) => ((await ran('owner', 'task', 'show', id, '--json')).json as Shown).task;
/** The owner's own ask in the hands of `ferret`. */
const asked = async (ferret: string, title: string): Promise<string> => {
  const flags = ['--kind', 'chore', '--ask', `${title}.`, '--ask-source', 'the owner', '--assignee', ferret, '--json'];
  return ((await ran('owner', 'task', 'new', title, ...flags)).json as Shown).task.id;
};
const tiny = async (who: string, id: string) =>
  await ran(who, 'task', 'triage', id, '--kind', 'act', '--size', 'tiny', '--risk', 'low');

describe('the Board moves nothing by itself', () => {
  it('what another ferret holds stays where it is and with that ferret, also when it has ended: its lead moves it', async () => {
    const above = await asked('reed', 'Plan the feast');
    const part = ['--kind', 'chore', '--ask', 'Count the chairs.', '--ask-source', 'the owner', '--parent', above];
    const flags = [...part, '--assignee', 'wren', '--json'];
    const piece = ((await ran('reed', 'task', 'new', 'Count the chairs', ...flags)).json as Shown).task.id;
    const before = (await shown(piece)).work.stage;

    await ran('reed', 'task', 'triage', above, '--kind', 'act', '--size', 'small', '--risk', 'low');
    await Bun.sleep(3_000);

    expect((await shown(piece)).work.stage).toBe(before);
    await ran('reed', 'task', 'stage', piece, 'work', '--reason', 'wren counts them now');
    expect(await shown(piece)).toMatchObject({ assignee: 'wren', work: { stage: 'work' } });

    // A task of its own, not a part: the owner sorts it, for a helper may not.
    const alone = await asked('wren', 'Sweep the hall');
    await tiny('owner', alone);
    expect(await shown(alone)).toMatchObject({ assignee: 'wren', work: { stage: 'work' } });
    expect((await daemon.call('POST', '/v1/ferrets/wren/stop', {})).status).toBe(200);
    await Bun.write(join(daemon.home, '..', 'ahead'), '4');
    await Bun.sleep(5_000);

    for (const id of [piece, alone])
      expect(await shown(id)).toMatchObject({ assignee: 'wren', work: { stage: 'work' } });
  });

  it('the lead of a task that waited hears once that it can go ahead, also one the owner chats with, and moves it itself', async () => {
    const waiting = await asked('sage', 'Put the bench out');
    const first = await asked('sage', 'Dry the paint');
    for (const id of [waiting, first]) await tiny('sage', id);
    await ran('sage', 'task', 'depend', waiting, first);
    const { stage } = (await shown(waiting)).work;
    // The board looks every second here: it has seen the task wait.
    await Bun.sleep(3_000);
    // What was sent to it, as the daemon records every send: one line for each step of a send, so a send counts by its id.
    const record = join(daemon.home, 'state/conversation/sage/sends.jsonl');
    const heard = async (): Promise<number> => {
      const file = Bun.file(record);
      const lines = (await file.exists()) ? (await file.text()).trim().split('\n') : [];
      const sent = lines.filter(line => line.includes(`&${waiting} can go ahead: &${first} `));
      return new Set(sent.map(line => (JSON.parse(line) as { sendId: string }).sendId)).size;
    };
    expect(await heard()).toBe(0);

    await ran('sage', 'task', 'stage', first, 'done', '--reason', 'it is dry');

    for (const end = Date.now() + 40_000; Date.now() < end && (await heard()) === 0; ) await Bun.sleep(500);
    await Bun.sleep(3_000);
    expect(await heard(), await daemon.warnings()).toBe(1);
    expect((await shown(waiting)).work.stage).toBe(stage);
  });
});

describe('a lead is told when its task can go on', () => {
  it('at the time it was snoozed until, once, and the task stays where it is', async () => {
    const task = await asked('reed', 'Open the shutters');
    await tiny('reed', task);
    const { stage } = (await shown(task)).work;
    // The daemon's clock stands hours ahead by now: the time is told by that clock.
    await Bun.write(join(daemon.home, '..', 'ahead'), '4');
    const at = new Date(Date.now() + 4.5 * 3_600_000).toISOString();

    await ran('reed', 'task', 'snooze', task, 'the shop opens', '--until', at);

    // What the board remembers of what it has said, as it writes it after every look.
    const said = async (): Promise<boolean> =>
      (await Bun.file(join(daemon.home, 'state/board/sweep.json')).text()).includes(`${task}:due:snoozed:${at}`);
    await Bun.sleep(1_500);
    expect(await said()).toBe(false);
    await Bun.write(join(daemon.home, '..', 'ahead'), '5');
    for (const end = Date.now() + 40_000; Date.now() < end && !(await said()); ) await Bun.sleep(500);
    expect(await said(), await daemon.warnings()).toBe(true);
    expect((await shown(task)).work.stage).toBe(stage);
    const waiting = await daemon.call('GET', '/v1/agenda/asks?in=me');
    expect([waiting.status, waiting.text.includes('Open the shutters')]).toEqual([200, false]);
    await ran('reed', 'task', 'unblock', task, '--kind', 'snoozed');
  });
});
