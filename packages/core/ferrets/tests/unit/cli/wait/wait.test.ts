import { describe, expect, test } from 'bun:test';
import type { FerretResultRead, FerretSummary, FyEvent } from '../../../../contract/index.ts';
import { WaitController, type WaitPorts } from '../../../../cli/lib/wait/controller.ts';
import { decideWait, renderWaitOutcome } from '../../../../cli/lib/wait/decide.ts';
import { sessionView } from '../session/session-fixtures.ts';

/** Today's `fy wait` (reads/wait.ts, reads/controller.ts) over Ferrets' four states. */

const fresh = { missingMarker: false, declaredWait: false, idle: false };
const at = (overrides: Partial<FerretSummary>) => sessionView({ id: 'lead', ...overrides });
const decide = (
  ferret: FerretSummary,
  extra: { marker?: { path: string; present: boolean }; expired?: boolean; gapOver?: boolean } = {},
) =>
  decideWait(
    {
      ferret,
      expired: extra.expired ?? false,
      ...(extra.gapOver === true ? { gapOver: true } : {}),
      ...(extra.marker === undefined ? {} : { marker: extra.marker }),
    },
    fresh,
  ).outcome;
const FINISHED = '2026-11-06T09:00:00.000Z' as FerretSummary['finishedAt'];

