/**
 * "A done is carried out when the turn is over", the whole way and the same for every harness (`done-at-turn-end*.sit.test.ts`): the real
 * daemon, the real `fy`, the harness's own report of a turn's end. Nothing is made shorter for the test.
 *
 *   1. one command leaves a program in the background, holds a write that is refused AND the done: the ferret still gets that command's answer,
 *      and only then it ends, the program with it. What the owner answers to its last words starts it again and is read once.
 *   2. the owner writes while the done stands: it is taken back, the message is read, the ferret lives on.
 *   3. the daemon starts again between the done and the turn's end: the ferret ends all the same.
 *   4. (Codex) it writes its last words for a while, with a pane that looks at rest: it is not stopped before the last of them. What the owner
 *      sends meanwhile waits for the turn's end, takes the done back and is read; a Stop meanwhile ends the turn, and so the ferret.
 */
import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { eventually, type OverWorld } from './over-world.ts';

/** A write nobody can take, then the done, in one command: what the audit saw. */
const REFUSED_AND_DONE = 'fy send no-such-ferret "words"; fy signal done "it is built"';
/** The longest a ferret may live on after the last words of a done turn. */
const ENDS_WITHIN_MS = 12_000;
/** Longer than any road that ends a ferret at rest. */
const LIVES_ON_MS = 15_000;

interface Rows {
  readonly world: OverWorld;
}

/** Whether process `pid` still runs; one that ended and that nobody has collected yet does not. */
const runs = async (pid: number): Promise<boolean> => {
  const stat = await readFile(`/proc/${String(pid)}/stat`, 'utf8').catch(() => '');
  return stat !== '' && !/\) [ZX] /u.test(stat);
};

/** Scripts \`tag\`: the first turn runs the command, and its last words wait until the test lets them go. */
function script(world: OverWorld, tag: string, before = '') {
  const held = Promise.withResolvers<void>();
  const at = { answered: 0 };
  world.model.scripts.set(tag, async kind => {
    if (kind === 'first') return { run: before + REFUSED_AND_DONE };
    if (kind !== 'other') return undefined;
    await held.promise;
    at.answered = Date.now();
    return { say: 'I read what was refused.' };
  });
  return { at, release: () => held.resolve() };
}

const readIts = async (world: OverWorld, tag: string): Promise<void> =>
  await eventually(
    `${tag} got the answer of the command that said done`,
    () => world.model.kindsOf(tag).includes('other'),
    () => world.model.story(),
    60_000,
  );

const stops = async (world: OverWorld, id: string): Promise<number> => {
  await eventually(
    'the ferret ended',
    async () => !(await world.isRunning(id)),
    () => `${world.model.story()}\n${world.daemon.logs().slice(-3000)}`,
    60_000,
  );
  return Date.now();
};

export function doneRows(rows: () => Rows, skip = false): void {
  const row = test.concurrent.skipIf(skip);
  row('a ferret reads what the command that said done was refused, and ends when its turn is over', async () => {
    const { world } = rows();
    const left = path.join(world.daemon.project, 'left.pid');
    // One that took itself out of the pane's session: it does not end with the pane, and once its shell is gone nothing leads to it.
    const { at, release } = script(world, 'LEAD-1', `setsid sleep 977 >/dev/null 2>&1 & echo $! > '${left}'; `);
    const id = await world.ferret('LEAD-1', 'say hi');
    await readIts(world, 'LEAD-1');
    expect(await world.isRunning(id)).toBe(true);
    const pid = Number((await readFile(left, 'utf8')).trim());
    expect(pid).toBeGreaterThan(1);
    release();
    const ended = await stops(world, id);
    expect(await runs(pid)).toBe(false);
    console.log(`ended ${String(ended - at.answered)} ms after its last words`);
    expect(ended - at.answered).toBeLessThan(ENDS_WITHIN_MS);
    // Stopped first, finished a moment later: the words are there once it is finished.
    const result = async () => (await world.daemon.call('GET', `/v1/ferrets/${id}/result`)).json;
    await eventually(
      'its words are its result',
      async () => (await result()).finished === true,
      () => world.daemon.logs().slice(-3000),
      10_000,
    );
    expect((await result()).summary).toBe('it is built');
    // The owner answers its last words: a done is no wall, their own message starts it again.
    const sent = await world.fy('send', id, 'and now the label').done(90_000);
    expect(sent.code, sent.err).toBe(0);
    // A stopped ferret is started with it as its next turn, which it is told to read; it is not typed beside that.
    const turn = `${id}/turns/turn-002.md`;
    await eventually(
      'the owner’s answer was read',
      () => world.model.told(turn),
      () => world.model.story(),
      60_000,
    );
    expect(await readFile(path.join(world.daemon.home, 'state/ferrets/sessions', turn), 'utf8')).toContain(
      'and now the label',
    );
    expect(world.model.told('and now the label')).toBe(false);
  });

  row('a message of the owner takes the done back: it is read, and the ferret lives on', async () => {
    const { world } = rows();
    const { release } = script(world, 'LEAD-2');
    const id = await world.ferret('LEAD-2', 'say hi');
    await readIts(world, 'LEAD-2');
    const sent = world.fy('send', id, 'GO_ON with one more thing');
    await Bun.sleep(3_000);
    release();
    await sent.done(60_000);
    await eventually(
      'the owner’s words were read',
      () => world.model.kindsOf('LEAD-2').includes('again'),
      () => world.model.story(),
      60_000,
    );
    await Bun.sleep(LIVES_ON_MS);
    expect(await world.isRunning(id)).toBe(true);
  });
}

