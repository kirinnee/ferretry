import { describe, expect, it } from 'bun:test';
import {
  IDLE_ALONE_MS,
  IDLE_ALONE_PER_MINUTE,
  IDLE_ALONE_RESTART_MS,
  IDLE_ALONE_WAY_UP_MS,
  type IdleAloneCandidate,
  type IdleAloneMemory,
  type IdleAloneReads,
  type ExchangeSend,
  idleAloneCandidates,
  idleAlonePush,
  parseWardenRuntimeState,
  planIdleAlone,
  seedOverdueFromIdleAlone,
  type WardenSessionView,
} from '../../daemon/lib/index.ts';
import { logEndsInError } from '../../daemon/idle-alone-port.ts';

/**
 * A ferret that works alone, whose turn is over and that never said done (brent, 24 Dec): its turn was cut off by an error of the
 * service or after a compaction, and every other check reads `your-turn` as a ferret waiting on somebody. One push, then the way up.
 */

const NOW = Date.parse('2026-12-25T02:00:00.000Z');
/** The Warden's first look: every turn counted here ended after it. */
const WATCH = NOW - 3 * 60 * 60_000;
const MINUTE = 60_000;
const iso = (ms: number): string => new Date(ms).toISOString();

const view = (
  id: string,
  over: {
    readonly parent?: string;
    readonly teammate?: string;
    readonly label?: string;
    readonly mode?: 'auto' | 'interactive';
    readonly lineage?: true;
    readonly hasDoneMarker?: boolean;
    readonly state?: Partial<WardenSessionView['state']>;
  } = {},
): WardenSessionView => ({
  config: {
    id,
    mode: over.mode ?? 'auto',
    ...(over.parent === undefined ? {} : { parent: over.parent }),
    ...(over.teammate === undefined ? {} : { teammate: over.teammate }),
    ...(over.label === undefined ? {} : { label: over.label }),
    ...(over.lineage === undefined ? {} : { wardenLineage: true }),
  },
  state: { status: 'running', startedAt: iso(NOW - 5 * 60 * MINUTE), ...over.state },
  hasLiveMonitor: true,
  ...(over.hasDoneMarker === undefined ? {} : { hasDoneMarker: over.hasDoneMarker }),
});

const lead = view('lead', { teammate: 'lizzette', state: { turnState: 'working' } });
/** Its turn ended `minutes` ago. */
const idle = (minutes: number, over: Parameters<typeof view>[1] = {}, id = 'child'): WardenSessionView =>
  view(id, {
    parent: 'lead',
    teammate: 'rebecca',
    ...over,
    state: { turnState: 'your-turn', turnStateAt: iso(NOW - minutes * MINUTE), ...over.state },
  });

const send = (from: string, at: number, over: Partial<ExchangeSend> = {}): ExchangeSend => ({
  from,
  acceptedAt: iso(at),
  fate: 'delivered',
  ...over,
});

const candidatesOf = (fleet: readonly WardenSessionView[], watchSinceMs = WATCH) =>
  idleAloneCandidates(fleet, NOW, { watchSinceMs });

/** The lead told it something 40 minutes ago; it never sent anything back. */
const quietReads = (over: Partial<IdleAloneReads> = {}): IdleAloneReads => ({
  inbox: [send('lead', NOW - 40 * MINUTE)],
  giverSends: [],
  queued: 0,
  openItems: 0,
  endedInError: false,
  ...over,
});

const plan = (
  candidates: readonly IdleAloneCandidate[],
  reads: ReadonlyMap<string, IdleAloneReads>,
  fleet: readonly WardenSessionView[],
  over: { memory?: IdleAloneMemory; overdue?: ReadonlySet<string>; mayPush?: boolean; nowMs?: number } = {},
) =>
  planIdleAlone({
    candidates,
    reads,
    fleet,
    memory: over.memory ?? {},
    overdue: over.overdue ?? new Set(),
    mayPush: over.mayPush ?? true,
    cli: 'fy',
    nowMs: over.nowMs ?? NOW,
  });

const fleetOf = (...more: WardenSessionView[]) => [lead, ...more];