describe('what a poll decides', () => {
  test('V-wait a ferret that said done settles; one stopped without saying it ended', () => {
    expect(decide(at({ state: 'stopped', finishedAt: FINISHED }))).toEqual({ kind: 'settled', reason: 'completed' });
    expect(decide(at({ state: 'stopped' }))).toEqual({ kind: 'ended', state: 'stopped' });
  });

  test('V-wait a stop whose cause says completed, with no finishedAt yet, is a done still being written: it keeps waiting, silently', () => {
    const closing = at({ state: 'stopped', cause: { kind: 'completed' } });
    expect(decide(closing)).toEqual({ kind: 'keep-waiting' });
    expect(decide(closing, { marker: { path: 'out.md', present: false } })).toEqual({ kind: 'keep-waiting' });
    // The caller's own deadline still wins, and a marker that is there still settles.
    expect(decide(closing, { expired: true })).toEqual({ kind: 'timed-out', state: 'stopped' });
    expect(decide(closing, { marker: { path: 'out.md', present: true } })).toEqual({
      kind: 'settled',
      reason: 'marker',
    });
    // Past the bound the gap is today's answer.
    expect(decide(closing, { gapOver: true })).toEqual({ kind: 'ended', state: 'stopped' });
    expect(decide(closing, { gapOver: true, marker: { path: 'out.md', present: false } })).toEqual({
      kind: 'ended',
      state: 'stopped',
      marker: 'out.md',
    });
  });

  test('V-wait a stop with any other cause, or none, answers at once; one that finished settles', () => {
    expect(decide(at({ state: 'stopped', cause: { kind: 'stopped' } }))).toEqual({ kind: 'ended', state: 'stopped' });
    expect(decide(at({ state: 'stopped' }))).toEqual({ kind: 'ended', state: 'stopped' });
    expect(decide(at({ state: 'stopped', cause: { kind: 'completed' }, finishedAt: FINISHED }))).toEqual({
      kind: 'settled',
      reason: 'completed',
    });
  });

  test('V-wait a working ferret keeps the wait going, and so does an idle one between turns (C-38)', () => {
    expect(decide(at({ state: 'working' })).kind).toBe('keep-waiting');
    expect(decide(at({ state: 'starting' })).kind).toBe('keep-waiting');
    expect(decide(at({ state: 'idle' })).kind).toBe('keep-waiting');
    // With a deliverable named, an idle ferret does not end the wait either: the file or the deadline does.
    expect(decide(at({ state: 'idle' }), { marker: { path: 'out.md', present: false } }).kind).toBe('keep-waiting');
    expect(decide(at({ state: 'idle' }), { expired: true })).toEqual({ kind: 'timed-out', state: 'idle' });
  });

  test('V-wait an idle ferret says once that it is between turns, then keeps quiet (C-38)', () => {
    const idle = at({ state: 'idle' });
    const first = decideWait({ ferret: idle, expired: false }, fresh);
    expect(first.outcome).toMatchObject({ kind: 'keep-waiting', note: expect.stringContaining('idle between turns') });
    expect(decideWait({ ferret: idle, expired: false }, first.notices).outcome).toEqual({ kind: 'keep-waiting' });
  });

  test('V-wait a declared wait is not stuck: the daemon wakes the ferret, and the note is said once', () => {
    const parked = at({ state: 'idle', waiting: { since: '2026-11-06T09:00:00.000Z', condition: 'CI' } } as never);
    const first = decideWait({ ferret: parked, expired: false }, fresh);
    expect(first.outcome).toMatchObject({ kind: 'keep-waiting', note: expect.stringContaining('on CI') });
    const second = decideWait({ ferret: parked, expired: false }, first.notices);
    expect(second.outcome).toEqual({ kind: 'keep-waiting' });
  });

  test('V-wait a helper that waits for nothing it names: what comes is its last words, and no other wait says so', () => {
    const noteOf = (over: object): string | undefined => {
      const { outcome } = decideWait({ ferret: at({ state: 'idle', ...over } as never), expired: false }, fresh);
      return outcome.kind === 'keep-waiting' ? outcome.note : undefined;
    };
    const since = '2026-11-06T09:00:00.000Z';
    const helper = { parent: 'lead', mode: 'auto', waiting: { since } };
    const told =
      'the ferret waits and does not say for what; unless something of its own still runs, this ends in some seconds with its last words';
    expect(noteOf(helper)).toBe(told);
    expect(noteOf({ ...helper, waiting: { since, peer: 'lead' } })).toBe(told);
    for (const other of [
      { ...helper, parent: undefined },
      { ...helper, mode: 'interactive' },
      { ...helper, waiting: { since, condition: 'CI' } },
      { ...helper, waiting: { since, until: '2026-11-06T10:00:00.000Z' } },
      { ...helper, waiting: { since, peer: 'a-sibling' } },
    ])
      expect(noteOf(other)).toContain('the daemon will wake it, so this keeps waiting');
  });

  test('V-wait a ferret waiting in the machine’s start line is said to be in line, not to have declared a wait', () => {
    const queued = at({
      state: 'starting',
      waiting: { since: '2026-11-06T09:00:00.000Z', condition: 'waits for memory, 2 ahead of it, starts by itself' },
    } as never);
    const first = decideWait({ ferret: queued, expired: false }, fresh);
    expect(first.outcome).toMatchObject({
      kind: 'keep-waiting',
      note: 'the ferret is in line (waits for memory, 2 ahead of it, starts by itself); this keeps waiting until it starts and finishes',
    });
    expect(decideWait({ ferret: queued, expired: false }, first.notices).outcome).toEqual({ kind: 'keep-waiting' });
  });

  test('V-wait the caller’s deadline times a running ferret out', () => {
    expect(decide(at({ state: 'working' }), { expired: true })).toEqual({ kind: 'timed-out', state: 'working' });
  });

  test('V-wait a named deliverable is the ground truth over a claim of done', () => {
    const done = at({ state: 'stopped', finishedAt: FINISHED });
    expect(decide(done, { marker: { path: 'out.md', present: true } })).toEqual({ kind: 'settled', reason: 'marker' });
    expect(decide(done, { marker: { path: 'out.md', present: false } }).kind).toBe('keep-waiting');
    expect(decide(done, { marker: { path: 'out.md', present: false }, expired: true }).kind).toBe('timed-out');
    expect(decide(at({ state: 'stopped' }), { marker: { path: 'out.md', present: false } })).toEqual({
      kind: 'ended',
      state: 'stopped',
      marker: 'out.md',
    });
  });
});

/** A journal event as the daemon serves it. */
const journal = (sequence: number, type: string, data: unknown = {}): FyEvent => ({
  sequence,
  time: '2026-11-06T09:00:00.000Z' as FyEvent['time'],
  sessionId: 'lead',
  type,
  source: 'journal',
  data,
});

