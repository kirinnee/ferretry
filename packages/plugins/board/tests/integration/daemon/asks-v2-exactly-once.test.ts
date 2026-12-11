import { describe, expect, test } from 'bun:test';
import { AskAnsweredV2, AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { fakeProjects } from '@ferretry/plugin-projects/contract/testing';
import { CardMoved } from '../../../contract/index.ts';
import { MAX_ANSWER_AGE_MS, MAX_ANSWER_TRIES } from '../../../daemon/adapters/answer-feed.ts';
import { as, boot, makeTask } from './harness.ts';

/**
 * C1: the board on AsksApi v2. An owner's answer reaches the board twice by design — once through the `apply` it
 * registered (before Asks marks the ask answered) and once through the `AskAnsweredV2` wake-up and the `answers` feed — and
 * the answer id makes the second a no-op: the task moves ONCE, however often the answer is delivered.
 */

const atTryIt = async (world: Awaited<ReturnType<typeof boot>>, title = 'Badge colour') => {
  const made = await makeTask(world.host, { howToTest: 'Open the badge and look at its colour.', title });
  for (const to of ['doing', 'to-test'])
    await world.host.request('POST', `/v1/board/tasks/${made.id}`, {
      body: { action: 'move', to, reason: 'for the test' },
      headers: as('owner'),
    });
  await world.host.settle();
  const ask = world.openAsks().find(each => String(each.raiseKey).includes(`:${made.id}:`));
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
    // The board cannot write a card now (the cursor's own file is a separate json file and still writes).
    world.refuseWrites();
    // The failed drain does not halt the job (the gate backfill still runs); it is counted in the file.
    await world.jobs.get('board-gates')?.run(AbortSignal.timeout(5000));
    world.refuseWrites(null);
    expect(await laneOf(restarted, made.id)).toBe('to-test');
    const file = (): { cursor: string | null; answered: Record<string, string[]>; retrying: unknown } =>
      JSON.parse(restarted.host.state('board').files.get('answers.json') ?? '{"cursor":null,"answered":{}}');
    expect(file().cursor).toBeNull();
    expect(file().answered).toEqual({});
    expect(file().retrying).toMatchObject({ tries: 1 });

    await world.jobs.get('board-gates')?.run(AbortSignal.timeout(5000));
    await restarted.host.settle();
    expect(await laneOf(restarted, made.id)).not.toBe('to-test');
    expect(movesOf(restarted, made.id)).toBe(1);
    expect(file().cursor).not.toBeNull();
    expect(file().retrying).toBeNull();
    expect(file().answered[made.id]).toHaveLength(1);
  }, 60000);

  test('C1b fix1 H1: an answer the board refuses for good does not jam the cursor; a later owed answer for another task is applied', async () => {
    const world = await boot();
    const first = await atTryIt(world);
    const second = await atTryIt(world, 'Badge shape');
    world.asks.sources.delete('board');
    // Not good needs the owner's words: with none, the board refuses this answer however often it is asked.
    await world.ownerAnswer(first.ask.id, 'Not good');
    await world.ownerAnswer(second.ask.id, 'Not good', 'also clipped');
    await world.host.settle();

    const restarted = { ...world, host: await world.host.restart() };
    await world.jobs.get('board-sweep')?.run(AbortSignal.timeout(5000));
    await restarted.host.settle();

    expect(await laneOf(restarted, first.made.id)).toBe('to-test');
    expect(await laneOf(restarted, second.made.id)).not.toBe('to-test');
    const file = JSON.parse(restarted.host.state('board').files.get('answers.json') ?? '{}') as {
      cursor: string | null;
      answered: Record<string, string[]>;
    };
    expect(file.cursor).not.toBeNull();
    expect(Object.keys(file.answered)).toEqual([second.made.id]);
  }, 60000);

  test('C1b fix1 H1/N1: an answer whose write keeps failing is retried for a bounded TIME, then passed, and the owner is asked again; the sweep still runs every time', async () => {
    const world = await boot();
    const first = await atTryIt(world);
    const second = await atTryIt(world, 'Badge shape');
    world.asks.sources.delete('board');
    await world.ownerAnswer(first.ask.id, 'Not good', 'clipped');
    await world.ownerAnswer(second.ask.id, 'Not good', 'also clipped');
    await world.host.settle();

    const restarted = { ...world, host: await world.host.restart() };
    // The first task's card can never be written (the disk refuses it), whatever is asked.
    world.refuseWrites(mutation => mutation.includes(`"${first.made.id}"`));
    const tick = async (): Promise<void> => {
      await world.jobs.get('board-sweep')?.run(AbortSignal.timeout(5000));
      await restarted.host.settle();
    };
    const retryAsksOf = (id: string) =>
      world
        .everyAsk()
        .filter(each => String(each.raiseKey).includes(`:${id}:`) && String(each.raiseKey).includes(':retry'));
    // Every tick completes (a failed drain never takes the sweep down). Well past the number of tries, but inside one
    // moment, the answer is still being retried: the second answer waits, and the owner is not asked again.
    for (let attempt = 1; attempt <= MAX_ANSWER_TRIES + 2; attempt += 1) {
      await tick();
      expect(await laneOf(restarted, second.made.id)).toBe('to-test');
    }
    expect(retryAsksOf(first.made.id)).toHaveLength(0);

    // Once the time has passed too it is given up on: the next answer is applied and the owner is asked again, under a new key.
    await restarted.host.clock.advance(MAX_ANSWER_AGE_MS);
    await tick();
    expect(await laneOf(restarted, first.made.id)).toBe('to-test');
    expect(await laneOf(restarted, second.made.id)).not.toBe('to-test');
    const file = JSON.parse(restarted.host.state('board').files.get('answers.json') ?? '{}') as {
      retrying: unknown;
    };
    expect(file.retrying).toBeNull();
    const [again, ...more] = retryAsksOf(first.made.id);
    expect(more).toHaveLength(0);
    expect(again?.state).toBe('open');
    expect(String(again?.raiseKey)).toMatch(/:retry1$/u);

    // The sweep does not ask a third time, and when the board can write again the owner's new answer moves the task.
    await tick();
    expect(retryAsksOf(first.made.id)).toHaveLength(1);
    world.refuseWrites(null);
    await world.ownerAnswer(again!.id, 'Not good', 'clipped');
    await restarted.host.settle();
    expect(await laneOf(restarted, first.made.id)).not.toBe('to-test');
  }, 120000);

  test('C1b fix1 M1: a lane proposal’s Accept is applied only when the write happened, and a failed one is applied when it is asked again', async () => {
    const world = await boot();
    const { made } = await atTryIt(world);
    const project = (await world.host.request('GET', `/v1/board/tasks/${made.id}`, { headers: as('owner') })).json<{
      task: { projectId: string };
    }>().task.projectId;
    const apply = world.asks.sources.get('board')?.apply;
    const files = world.host.state('board').files;
    const set = files.set.bind(files);
    const accept = {
      answerId: 'an_00000000000000000000000b' as never,
      ask: 'A80' as never,
      by: 'host',
      answer: { effect: 'choose' as const, choice: 'Accept' },
      at: '2026-12-09T00:00:00.000Z' as never,
      raiseKey: `board.lanes:${project}:1`,
    };

    files.set = (key, value) => {
      if (!key.endsWith('answers.json')) throw new Error('the disk is full');
      return set(key, value);
    };
    expect(await apply?.(accept)).toMatchObject({ refused: expect.stringContaining('could not be written') });
    files.set = set;
    expect(await apply?.(accept)).toBe('applied');
    expect(await apply?.(accept)).toBe('applied');
  });

  test('a damaged answers cursor reads as a fresh start: the feed is read again and the replayed answer moves nothing twice', async () => {
    const world = await boot();
    const { made, ask } = await atTryIt(world);
    await world.ownerAnswer(ask.id, 'Not good', 'the badge is clipped');
    await world.host.settle();
    const lane = await laneOf(world, made.id);
    expect(lane).not.toBe('to-test');
    const moved = movesOf(world, made.id);

    world.host.state('board').files.set('answers.json', '{ this is not json');
    await world.jobs.get('board-sweep')?.run(AbortSignal.timeout(5000));
    await world.host.settle();

    expect(await laneOf(world, made.id)).toBe(lane);
    expect(movesOf(world, made.id)).toBe(moved);
    const file = JSON.parse(world.host.state('board').files.get('answers.json') ?? '{}') as { cursor: string | null };
    expect(file.cursor).not.toBeNull();
  }, 60000);

  const noteCount = async (world: Awaited<ReturnType<typeof boot>>, id: string, words: string): Promise<number> => {
    const card = (await world.host.request('GET', `/v1/board/tasks/${id}`, { headers: as('owner') })).json<{
      task: { clarifications: { text: string }[] };
    }>().task;
    return card.clarifications.filter(note => note.text === words).length;
  };

  /** A registered project on the PR flow, with a design-first card waiting at its Plan/Design gate (one option, so it offers "Not yet"). */
  const atPlan = async () => {
    const folder = '/work/badge';
    const projects = fakeProjects({ folders: [folder] } as never);
    const world = await boot({ uses: { projects } });
    const registered = await projects.register({ kind: 'existing-folder', path: folder });
    if (!registered.ok) throw new Error(registered.error.message);
    const projectId = registered.value.id;
    await world.host.request('POST', `/v1/board/projects/${projectId}/lanes`, {
      body: { action: 'propose', template: 'pr', renames: {} },
      headers: { ...as('owner'), 'x-fy-request-id': 'lanes-propose' },
    });
    await world.host.settle();
    await world.host.request('POST', `/v1/board/projects/${projectId}/lanes`, {
      body: { action: 'confirm', version: 1 },
      headers: { ...as('owner'), 'x-fy-request-id': 'lanes-confirm' },
    });
    const made = await makeTask(world.host, { projectId, workflow: 'design-first', laneId: 'plan' });
    await world.host.settle();
    const ask = world.openAsks().find(each => String(each.raiseKey).includes(`:${made.id}:`));
    if (ask === undefined) throw new Error('no gate ask was raised');
    return { world, made, ask };
  };

  test('C1c (a): a Not yet is applied, the process dies before it is recorded, and the replay after a restart adds NO second note', async () => {
    const { world, made, ask } = await atPlan();
    const words = 'after lunch';

    // The board is off when the owner says Not yet: the answer is committed with no apply.
    world.asks.sources.delete('board');
    await world.ownerAnswer(ask.id, 'Not yet', words);
    await world.host.settle();

    // The board comes back and keeps the words, but the process dies before the cursor is written.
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
    expect(await noteCount(restarted, made.id, words)).toBe(1);
    // WHAT THIS PROVES: the replay's write is keyed by the answer's id in the card database itself (a receipt row), not by what
    // the process remembers. The note counts here also pass on the old code, whose content guard still sees the note; the
    // receipt row is the check that only the id-keyed write satisfies. The behavioural REDs are (b), (c) and (d) below.
    const answerId = world.asks.answers[0]?.answerId ?? '';
    const receipts = await world.db.read<{ n: number }>('SELECT count(*) AS n FROM requests WHERE request_id LIKE ?', [
      `%${answerId}%`,
    ]);
    expect(receipts.ok ? receipts.value[0]?.n : -1).toBe(1);

    // Other notes pile up on the card meanwhile (the window the board reads a card with is bounded).
    for (let n = 1; n <= 8; n += 1) {
      const noted = await restarted.host.request('POST', `/v1/board/tasks/${made.id}`, {
        body: { action: 'clarify', text: `more ${String(n)}`, source: 'owner' },
        headers: { ...as('owner'), 'x-fy-request-id': `more-${String(n)}` },
      });
      expect(noted.status).toBe(200);
    }

    // The next boot reads the feed from the same cursor and applies the same answer again: still ONE note.
    const again = { ...world, host: await restarted.host.restart() };
    await world.jobs.get('board-gates')?.run(AbortSignal.timeout(5000));
    await again.host.settle();
    expect(await noteCount(again, made.id, words)).toBe(1);
  }, 60000);

  test('C1c (b): a write that committed and then threw is an UNKNOWN outcome: the ask stays owed (not refused), and the retry finds the write done', async () => {
    const { world, made, ask } = await atPlan();
    const words = 'after lunch';

    world.failReadsAfterNextCommit();
    const first = await world.ownerAnswer(ask.id, 'Not yet', words, 'host', 'click-1').then(
      () => undefined,
      (error: unknown) => error,
    );
    world.restoreReads();

    // Not a refusal ("nothing changed"): the owner's answer is not recorded, the ask is still open, and the note IS stored.
    expect(first).toBeDefined();
    expect(String((first as { code?: unknown }).code)).not.toBe('source_refused');
    expect(world.openAsks().some(open => open.id === ask.id)).toBe(true);
    expect(await noteCount(world, made.id, words)).toBe(1);

    // The app sends the same click again (same key, same answer id): applied, and still ONE note.
    await world.ownerAnswer(ask.id, 'Not yet', words, 'host', 'click-1');
    await world.host.settle();
    expect(await noteCount(world, made.id, words)).toBe(1);
  }, 60000);

  test('C1c (c): a MOVE that committed and then threw is not "nothing was moved" on the retry: the same click answers applied, the ask closes, the task moved once', async () => {
    const world = await boot();
    const { made, ask } = await atTryIt(world);
    const before = movesOf(world, made.id);

    world.failReadsAfterNextCommit();
    const first = await world.ownerAnswer(ask.id, 'Done', undefined, 'host', 'click-1').then(
      () => undefined,
      (error: unknown) => error,
    );
    world.restoreReads();

    // The card DID move, and the answer is owed (not refused): the ask is still open.
    expect(first).toBeDefined();
    expect(String((first as { code?: unknown }).code)).not.toBe('source_refused');
    expect(await laneOf(world, made.id)).toBe('closed');
    expect(world.openAsks().some(open => open.id === ask.id)).toBe(true);

    // The app sends the same click again: success (not a 4xx), the ask is closed as answered, and nothing moved twice.
    await world.ownerAnswer(ask.id, 'Done', undefined, 'host', 'click-1');
    await world.host.settle();
    expect(world.openAsks().some(open => open.id === ask.id)).toBe(false);
    expect(movesOf(world, made.id) - before).toBe(1);
  }, 60000);

  test('C1c (d): the same Not yet words under a NEW answer id after a write that committed and threw add no second note', async () => {
    const { world, made, ask } = await atPlan();
    const words = 'after lunch';

    world.failReadsAfterNextCommit();
    await world.ownerAnswer(ask.id, 'Not yet', words, 'host', 'click-1').catch(() => undefined);
    world.restoreReads();
    expect(await noteCount(world, made.id, words)).toBe(1);

    await world.ownerAnswer(ask.id, 'Not yet', words, 'host', 'click-2');
    await world.host.settle();
    expect(await noteCount(world, made.id, words)).toBe(1);
  }, 60000);

  test('R1 H1: a gate answered "Not yet" whose ask was archived is never asked again by a later card write', async () => {
    const { world, made, ask } = await atPlan();
    await world.ownerAnswer(ask.id, 'Not yet', 'after lunch');
    await world.host.settle();
    expect(world.openAsks().filter(open => String(open.raiseKey).includes(`:${made.id}:`))).toEqual([]);

    // The answers feed has the answer by now (the daemon drains it on `asks.v2.answered`; the sweep does too).
    await world.jobs.get('board-sweep')?.run(AbortSignal.timeout(5000));
    await world.host.settle();
    // R1's retention archives the answered ask (what its UPDATE does): the row stays, its state is `archived`.
    const held = world.asks.asks.get(ask.id);
    if (held === undefined) throw new Error('the answered ask is gone');
    (held.full as { state: string }).state = 'archived';

    // A card write reconciles the gate: the owner already answered it, so nothing is asked again.
    await world.host.request('POST', `/v1/board/tasks/${made.id}`, {
      body: { action: 'note', text: 'a later note' },
      headers: as('owner'),
    });
    await world.host.settle();

    expect(world.openAsks().filter(open => String(open.raiseKey).includes(`:${made.id}:`))).toEqual([]);
    expect(world.everyAsk().some(each => String(each.raiseKey).endsWith(':r2'))).toBe(false);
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