describe('who is a candidate (every exclusion is quiet, the minutes are exact)', () => {
  it('is a candidate at exactly five minutes and not a minute before', () => {
    expect(candidatesOf(fleetOf(idle(5))).map(c => c.child.config.id)).toEqual(['child']);
    expect(candidatesOf(fleetOf(idle(4.98)))).toEqual([]);
    expect(IDLE_ALONE_MS).toBe(5 * MINUTE);
  });

  const quiet: readonly (readonly [string, WardenSessionView])[] = [
    ['a ferret Kirin drives (interactive)', idle(30, { mode: 'interactive' })],
    ['a ferret at its usage limit', idle(30, { state: { status: 'rate_limited' } })],
    ['a ferret that is working', idle(30, { state: { turnState: 'working' } })],
    ['a ferret parked on a question', idle(30, { state: { turnState: 'needs-input' } })],
    ['a declared wait', idle(30, { state: { waiting: { reason: 'a review' } as never } })],
    ['declared long work', idle(30, { state: { working: { until: iso(NOW + 60 * MINUTE) } as never } })],
    ['a done marker', idle(30, { hasDoneMarker: true })],
    ['a login whose quota resets later', idle(30, { state: { quota: { resetAt: NOW + 60 * MINUTE } } })],
    ['a ferret of the Warden\u2019s own line', idle(30, { lineage: true })],
    [
      'a program that ran two minutes ago',
      idle(30, { state: { lastRealChildAt: iso(NOW - 2 * MINUTE), subprocessSince: iso(NOW - 9 * MINUTE) } }),
    ],
  ];
  for (const [what, ferret] of quiet)
    it(`${what} is not a candidate`, () => {
      expect(candidatesOf(fleetOf(ferret))).toEqual([]);
    });

  it('a ferret that still has a living helper is not a candidate (it waits for it)', () => {
    const helper = view('helper', { parent: 'child', state: { turnState: 'working' } });
    expect(candidatesOf(fleetOf(idle(30), helper))).toEqual([]);
    const finished = view('helper', { parent: 'child', state: { status: 'completed' as never } });
    expect(candidatesOf(fleetOf(idle(30), finished)).map(c => c.child.config.id)).toEqual(['child']);
  });

  it('names its lead when the lead is alive, and none when the lead has finished', () => {
    expect(candidatesOf(fleetOf(idle(30)))[0]?.lead?.config.id).toBe('lead');
    const gone = view('lead', { state: { status: 'completed' as never } });
    expect(candidatesOf([gone, idle(30)])[0]?.lead).toBeUndefined();
  });
});

describe('no storm at an update', () => {
  it('a turn that ended before the Warden\u2019s first look is the resting fleet\u2019s: nobody is a candidate', () => {
    expect(candidatesOf(fleetOf(idle(30)), NOW - 10 * MINUTE)).toEqual([]);
  });

  it('a ferret a restart brought back counts only fifteen minutes after the restart', () => {
    const watch = NOW - 60 * MINUTE;
    // It was started again a minute after the first look, and its turn (an old one, replayed) ended before it.
    const back = fleetOf(
      idle(300, { state: { startedAt: iso(watch + MINUTE), turnStateAt: iso(watch - 20 * MINUTE) } }),
    );
    const at = (minutesAfterStart: number) =>
      idleAloneCandidates(back, watch + MINUTE + minutesAfterStart * MINUTE, { watchSinceMs: watch }).length;
    expect(at(14.9)).toBe(0);
    expect(at(15)).toBe(1);
    expect(IDLE_ALONE_RESTART_MS).toBe(15 * MINUTE);
  });

  it('at most three pushes a minute, however many ferrets are due', () => {
    const many = Array.from({ length: 6 }, (_, i) => idle(30, {}, `child-${String(i)}`));
    const fleet = fleetOf(...many);
    const candidates = candidatesOf(fleet);
    const reads = new Map(many.map(c => [c.config.id, quietReads()] as const));
    expect(plan(candidates, reads, fleet).acts.filter(a => a.kind === 'push')).toHaveLength(IDLE_ALONE_PER_MINUTE);
  });
});