/** `events`: what the journal holds at each read, in order (the last one repeats); a read is `after` its cursor. */
function world(
  script: readonly (FerretSummary | Error)[],
  present = false,
  events: readonly (readonly FyEvent[])[] = [],
  /** What the daemon's result read answers (or an Error it throws); `reads` counts the asks. */
  answer: FerretResultRead | Error = { id: 'lead' as never, state: 'stopped', finished: true },
) {
  const resultReads: string[] = [];
  let time = 0;
  const asked: number[] = [];
  const slept: number[] = [];
  const out: string[] = [];
  const err: string[] = [];
  let code = 0;
  let index = 0;
  let reads = 0;
  const cursors: number[] = [];
  const ports: WaitPorts = {
    events: async (_reference, after) => {
      cursors.push(after);
      const held = events[Math.min(reads, events.length - 1)] ?? [];
      reads += 1;
      return held.filter(event => event.sequence > after);
    },
    get: async () => {
      asked.push(time);
      const next = script[Math.min(index, script.length - 1)];
      index += 1;
      if (next instanceof Error) throw next;
      return next as FerretSummary;
    },
    waited: async () => ({ asked: false, over: null }),
    result: async reference => {
      resultReads.push(reference);
      if (answer instanceof Error) throw answer;
      return answer;
    },
    markerExists: async () => present,
    startDeadline: () => ({ signal: new AbortController().signal, cancel: () => undefined }),
    nowMs: () => time,
    sleep: async ms => {
      slept.push(ms);
      time += ms;
    },
    transport: error => {
      const fields = error as { lost?: boolean; away?: boolean; updated?: boolean; slow?: boolean };
      if (fields.updated === true) return 'updated';
      if (fields.slow === true) return 'unresponsive';
      if (fields.away === true) return 'away';
      return fields.lost === true ? 'unavailable' : undefined;
    },
  };
  const controller = new WaitController(
    ports,
    { success: t => out.push(t), error: t => err.push(t), setExitCode: c => (code = c) },
    'fy',
  );
  return { controller, ports, slept, out, err, cursors, resultReads, code: () => code };
}

describe('the wait loop', () => {
  test('V-wait finishing exits 0 and prints the state; the sleeps start soon and slow to every 5 s', async () => {
    const w = world([
      at({ state: 'working' }),
      at({ state: 'working' }),
      at({ state: 'working' }),
      at({ state: 'working' }),
      at({ state: 'working' }),
      at({ state: 'stopped', finishedAt: FINISHED }),
    ]);
    await w.controller.wait('lead', {});
    expect(w.code()).toBe(0);
    expect(w.slept).toEqual([1_000, 2_000, 3_000, 5_000, 5_000]);
    expect(w.out).toEqual(['lead is stopped']);
  });

  test('V-wait a ferret that moved starts the ladder again', async () => {
    const w = world([
      at({ state: 'working' }),
      at({ state: 'working' }),
      at({ state: 'working', stateAt: '2026-11-06T09:05:00.000Z' as never }),
      at({ state: 'stopped', finishedAt: FINISHED }),
    ]);
    await w.controller.wait('lead', {});
    expect(w.slept).toEqual([1_000, 2_000, 1_000]);
  });

  test('V-wait exit codes: ended 1, timeout 124, daemon lost 69; an idle ferret is never an exit (C-38)', async () => {
    const ended = world([at({ state: 'stopped' })]);
    await ended.controller.wait('lead', {});
    expect(ended.code()).toBe(1);
    expect(ended.err.join()).toContain('without saying it was done');
    const idle = world([at({ state: 'idle' }), at({ state: 'idle' }), at({ state: 'stopped', finishedAt: FINISHED })]);
    await idle.controller.wait('lead', {});
    expect(idle.code()).toBe(0);
    expect(idle.err.join()).toContain('idle between turns');
    const slow = world([at({ state: 'working' })]);
    await slow.controller.wait('lead', { timeout: 3, interval: 1 });
    expect(slow.code()).toBe(124);
    expect(slow.slept).toEqual([1_000, 1_000, 1_000]);
    const lost = world([Object.assign(new Error('refused'), { lost: true })]);
    await lost.controller.wait('lead', {});
    expect(lost.code()).toBe(69);
    expect(lost.err.join()).toContain('the daemon became unavailable');
  });

  test('V-wait an answer that is not a lost daemon is the caller’s to see, not an exit code', async () => {
    const w = world([new Error('no such ferret')]);
    await expect(w.controller.wait('nobody', {})).rejects.toThrow('no such ferret');
  });

  test('V-wait --json prints the summary on one line; a zero or fractional --timeout is refused', async () => {
    const w = world([at({ state: 'stopped', finishedAt: FINISHED })]);
    await w.controller.wait('lead', { json: true });
    expect(JSON.parse(w.out[0] as string)).toMatchObject({ id: 'lead', state: 'stopped' });
    await expect(world([]).controller.wait('lead', { timeout: 0 })).rejects.toThrow(
      '--timeout must be a positive integer',
    );
    await expect(world([]).controller.wait('lead', { interval: 1.5 })).rejects.toThrow(
      '--interval must be a positive integer',
    );
  });
});