/** Codex alone: while it writes, its working line is gone and only its own log says that the turn runs. */
export function doneRowsOfAWriter(rows: () => Rows, skip = false): void {
  const row = test.concurrent.skipIf(skip);
  /** A ferret that said done and writes its last words for 18 seconds; `whole` says whether it came to the last of them. */
  const writes = async (world: OverWorld, tag: string): Promise<{ id: string; whole: Promise<boolean> }> => {
    const wrote = Promise.withResolvers<boolean>();
    const lines = Array.from({ length: 30 }, (_, n) => `Line ${String(n + 1)} of what it did.`);
    world.model.scripts.set(tag, async kind => {
      if (kind === 'first') return { run: REFUSED_AND_DONE };
      return kind === 'other' ? { say: lines.join('\n'), writes: { everyMs: 600, over: wrote.resolve } } : undefined;
    });
    return { id: await world.ferret(tag, 'say hi'), whole: wrote.promise };
  };

  row('one that still writes its last words is not stopped before the last of them', async () => {
    const { world } = rows();
    const { id, whole } = await writes(world, 'LEAD-4');
    expect(await whole, world.daemon.logs().slice(-3000)).toBe(true);
    const last = Date.now();
    const ended = await stops(world, id);
    console.log(`ended ${String(ended - last)} ms after its last words`);
    expect(ended - last).toBeLessThan(ENDS_WITHIN_MS);
  });

  row('what the owner sends while it writes waits for its last word, takes the done back and is read', async () => {
    const { world } = rows();
    const { id, whole } = await writes(world, 'LEAD-5');
    await readIts(world, 'LEAD-5');
    await Bun.sleep(4_000);
    const sent = world.fy('send', id, 'GO_ON with one more thing');
    expect(await whole, world.daemon.logs().slice(-3000)).toBe(true);
    await sent.done(60_000);
    await eventually(
      'the owner’s words were read',
      () => world.model.kindsOf('LEAD-5').includes('again'),
      () => world.model.story(),
      60_000,
    );
    await Bun.sleep(LIVES_ON_MS);
    expect(await world.isRunning(id)).toBe(true);
    expect(world.model.kindsOf('LEAD-5').filter(kind => kind === 'again')).toHaveLength(1);
  });

  row('a Stop while it writes ends the turn, and the ferret that said done with it', async () => {
    const { world } = rows();
    const { id, whole } = await writes(world, 'LEAD-6');
    await readIts(world, 'LEAD-6');
    await Bun.sleep(4_000);
    const answer = await world.daemon.call('POST', `/v1/ferrets/${id}/interrupt`, {});
    const pressed = Date.now();
    expect(answer.status, answer.text).toBe(200);
    expect(await whole).toBe(false);
    const ended = await stops(world, id);
    console.log(`ended ${String(ended - pressed)} ms after the Stop`);
    expect(ended - pressed).toBeLessThan(ENDS_WITHIN_MS);
  });
}

/** What does not hang on the harness, so one harness proves it. It restarts the daemon, so it runs alone, after the others. */
export function doneRowOfTheDaemon(rows: () => Rows): void {
  test('the daemon starts again between the done and the turn’s end: the ferret ends all the same', async () => {
    const { world } = rows();
    const { release } = script(world, 'LEAD-3');
    const id = await world.ferret('LEAD-3', 'say hi');
    await readIts(world, 'LEAD-3');
    await world.daemon.restart();
    expect(await world.isRunning(id)).toBe(true);
    release();
    await stops(world, id);
  });
}