describe('step 1: one push, and only for the silence that matters', () => {
  const fleet = fleetOf(idle(30));
  const candidates = candidatesOf(fleet);
  const one = (reads: IdleAloneReads) => plan(candidates, new Map([['child', reads]]), fleet);

  it('pushes once, with the way out in its own words', () => {
    const result = one(quietReads());
    expect(result.acts).toHaveLength(1);
    const act = result.acts[0];
    expect(act?.kind).toBe('push');
    if (act?.kind === 'push') {
      expect(act.message).toContain('signal done');
      expect(act.message).toContain('signal waiting');
      expect(act.message).not.toContain('cut off');
    }
  });

  it('says the error when the last turn was cut off by one', () => {
    expect(idleAlonePush('fy', true)).toContain('Your last turn was cut off by an error of the service.');
    expect(idleAlonePush('fy', false)).not.toContain('error');
  });

  it('an open question, an open agenda item or a message on its way keep it quiet', () => {
    expect(one(quietReads({ openItems: 1 })).acts).toEqual([]);
    expect(one(quietReads({ queued: 1 })).acts).toEqual([]);
  });

  it('a ferret that ANSWERED its lead since the last input is quiet: the ordinary rest of a helper', () => {
    const answered = quietReads({ giverSends: [send('child', NOW - 35 * MINUTE)] });
    expect(one(answered).acts).toEqual([]);
  });

  it('an answer sent BEFORE the last input is no answer to it', () => {
    const old = quietReads({ giverSends: [send('child', NOW - 90 * MINUTE)] });
    expect(one(old).acts).toHaveLength(1);
  });

  it('a turn that ended in an ERROR is pushed even though it had answered before', () => {
    const answered = quietReads({ giverSends: [send('child', NOW - 35 * MINUTE)], endedInError: true });
    const act = one(answered).acts[0];
    expect(act?.kind === 'push' && act.message.includes('cut off by an error')).toBe(true);
  });

  it('nobody to ask whether it answered (no lead left, an input from a person): quiet unless an error', () => {
    const gone = view('lead', { state: { status: 'completed' as never } });
    const alone = [gone, idle(30)];
    const cands = candidatesOf(alone);
    const reads = quietReads({ giverSends: undefined, inbox: [send('owner', NOW - 40 * MINUTE)] });
    const { giverSends: _giver, ...noGiver } = reads;
    expect(plan(cands, new Map([['child', noGiver]]), alone).acts).toEqual([]);
    expect(plan(cands, new Map([['child', { ...noGiver, endedInError: true }]]), alone).acts).toHaveLength(1);
  });

  it('a ferret whose reads could not be made proves nothing: no act', () => {
    expect(plan(candidates, new Map(), fleet).acts).toEqual([]);
  });

  it('off (the owner does not let the Warden nudge alone): no push', () => {
    expect(plan(candidates, new Map([['child', quietReads()]]), fleet, { mayPush: false }).acts).toEqual([]);
  });
});

describe('no circle: the episode is the last thing SOMEBODY ELSE told it', () => {
  const fleet = fleetOf(idle(30));
  const candidates = candidatesOf(fleet);
  const inputAt = NOW - 40 * MINUTE;
  const episode = `child|${iso(inputAt)}`;
  const pushedAt = NOW - 2 * MINUTE;
  const pushed: IdleAloneMemory = { child: { episode, pushedAt: iso(pushedAt) } };

  it('after our push nothing new is said, sweep after sweep, until somebody else tells it something', () => {
    const reads = new Map([['child', quietReads({ inbox: [send('lead', inputAt), send('warden', pushedAt)] })]]);
    for (const minutes of [1, 4, 9]) {
      const later = plan(candidates, reads, fleet, { memory: pushed, nowMs: pushedAt + minutes * MINUTE });
      expect(later.acts).toEqual([]);
      expect(later.memory.child?.pushedAt).toBe(iso(pushedAt));
    }
  });

  it('our own send in the ledger, even when it names no sender we know, is no input', () => {
    const reads = new Map([
      ['child', quietReads({ inbox: [send('somebody', inputAt), send('unknown-sender', pushedAt + 10_000)] })],
    ]);
    expect(plan(candidates, reads, fleet, { memory: pushed }).acts).toEqual([]);
    expect(plan(candidates, reads, fleet, { memory: pushed }).memory.child?.episode).toBe(episode);
  });

  it('a new input from its lead, a person or a program is a new episode: it may be pushed again', () => {
    const newer = NOW - 20 * MINUTE;
    const reads = new Map([['child', quietReads({ inbox: [send('lead', inputAt), send('lead', newer)] })]]);
    const result = plan(candidates, reads, fleet, { memory: pushed });
    expect(result.acts).toHaveLength(1);
    expect(result.acts[0]?.kind === 'push' && result.acts[0].episode).toBe(`child|${iso(newer)}`);
  });

  it('a memory of a ferret that no longer lives is let go', () => {
    const result = plan([], new Map(), [lead], { memory: pushed });
    expect(result.memory).toEqual({});
  });
});