describe('the gap between stopped and finished', () => {
  const closing = at({ state: 'stopped', cause: { kind: 'completed' } });
  const finished = at({ state: 'stopped', cause: { kind: 'completed' }, finishedAt: FINISHED });
  const words: FerretResultRead = { id: 'lead' as never, state: 'stopped', finished: true, summary: 'Fixed it.' };

  test('V-wait the gap closes: it looks again soon, and the result is read once, after it closes', async () => {
    const w = world([closing, closing, finished], false, [], words);
    await w.controller.wait('lead', {});
    expect([w.code(), w.out, w.err]).toEqual([0, ['lead is stopped\n\nFixed it.'], []]);
    expect([w.slept, w.resultReads]).toEqual([[300, 300], ['lead']]);
  });

  test('V-wait a gap that never closes ends as it always did, after the bound and no read', async () => {
    const w = world([closing]);
    await w.controller.wait('lead', {});
    expect(w.code()).toBe(1);
    expect(w.err.join('')).toContain('ended as stopped without saying it was done');
    expect(w.slept.reduce((sum, ms) => sum + ms, 0)).toBeGreaterThanOrEqual(15_000);
    expect(w.slept.reduce((sum, ms) => sum + ms, 0)).toBeLessThan(16_000);
    expect(w.resultReads).toEqual([]);
  });

  test('V-wait the caller’s --timeout is never passed by the gap', async () => {
    const w = world([closing]);
    await w.controller.wait('lead', { timeout: 1 });
    expect(w.code()).toBe(124);
    expect(w.slept.reduce((sum, ms) => sum + ms, 0)).toBe(1_000);
  });
});

