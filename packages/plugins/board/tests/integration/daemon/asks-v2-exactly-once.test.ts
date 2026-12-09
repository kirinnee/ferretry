import { describe, expect, test } from 'bun:test';
import { AskAnsweredV2, AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { CardMoved } from '../../../contract/index.ts';
import { as, boot, makeTask } from './harness.ts';

/**
 * C1: the board on AsksApi v2. An owner's answer reaches the board twice by design — once through the `apply` it
 * registered (before Asks marks the ask answered) and once through the `AskAnsweredV2` wake-up and the `answers` feed — and
 * the answer id makes the second a no-op: the task moves ONCE, however often the answer is delivered.
 */

const atTryIt = async (world: Awaited<ReturnType<typeof boot>>) => {
  const made = await makeTask(world.host, { howToTest: 'Open the badge and look at its colour.' });
  for (const to of ['doing', 'to-test'])
    await world.host.request('POST', `/v1/board/tasks/${made.id}`, {
      body: { action: 'move', to, reason: 'for the test' },
      headers: as('owner'),
    });
  await world.host.settle();
  const [ask] = world.openAsks();
  if (ask === undefined) throw new Error('no ask was raised');
  return { made, ask };
};

const laneOf = async (world: Awaited<ReturnType<typeof boot>>, id: string): Promise<string> =>
  (await world.host.request('GET', `/v1/board/tasks/${id}`, { headers: as('owner') })).json<{
    task: { laneId: string };
  }>().task.laneId;

const movesOf = (world: Awaited<ReturnType<typeof boot>>, task: string): number =>
  world.host.published.filter(note => note.event === CardMoved.name && (note.payload as { task: string }).task === task)
    .length;

describe('the board on Asks v2 applies an owner answer once', () => {
  test('a gate is an ask ABOUT its task, keyed by the gate entry, raised for the card’s ferret', async () => {
    const world = await boot();
    const { made, ask } = await atTryIt(world);

    expect(ask.about).toEqual({ kind: 'task', ref: made.id });
    expect(ask.raiseKey).toMatch(new RegExp(`^board\\.gate:${made.id}:to-test:[1-9][0-9]*$`, 'u'));
    expect(ask.raisedBy).toBe('daemon');
    expect(ask.from).toBe('f1');
    expect(ask.type).toBe('choice');
  });

  test('RED: the same answer delivered by apply AND by the wake-up with its answers feed moves the task once', async () => {
    const world = await boot();
    const { made, ask } = await atTryIt(world);
    const before = movesOf(world, made.id);

    await world.ownerAnswer(ask.id, 'Not good', 'the badge is clipped');
    await world.host.settle();
    const [answer] = world.asks.answers;
    expect(answer?.answerId).toBeDefined();
    const movedBy = movesOf(world, made.id) - before;
    const lane = await laneOf(world, made.id);
    expect(movedBy).toBe(1);
    expect(lane).not.toBe('to-test');

    // Asks says it again, twice (a replayed wake-up): the answers feed hands the board the SAME answer id.
    for (let delivery = 0; delivery < 2; delivery += 1) {
      world.host.emit(AskAnsweredV2, { ask: ask.id, answerId: answer!.answerId, raiser: 'board' });
      await world.host.settle();
    }

    expect(movesOf(world, made.id) - before).toBe(1);
    expect(await laneOf(world, made.id)).toBe(lane);
  });

  test('a lane proposal’s answer is applied once by its id, and an answer that is no gate of ours changes no task', async () => {
    const world = await boot();
    const { made } = await atTryIt(world);
    const before = movesOf(world, made.id);
    const apply = world.asks.sources.get('board')?.apply;
    const proposal = (answerId: string) => ({
      answerId: answerId as never,
      ask: 'A77' as never,
      by: 'host',
      answer: { effect: 'choose' as const, choice: 'Accept' },
      at: '2026-12-09T00:00:00.000Z' as never,
      raiseKey: 'board.lanes:6f2c2f1e-0000-4000-8000-000000000000:1',
    });

    expect(await apply?.(proposal('an_000000000000000000000001'))).toBe('applied');
    expect(await apply?.(proposal('an_000000000000000000000001'))).toBe('applied');

    expect(movesOf(world, made.id)).toBe(before);
  });

  test('H1: a lead’s Accept of its sub-ferret’s lane proposal is refused; the owner’s is applied', async () => {
    const world = await boot();
    const apply = world.asks.sources.get('board')?.apply;
    const proposal = (answerId: string, by: string) => ({
      answerId: answerId as never,
      ask: 'A78' as never,
      by,
      answer: { effect: 'choose' as const, choice: 'Accept' },
      at: '2026-12-09T00:00:00.000Z' as never,
      raiseKey: 'board.lanes:6f2c2f1e-0000-4000-8000-000000000000:1',
    });

    expect(await apply?.(proposal('an_000000000000000000000002', 'lead-1'))).toEqual({
      refused: 'only the owner accepts a lane change',
    });
    // The refusal is not remembered as applied: the same answer id from the owner is applied.
    expect(await apply?.(proposal('an_000000000000000000000002', 'host'))).toBe('applied');
    expect(await apply?.(proposal('an_000000000000000000000003', 'device:phone'))).toBe('applied');
  });

  test('an answer to an ask another plugin raised is not the board’s to apply', async () => {
    const world = await boot();
    const { made } = await atTryIt(world);
    const before = movesOf(world, made.id);

    world.host.emit(AskAnsweredV2, {
      ask: 'A999' as never,
      answerId: 'an_000000000000000000000001' as never,
      raiser: 'warden',
    });
    await world.host.settle();

    expect(movesOf(world, made.id)).toBe(before);
  });

  test('a change in Asks wakes the board, which reads the asks of its tasks again', async () => {
    const world = await boot();
    const { made } = await atTryIt(world);

    world.host.emit(AsksChangedV2, {});
    await world.host.settle();

    const read = await world.host.request('GET', `/v1/board/tasks/${made.id}`, { headers: as('owner') });
    expect(read.status).toBe(200);
  });

  test('an answer committed while the board was off is read from the feed after a restart, and moves the task once', async () => {
    const world = await boot();
    const { made, ask } = await atTryIt(world);
    const before = movesOf(world, made.id);

    // The board is off (no source registered) when the owner answers: Asks commits the answer with no apply.
    const saved = world.asks.sources.get('board');
    world.asks.sources.delete('board');
    await world.ownerAnswer(ask.id, 'Not good', 'clipped');
    await world.host.settle();
    expect(movesOf(world, made.id)).toBe(before);
    expect(await laneOf(world, made.id)).toBe('to-test');
    if (saved === undefined) throw new Error('the board registered no source');

    // (A restarted host starts a fresh event log, so its moves count from zero.)
    // The board comes back: its boot reconcile reads the feed from the durable cursor.
    const restarted = { ...world, host: await world.host.restart() };
    await world.jobs.get('board-gates')?.run(AbortSignal.timeout(5000));
    await restarted.host.settle();
    expect(await laneOf(restarted, made.id)).not.toBe('to-test');
    const moved = movesOf(restarted, made.id);
    expect(moved).toBe(1);

    // The cursor is durable and the entry is recorded as answered: reading again moves nothing.
    const file = JSON.parse(restarted.host.state('board').files.get('answers.json') ?? '{}') as {
      cursor: string | null;
      answered: Record<string, string[]>;
    };
    expect(file.cursor).not.toBeNull();
    expect(file.answered[made.id]?.[0]).toMatch(new RegExp(`^gate:${made.id}:to-test:`, 'u'));
    await world.jobs.get('board-gates')?.run(AbortSignal.timeout(5000));
    await restarted.host.settle();
    expect(movesOf(restarted, made.id)).toBe(moved);
  }, 60000);

  test('C1b (a): the process dies after the answer was applied and before the cursor is written; the replay changes the task once', async () => {
    const world = await boot();
    const { made, ask } = await atTryIt(world);

    // The board is off when the owner says Not good: the answer is committed with no apply.
    world.asks.sources.delete('board');
    await world.ownerAnswer(ask.id, 'Not good', 'the badge is clipped');
    await world.host.settle();
    expect(await laneOf(world, made.id)).toBe('to-test');

    // The board comes back and applies it, but the process dies right after the task's write, before the cursor's.
    const restarted = { ...world, host: await world.host.restart() };
    const files = restarted.host.state('board').files;
    const set = files.set.bind(files);
    files.set = (key, value) => {
      if (key.endsWith('answers.json')) throw new Error('the process died before the cursor was written');
      return set(key, value);
    };
    await world.jobs
      .get('board-gates')
      ?.run(AbortSignal.timeout(5000))
      .catch(() => undefined);
    files.set = set;
    const cursorOf = (on: typeof restarted): string | null =>
      (JSON.parse(on.host.state('board').files.get('answers.json') ?? '{"cursor":null}') as { cursor: string | null })
        .cursor;
    expect(cursorOf(restarted)).toBeNull();
    const lane = await laneOf(restarted, made.id);
    expect(lane).not.toBe('to-test');

    // The next boot reads the feed from the same cursor and runs the same answer again: the task stays where it went.
    const again = { ...world, host: await restarted.host.restart() };
    await world.jobs.get('board-gates')?.run(AbortSignal.timeout(5000));
    await again.host.settle();
    expect(cursorOf(again)).not.toBeNull();
    expect(await laneOf(again, made.id)).toBe(lane);
    expect(movesOf(again, made.id)).toBe(0);
  }, 60000);

  test('C1b (b): a board write that fails is retried from the same answer, and the task moves once when it succeeds', async () => {
    const world = await boot();
    const { made, ask } = await atTryIt(world);
    world.asks.sources.delete('board');
    await world.ownerAnswer(ask.id, 'Not good', 'the badge is clipped');
    await world.host.settle();

    const restarted = { ...world, host: await world.host.restart() };
    const files = restarted.host.state('board').files;
    const set = files.set.bind(files);
    // The board cannot write the task now (anything but the cursor's own file).
    files.set = (key, value) => {
      if (!key.endsWith('answers.json')) throw new Error('the disk is full');
      return set(key, value);
    };
    const failed = await world.jobs
      .get('board-gates')
      ?.run(AbortSignal.timeout(5000))
      .then(
        () => undefined,
        (error: unknown) => String(error),
      );
    files.set = set;
    expect(failed).toContain('was not applied');
    expect(await laneOf(restarted, made.id)).toBe('to-test');
    const file = (): { cursor: string | null; answered: Record<string, string[]> } =>
      JSON.parse(restarted.host.state('board').files.get('answers.json') ?? '{"cursor":null,"answered":{}}');
    expect(file().cursor).toBeNull();
    expect(file().answered).toEqual({});

    await world.jobs.get('board-gates')?.run(AbortSignal.timeout(5000));
    await restarted.host.settle();
    expect(await laneOf(restarted, made.id)).not.toBe('to-test');
    expect(movesOf(restarted, made.id)).toBe(1);
    expect(file().cursor).not.toBeNull();
    expect(file().answered[made.id]).toHaveLength(1);
  }, 60000);

  test('an owner dismissal of a gate is not an answer: it moves no task and does not count the gate as answered', async () => {
    const world = await boot();
    const { made, ask } = await atTryIt(world);
    const before = movesOf(world, made.id);
    const apply = world.asks.sources.get('board')?.apply;

    const result = await apply?.({
      answerId: 'an_00000000000000000000000a' as never,
      ask: ask.id,
      by: 'host',
      answer: { effect: 'dismiss' as const, text: 'Not good' },
      at: '2026-12-09T00:00:00.000Z' as never,
      raiseKey: ask.raiseKey as never,
    });

    expect(result).toBe('applied');
    expect(movesOf(world, made.id)).toBe(before);
    expect(await laneOf(world, made.id)).toBe('to-test');
  });

  test('an answer to a key outside the board’s namespace is refused, not applied', async () => {
    const world = await boot();
    const { made } = await atTryIt(world);
    const before = movesOf(world, made.id);
    const apply = world.asks.sources.get('board')?.apply;

    const result = await apply?.({
      answerId: 'an_000000000000000000000009' as never,
      ask: 'A79' as never,
      by: 'host',
      answer: { effect: 'choose' as const, choice: 'Not good' },
      at: '2026-12-09T00:00:00.000Z' as never,
      raiseKey: `gate:${made.id}:to-test:1`,
    });

    expect(result).toMatchObject({ refused: expect.stringContaining('not one the board raised') });
    expect(movesOf(world, made.id)).toBe(before);
  });
});