describe('step 2: the way up, only when the push woke nothing', () => {
  const inputAt = NOW - 40 * MINUTE;
  const episode = `child|${iso(inputAt)}`;
  const pushedAt = NOW - 11 * MINUTE;
  const pushed: IdleAloneMemory = { child: { episode, pushedAt: iso(pushedAt) } };
  const reads = new Map([['child', quietReads({ inbox: [send('lead', inputAt)] })]]);

  it('goes up to its lead ten minutes after the push, exactly, and once', () => {
    const fleet = fleetOf(idle(30));
    const candidates = candidatesOf(fleet);
    expect(plan(candidates, reads, fleet, { memory: pushed, nowMs: pushedAt + IDLE_ALONE_WAY_UP_MS - 1 }).acts).toEqual(
      [],
    );
    const up = plan(candidates, reads, fleet, { memory: pushed, nowMs: pushedAt + IDLE_ALONE_WAY_UP_MS });
    expect(up.acts).toHaveLength(1);
    const act = up.acts[0];
    expect(act?.kind).toBe('wayUp');
    if (act?.kind === 'wayUp') {
      expect(act.lead).toBe('lead');
      expect(act.canDo).toHaveLength(3);
      expect(act.sentence).toContain('never said done');
    }
    const told: IdleAloneMemory = { child: { ...pushed.child!, wayUpAt: iso(NOW) } };
    expect(plan(candidates, reads, fleet, { memory: told }).acts).toEqual([]);
  });

  it('is not taken when the push woke it (its turn ended again after the push): that ends the episode, no step 2', () => {
    const woke = fleetOf(idle(8));
    const result = plan(candidatesOf(woke, WATCH), reads, woke, { memory: pushed });
    expect(result.acts).toEqual([]);
    expect(result.memory.child?.closedAt).toBeDefined();
    const again = plan(candidatesOf(woke, WATCH), reads, woke, { memory: result.memory, nowMs: NOW + 30 * MINUTE });
    expect(again.acts).toEqual([]);
    // A ferret that ended its turn again only a minute after the push is no candidate yet: the memory stays, it is not forgotten.
    const soon = fleetOf(idle(1));
    expect(plan(candidatesOf(soon, WATCH), reads, soon, { memory: pushed }).memory.child?.pushedAt).toBeDefined();
  });

  it('real work after the push (a command ran) ends the episode: if it stops again it is a new one', () => {
    const worked = fleetOf(idle(8, { state: { lastRealChildAt: iso(NOW - 10.5 * MINUTE) } }));
    const result = plan(candidatesOf(worked, WATCH), reads, worked, { memory: pushed });
    expect(result.acts.map(a => a.kind)).toEqual(['push']);
  });

  it('is taken when the push woke it into an error again', () => {
    const woke = fleetOf(idle(8));
    const errored = new Map([['child', quietReads({ inbox: [send('lead', inputAt)], endedInError: true })]]);
    const result = plan(candidatesOf(woke, WATCH), errored, woke, { memory: pushed });
    expect(result.acts.map(a => a.kind)).toEqual(['wayUp']);
  });

  it('is left to report_overdue when that rule already tells the lead of the same silence', () => {
    const fleet = fleetOf(idle(30));
    const result = plan(candidatesOf(fleet), reads, fleet, { memory: pushed, overdue: new Set(['child']) });
    expect(result.acts).toEqual([]);
  });

  it('a ferret with no lead left is a ROW of the one "Stuck work" item, not an act', () => {
    const gone = view('lead', { state: { status: 'completed' as never } });
    const fleet = [gone, idle(150)];
    const result = plan(candidatesOf(fleet), reads, fleet, { memory: pushed });
    expect(result.acts).toEqual([]);
    expect(result.rows).toHaveLength(1);
    const row = result.rows[0];
    expect(row?.key).toBe('idle:child');
    expect(row?.since).toBe(iso(NOW - 150 * MINUTE));
    expect(row?.line).toBe(
      'The ferret :rebecca stopped without saying done: its last turn ended 2 hours ago and it did not answer when asked.',
    );
    expect(row?.line).not.toContain('child');
  });

  it('a row leaves the item when the ferret is no longer stuck (an input arrives, or it works)', () => {
    const gone = view('lead', { state: { status: 'completed' as never } });
    const fleet = [gone, idle(150)];
    const fresh = new Map([['child', quietReads({ inbox: [send('owner', NOW - 5 * MINUTE)] })]]);
    expect(plan(candidatesOf(fleet), fresh, fleet, { memory: pushed }).rows).toEqual([]);
    const working = [gone, idle(150, { state: { turnState: 'working' } })];
    expect(plan(candidatesOf(working), reads, working, { memory: pushed }).rows).toEqual([]);
  });
});