describe('what a finished ferret reported (fy wait prints its result)', () => {
  const done = at({ state: 'stopped', finishedAt: FINISHED });
  const reported = (summary?: string): FerretResultRead => ({
    id: 'lead' as never,
    state: 'stopped',
    finished: true,
    ...(summary === undefined ? {} : { summary }),
  });

  test('V-wait the state line, an empty line, then the words; --json adds them as result; read once, at the end', async () => {
    const w = world(
      [at({ state: 'working' }), at({ state: 'working' }), done],
      false,
      [],
      reported('Fixed it.\nSee PR 1.'),
    );
    await w.controller.wait('lead', {});
    expect(w.out).toEqual(['lead is stopped\n\nFixed it.\nSee PR 1.']);
    expect(w.resultReads).toEqual(['lead']);
    expect(w.err).toEqual([]);
    const json = world([done], false, [], reported('Fixed it.'));
    await json.controller.wait('lead', { json: true });
    expect(JSON.parse(json.out[0] as string)).toMatchObject({ id: 'lead', state: 'stopped', result: 'Fixed it.' });
  });

  test('V-wait ended without done, timed out or lost: no read at all, and the state and exit code are as before', async () => {
    const ended = world([at({ state: 'stopped' })]);
    await ended.controller.wait('lead', {});
    const slow = world([at({ state: 'working' })]);
    await slow.controller.wait('lead', { timeout: 2, interval: 1 });
    // A deliverable that appeared while the ferret still works settles the wait with nothing finished to read.
    const marker = world([at({ state: 'working' })], true);
    await marker.controller.wait('lead', { untilMarker: 'out.md' });
    expect([marker.resultReads, marker.code()]).toEqual([[], 0]);
    expect([ended.resultReads, slow.resultReads, ended.out, ended.code(), slow.code()]).toEqual([
      [],
      [],
      ['lead is stopped'],
      1,
      124,
    ]);
  });

  test('V-wait done with no words says so in one line on stderr; stdout stays the state line', async () => {
    const w = world([done], false, [], reported());
    await w.controller.wait('lead', {});
    expect([w.out, w.code()]).toEqual([['lead is stopped'], 0]);
    expect(w.err).toEqual(['fy wait: the ferret said done without a message, so it reported no result']);
  });

  test('V-wait the words are asked for by the settled ferret’s id, and an answer about another ferret is no answer', async () => {
    const w = world([done], false, [], { ...reported('Not its words.'), id: 'someone-else' as never });
    await w.controller.wait('nadia', {});
    expect(w.resultReads).toEqual(['lead']);
    expect(w.out).toEqual(['nadia is stopped']);
    expect(w.err).toEqual(['fy wait: the ferret’s result could not be read; ask it, or read its chat']);
  });

  test('V-wait a daemon that cannot answer the read costs one line on stderr and changes nothing else', async () => {
    const w = world([done], false, [], new Error('no route'));
    await w.controller.wait('lead', { json: true });
    expect(JSON.parse(w.out[0] as string)).toMatchObject({ id: 'lead', state: 'stopped' });
    expect(JSON.parse(w.out[0] as string).result).toBeUndefined();
    expect([w.code(), w.err]).toEqual([
      0,
      ['fy wait: the ferret’s result could not be read; ask it, or read its chat'],
    ]);
  });
});

