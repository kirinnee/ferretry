/**
 * "A done is carried out when the turn is over", the whole way and the same for every harness (`done-at-turn-end*.sit.test.ts`): the real
 * daemon, the real `fy`, the harness's own report of a turn's end. Nothing is made shorter for the test.
 *
 *   1. one command holds a write that is refused AND the done: the ferret still gets that command's answer, and only then it ends.
 *   2. the owner writes while the done stands: it is taken back, the message is read, the ferret lives on.
 *   3. the daemon starts again between the done and the turn's end: the ferret ends all the same.
 */
import { expect, test } from 'bun:test';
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

/** Scripts \`tag\`: the first turn runs the command, and its last words wait until the test lets them go. */
function script(world: OverWorld, tag: string) {
  const held = Promise.withResolvers<void>();
  const at = { answered: 0 };
  world.model.scripts.set(tag, async kind => {
    if (kind === 'first') return { run: REFUSED_AND_DONE };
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
    const { at, release } = script(world, 'LEAD-1');
    const id = await world.ferret('LEAD-1', 'say hi');
    await readIts(world, 'LEAD-1');
    expect(await world.isRunning(id)).toBe(true);
    release();
    const ended = await stops(world, id);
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
    expect((await result()).summary).toBe('it is built\n');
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