describe('report_overdue does not push the same silence a second time', () => {
  it('writes our push into its memory as the nudge of the parent\u2019s last message', () => {
    const state = { idleAlone: { child: { episode: 'child|x', pushedAt: iso(NOW - 10 * MINUTE) } } };
    const seeded = seedOverdueFromIdleAlone(state, new Map([['child', { asked: { at: iso(NOW - 40 * MINUTE) } }]]));
    expect(seeded.overdue?.child).toEqual({ asked: iso(NOW - 40 * MINUTE), nudgedAt: iso(NOW - 10 * MINUTE) });
    // Nothing to write when the parent asked nothing, or when it was already nudged for that message.
    expect(seedOverdueFromIdleAlone(state, new Map())).toBe(state);
    expect(seedOverdueFromIdleAlone(seeded, new Map([['child', { asked: { at: iso(NOW - 40 * MINUTE) } }]]))).toBe(
      seeded,
    );
  });
});

describe('the error words', () => {
  const log = (...lines: string[]): string => lines.join('\n');
  it('a log whose newest record past the bookkeeping is an error says so', () => {
    expect(
      logEndsInError(
        log(
          '[10:00:00] assistant/message: working',
          '[10:00:05] system/error: overloaded: try again',
          '[10:00:05] system/usage: in=1 out=1',
          '[10:00:05] system/turn: ended',
        ),
      ),
    ).toBe(true);
  });
  it('a later message means the turn went on', () => {
    expect(logEndsInError(log('[10:00:05] system/error: overloaded: x', '[10:01:00] user/message: go on'))).toBe(false);
    expect(logEndsInError(log('[10:00:05] assistant/message: all done'))).toBe(false);
  });
  it('a log with nothing in it, or nothing but bookkeeping, is no error', () => {
    expect(logEndsInError('')).toBe(false);
    expect(logEndsInError('[10:00:05] system/usage: in=1 out=1')).toBe(false);
  });
  it('words of an error that sit in a message body are not an error record', () => {
    expect(logEndsInError(log('[10:00:05] assistant/message: it said system/error: boom'))).toBe(false);
  });
});

describe('the memory is an optional field of the Warden\u2019s state document', () => {
  it('a document written before it (no idleAlone) reads, and the rest of it is kept', () => {
    const state = parseWardenRuntimeState({ lastSweepAt: iso(NOW), overdue: { child: { asked: iso(NOW) } } });
    expect(state.idleAlone).toBeUndefined();
    expect(state.lastSweepAt).toBe(iso(NOW));
    expect(state.overdue?.child?.asked).toBe(iso(NOW));
  });

  it('a damaged idleAlone is let go alone: the other sections are read, and the worst case is one more push', () => {
    const state = parseWardenRuntimeState({
      lastSweepAt: iso(NOW),
      overdue: { child: { asked: iso(NOW) } },
      idleAlone: { child: { episode: 7, pushedAt: 'not a time' } },
    });
    expect(state.idleAlone).toBeUndefined();
    expect(state.lastSweepAt).toBe(iso(NOW));
    expect(state.overdue?.child?.asked).toBe(iso(NOW));
  });

  it('a good one comes back whole', () => {
    const memory = { child: { episode: 'child|x', pushedAt: iso(NOW), wayUpAt: iso(NOW) } };
    expect(parseWardenRuntimeState({ idleAlone: memory }).idleAlone).toEqual(memory);
  });
});