describe('a daemon that goes away after the ferret was read', () => {
  const away = () => Object.assign(new Error('Unable to connect'), { away: true });
  const working = at({ state: 'working' });
  const bound = 180_000;
  const slept = (w: { slept: number[] }): number => w.slept.reduce((sum, ms) => sum + ms, 0);

  test('V-wait the same build comes back inside the bound: the wait goes on as if nothing happened', async () => {
    const words: FerretResultRead = { id: 'lead' as never, state: 'stopped', finished: true, summary: 'Fixed it.' };
    const w = world(
      [working, away(), away(), working, at({ state: 'stopped', finishedAt: FINISHED })],
      false,
      [],
      words,
    );
    await w.controller.wait('lead', {});
    expect([w.code(), w.out, w.err]).toEqual([0, ['lead is stopped\n\nFixed it.'], []]);
  });

  test('V-wait the cursor is kept: a signal help raised around the restart is not lost', async () => {
    const ask = journal(7, 'interaction.help', { reason: 'which database?' });
    const w = world([working, away(), working], false, [[], [], [ask]]);
    await w.controller.wait('lead', {});
    expect([w.code(), w.err.join()]).toEqual([3, expect.stringContaining('which database?')]);
    expect(w.cursors).toEqual([0, 0, 0]);
  });

  test('V-wait away for longer than the bound exits 69 with the state line as before and one sentence saying to wait again', async () => {
    const w = world([working, away()]);
    await w.controller.wait('nadia', {});
    expect([w.code(), w.out]).toEqual([69, ['nadia is working']]);
    expect(w.err).toEqual([
      'fy wait: the machine was restarted; this wait does not know nadia to be finished; wait again: fy wait nadia',
    ]);
    expect(slept(w)).toBeGreaterThanOrEqual(bound);
    expect(slept(w)).toBeLessThan(bound + 10_000);
  });

  test('V-wait the bound counts from the first failed look, and an answer in between starts it again', async () => {
    const w = world([working, away(), working, away()]);
    await w.controller.wait('lead', { interval: 60 });
    // Away at 60 s, back at 120 s, away again from 180 s: the second bound ran out at 360 s, not the first at 240 s.
    expect([w.code(), slept(w)]).toEqual([69, 360_000]);
  });

  test('V-wait the caller’s --timeout is never passed by the time it keeps looking', async () => {
    const w = world([working, away()]);
    await w.controller.wait('lead', { timeout: 90 });
    expect([w.code(), w.out]).toEqual([124, ['lead is working']]);
    expect(slept(w)).toBe(90_000);
  });

  test('V-wait a wait whose first read fails is not given this time: it ends as it always did', async () => {
    const lost = world([Object.assign(new Error('refused'), { lost: true })]);
    await lost.controller.wait('lead', {});
    expect([lost.code(), lost.slept]).toEqual([69, []]);
    expect(lost.err.join()).toContain('the daemon became unavailable');
    const raw = world([away()]);
    await expect(raw.controller.wait('lead', {})).rejects.toThrow('Unable to connect');
    expect(raw.slept).toEqual([]);
  });

  test('V-wait the machine back on another build ends 69 at once, saying to wait again; the state line is as before', async () => {
    const w = world([working, Object.assign(new Error('updated'), { updated: true })]);
    await w.controller.wait('lead', {});
    expect([w.code(), w.out, w.slept.length]).toEqual([69, ['lead is working'], 1]);
    expect(w.err.join()).toContain('wait again: fy wait lead');
  });

  test('V-wait a daemon that answers too slowly after the ferret was read ends 69 as an unresponsive daemon, as before', async () => {
    const w = world([working, Object.assign(new Error('timed out'), { slow: true })]);
    await w.controller.wait('lead', {});
    expect([w.code(), w.out, w.slept.length]).toEqual([69, ['lead is working'], 1]);
    expect(w.err.join()).toContain('the daemon became unresponsive');
  });

  test('V-wait waiting again repeats the options that matter: the file a lead waits for is not forgotten', async () => {
    const w = world([working, away()]);
    await w.controller.wait('nadia', { untilMarker: 'out dir/out.md', json: true });
    expect(w.code()).toBe(69);
    expect(w.err.join()).toContain("wait again: fy wait nadia --until-marker 'out dir/out.md' --json");
    // The ferret is stopped in that run's last look, so the sentence must not say it is not known to be finished.
    const done = world([at({ state: 'stopped', finishedAt: FINISHED }), away()], false);
    await done.controller.wait('nadia', { untilMarker: 'out.md' });
    expect(done.err.join()).not.toContain('to be finished');
  });

  test('V-wait an answer the daemon gave to the words read, a 503 included, is not a restart: it keeps its own sentence', async () => {
    const done = at({ state: 'stopped', finishedAt: FINISHED });
    const answered = Object.assign(new Error('the summary is unreadable'), {
      status: 503,
      code: 'result_unreadable',
      away: true,
    });
    const w = world([done], false, [], answered);
    await w.controller.wait('lead', {});
    expect([w.code(), w.out]).toEqual([0, ['lead is stopped']]);
    expect(w.err).toEqual(['fy wait: the ferret’s result could not be read; ask it, or read its chat']);
  });

  test('V-wait the words are read once, at the end: a read that meets the restart changes neither the state nor the exit code', async () => {
    const done = at({ state: 'stopped', finishedAt: FINISHED });
    for (const meeting of [away(), Object.assign(new Error('updated'), { updated: true })]) {
      const w = world([done], false, [], meeting);
      await w.controller.wait('lead', {});
      expect([w.code(), w.out]).toEqual([0, ['lead is stopped']]);
      expect(w.err.join()).toContain('`fy wait lead` prints it once the machine is back');
    }
  });
});

