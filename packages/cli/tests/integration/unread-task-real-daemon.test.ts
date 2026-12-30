import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * A FINISHED TASK WHOSE FERRETS ARE ALL GONE (docs/board.md "The program raises nothing by itself"), through the real `fy` on a real daemon: the
 * result waits for the owner on the task, the agenda gets no item, a restart puts nothing there twice, and only the owner ends it.
 */
setDefaultTimeout(120_000);

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon(
    [
      { id: 'sol', mode: 'auto' },
      { id: 'mote', mode: 'auto' },
    ],
    {},
    {
      workOn: true,
      background: true,
      restartable: true,
      preload: join(import.meta.dir, 'support/quick-sweep-preload.ts'),
    },
  );
});
afterAll(async () => await daemon?.dispose());

interface Shown {
  readonly task: {
    readonly id: string;
    readonly badges: readonly string[];
    readonly worldBlocks?: readonly { readonly kind: string }[];
    readonly history: readonly { readonly type: string; readonly text?: string }[];
  };
}
const ran = async (who: string, ...args: string[]) => {
  const done = await daemon.fy(who, args);
  expect([args.join(' '), done.code, done.code === 0 ? '' : done.err]).toEqual([args.join(' '), 0, '']);
  return done;
};
const shown = async (id: string) => {
  const read = await daemon.call('GET', `/v1/board/tasks/${id}`);
  expect(read.status, read.text).toBe(200);
  return (JSON.parse(read.text) as Shown).task;
};
const waits = async (id: string) => (await shown(id)).badges.includes('needs-you');
const toRead = async (id: string) =>
  (await shown(id)).history.flatMap(({ text }) => (text?.startsWith('To read: ') === true ? [text] : []));
const ahead = async (hours: string) => void (await Bun.write(join(daemon.home, '..', 'ahead'), hours));
const agenda = async (): Promise<string> => {
  const read = await daemon.call('GET', '/v1/agenda/asks?in=me');
  expect(read.status, read.text).toBe(200);
  return read.text;
};
const until = async (holds: () => Promise<boolean>): Promise<boolean> => {
  for (const end = Date.now() + 40_000; Date.now() < end; await Bun.sleep(500)) if (await holds()) return true;
  return false;
};
/** The owner's own tiny ask, done by this ferret with these words, and the ferret then stopped by the owner. */
const finished = async (ferret: string, title: string, words: string): Promise<string> => {
  const flags = ['--kind', 'chore', '--ask', `${title}.`, '--ask-source', 'the owner', '--assignee', ferret, '--json'];
  const { id } = ((await ran('owner', 'task', 'new', title, ...flags)).json as Shown).task;
  await ran(ferret, 'task', 'triage', id, '--kind', 'act', '--size', 'tiny', '--risk', 'low');
  await ran(ferret, 'task', 'stage', id, 'done', '--reason', words);
  expect((await daemon.call('POST', `/v1/ferrets/${ferret}/stop`, {})).status).toBe(200);
  return id;
};

describe('a finished task whose ferrets are all gone', () => {
  it('waits for the owner with the result, raises nothing, and ends when the owner has read it', async () => {
    const [clock, gate] = await Promise.all([
      finished('sol', 'Wind the kitchen clock', 'the clock runs again'),
      finished('mote', 'Oil the garden gate', 'the gate is quiet now'),
    ]);
    // A minute on: the moment in which a ferret may still tell it by itself is over.
    await ahead('0.02');
    expect(await until(async () => (await waits(clock)) && (await waits(gate))), await daemon.warnings()).toBe(true);
    expect(await toRead(clock)).toEqual([expect.stringContaining('sol says: the clock runs again')]);
    expect(await agenda()).not.toContain('kitchen clock');

    // What is written after it hides nothing.
    const notes = Array.from({ length: 7 }, (_, line) => ({ action: 'note', text: `line ${String(line)}` }));
    for (const { status } of await Promise.all(
      notes.map(note => daemon.call('POST', `/v1/board/tasks/${clock}`, note)),
    ))
      expect(status).toBe(200);
    await ran('owner', 'daemon', 'restart');
    await ahead('0.5');
    await Bun.sleep(2_000);
    expect(await toRead(clock)).toHaveLength(1);
    expect((await shown(clock)).worldBlocks?.map(({ kind }) => kind)).toEqual(['unread-result']);

    await ran('owner', 'task', 'unblock', clock, '--kind', 'unread-result');
    await Bun.sleep(2_000);
    expect([await waits(clock), await waits(gate)]).toEqual([false, true]);
    expect(await agenda()).not.toContain('kitchen clock');
  });
});