describe('a ferret that asks for a person ends the wait (G13 review)', () => {
  const ASK = journal(7, 'interaction.help', { reason: 'which database?' });

  test('V-wait an idle ferret keeps the wait going, then a signal help ends it with exit 3 and the question', async () => {
    const w = world(
      [at({ state: 'idle' }), at({ state: 'idle' }), at({ state: 'idle' }), at({ state: 'idle' })],
      false,
      // The baseline read at invocation, a quiet poll, then the ferret asks (an interactive ferret stays idle: only the journal says so).
      [[journal(1, 'session.started')], [journal(1, 'session.started')], [journal(1, 'session.started'), ASK]],
    );
    await w.controller.wait('lead', {});
    expect(w.code()).toBe(3);
    expect(w.err.join('\n')).toContain('asking for a person: which database?');
    expect(w.slept).toHaveLength(1);
    // Each read continues from the last sequence it saw.
    expect(w.cursors).toEqual([0, 1, 1]);
  });

  test('V-wait a request already in the journal when the wait began was seen by whoever began it', async () => {
    const w = world(
      [at({ state: 'idle' }), at({ state: 'idle' }), at({ state: 'stopped', finishedAt: FINISHED })],
      false,
      [[ASK]],
    );
    await w.controller.wait('lead', {});
    expect(w.code()).toBe(0);
  });

  test('V-wait a request ends a wait that names a deliverable too, and an ended ferret still ends it as ended', async () => {
    const asked = world([at({ state: 'working' }), at({ state: 'working' })], false, [[], [ASK]]);
    await asked.controller.wait('lead', { untilMarker: 'out.md' });
    expect(asked.code()).toBe(3);
    const died = world([at({ state: 'working' }), at({ state: 'stopped' })], false, [[], [], [ASK]]);
    await died.controller.wait('lead', {});
    expect(died.code()).toBe(1);
  });

  test('V-wait a request published after the wait began but before its first summary read is not skipped', async () => {
    const held: FyEvent[] = [journal(1, 'session.started')];
    const w = world([at({ state: 'idle' }), at({ state: 'idle' }), at({ state: 'stopped', finishedAt: FINISHED })]);
    const read = w.ports.get;
    let first = true;
    w.ports.events = async (_reference, after) => held.filter(event => event.sequence > after);
    // The interleaving, injected: the ferret asks while the first summary read is in flight, after the wait began.
    w.ports.get = async (reference, signal) => {
      if (first) held.push(ASK);
      first = false;
      return await read(reference, signal);
    };
    await w.controller.wait('lead', {});
    expect(w.code()).toBe(3);
    expect(w.err.join('\n')).toContain('asking for a person: which database?');
  });

  test('V-wait a journal that cannot be read leaves the wait as it was', async () => {
    const w = world([at({ state: 'idle' }), at({ state: 'stopped', finishedAt: FINISHED })]);
    w.ports.events = async () => {
      throw new Error('no journal');
    };
    await w.controller.wait('lead', {});
    expect(w.code()).toBe(0);
  });
});

describe('the deadline bounds a read in flight', () => {
  test('V-wait --timeout ends 124 at the deadline when the daemon never answers the read, and the read was handed the deadline signal', async () => {
    const deadline = new AbortController();
    let cancelled = false;
    let handed: AbortSignal | undefined;
    let code = 0;
    const err: string[] = [];
    const ports: WaitPorts = {
      events: async () => [],
      waited: async () => ({ asked: false, over: null }),
      result: async () => Promise.reject(new Error('never asked: the wait never settles')),
      // A hung daemon: the read settles only when its signal aborts, as the client's read does.
      get: async (_reference, signal) => {
        handed = signal;
        queueMicrotask(() => deadline.abort());
        return await new Promise<FerretSummary>((_resolve, reject) =>
          signal?.addEventListener('abort', () =>
            reject(Object.assign(new Error('abandoned'), { name: 'AbortError' })),
          ),
        );
      },
      markerExists: async () => false,
      startDeadline: () => ({ signal: deadline.signal, cancel: () => (cancelled = true) }),
      nowMs: () => 0,
      sleep: async () => undefined,
      transport: () => 'unresponsive',
    };
    const controller = new WaitController(
      ports,
      { success: () => undefined, error: t => err.push(t), setExitCode: c => (code = c) },
      'fy',
    );
    await controller.wait('lead', { timeout: 5 });
    expect(handed).toBe(deadline.signal);
    expect(code).toBe(124);
    expect(cancelled).toBe(true);
  });
});

describe('how an ended wait is explained', () => {
  test('a ferret that ended without its named deliverable says the deliverable never appeared', () => {
    expect(renderWaitOutcome({ kind: 'ended', state: 'stopped', marker: 'out.md' })).toBe(
      'the ferret is stopped and out.md never appeared',
    );
  });
});
