import { describe, expect, it } from 'bun:test';
import { DEFAULT_WARDEN_CONFIG, type WardenConfig } from '../../daemon/lib/protocol.ts';
import { EMPTY_AUTO_MOVE_MEMORY, type AutoMoveMemory } from '../../daemon/lib/auto-move.ts';
import { WardenAutoMoveService } from '../../daemon/lib/auto-move-service.ts';
import { BreakPassedError, workingNearSubjects } from '../../daemon/lib/auto-move-working.ts';
import { MovePreflightRefusal } from '../../daemon/lib/move-retry.ts';
import { buildLeadReport } from '../../daemon/lib/lead-report.ts';
import type { LeadRequest } from '../../daemon/lib/lead-teller.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { credential, facts, runtime, tool } from '../support/pack.ts';

const NOW = Date.parse('2026-11-01T12:00:00.000Z');

/** `nearLimitPercent` is the Settings piece's field: until its schema is here, the rule reads it off the object it is handed. */
const config = (nearLimitPercent?: number): WardenConfig => ({
  ...DEFAULT_WARDEN_CONFIG,
  autoMove: {
    ...DEFAULT_WARDEN_CONFIG.autoMove,
    enabled: true,
    when: ['rate_limited'],
    minHeadroomPercent: 20,
    ...(nearLimitPercent === undefined ? {} : { nearLimitPercent }),
  } as WardenConfig['autoMove'],
});

const view = (
  id: string,
  turnState: 'your-turn' | 'working' = 'your-turn',
  mode: 'auto' | 'interactive' = 'auto',
  status = 'running',
): WardenSessionView =>
  ({
    config: { id, mode, agent: 'claude-a-wrapper', harness: 'claude', model: 'exact-model' },
    state: { status, turnState },
    hasLiveMonitor: true,
  }) as WardenSessionView;

/** How far the provider's stamp for the same window has moved at this read (ms): a row sets it, the rig reads it. */
const wobble = { ms: 0 };

const used = (percent: number | undefined) => ({
  usage: {
    fiveHour:
      percent === undefined
        ? {}
        : {
            usedPercent: percent,
            resetsAt: new Date(Date.parse('2026-11-01T15:00:00.000Z') + wobble.ms).toISOString(),
          },
    weekly: {},
  },
});

interface Parts {
  readonly source?: number;
  readonly others?: Record<string, number | undefined>;
  readonly allowed?: boolean;
  readonly jobs?: readonly { pid: number; command: string }[];
  readonly hold?: string;
  readonly drivenQuiet?: () => Promise<string | undefined>;
  /** How old the targets' readings are, in seconds (default: read now). */
  readonly targetAge?: number;
  /** After the first read of the facts the targets stand at this percent (they fill up between the choice and the gate). */
  readonly fillTo?: number;
  /** Only these logins are marked for automatic moves (names as in `others`, and `a` for the source). Absent: all, or none when `allowed` is false. */
  readonly markedOnly?: readonly string[];
  /** After the first read of the facts the targets' readings are this old, in seconds (they go stale between the choice and the gate). */
  readonly ageAfter?: number;
  /** The owner takes the logins out after the first read of the facts (between the choice and the gate). */
  readonly takenOut?: boolean;
  /** The break of a working ferret is over when its pane is about to go. */
  readonly breakPassed?: boolean;
  /** What Ferrets answers to the move: a refusal, or `undefined` when it makes it. */
  readonly refusal?: () => Error | undefined;
  /** The Warden's mask is broken. */
  readonly maskFails?: boolean;
  /** How many ferrets rest on the source login. */
  readonly ferrets?: number;
  /** What Logins' fresh read does to the targets: `fills` stamps them now (at their percent), `nothing` leaves them old, `throws` fails. Absent: no such port. */
  readonly refresh?: 'fills' | 'nothing' | 'throws' | 'hangs';
  /** Every target runtime stands on ONE login, the one of the first: an added login brings a runtime of its own name. */
  readonly oneLogin?: boolean;
  /** The targets are the terminal's own sign-ins (`store: host`). */
  readonly hostTargets?: boolean;
  /** How old each named target's reading is, in seconds (names as in `others`); the rest follow `targetAge`. */
  readonly ages?: Record<string, number>;
  /** Whether the nth message for a lead gets through (default: each does). */
  readonly leadHears?: (nth: number) => boolean;
}

function rig(parts: Parts = {}) {
  const others = parts.others ?? { b: 10, c: 10 };
  const allowMark = parts.allowed === false ? {} : { allowAutoMove: true as const };
  const at = new Date(NOW - (parts.targetAge ?? 0) * 1000).toISOString();
  let fresh = false;
  let factsReads = 0;
  const refreshed: (readonly string[])[] = [];
  const records: string[] = [];
  const refusals: Readonly<Record<string, unknown>>[] = [];
  const markOf = (name: string) =>
    parts.takenOut === true && factsReads > 1
      ? {}
      : parts.markedOnly === undefined
        ? allowMark
        : parts.markedOnly.includes(name)
          ? { allowAutoMove: true as const }
          : {};
  const build = (override?: number, aged = false) =>
    facts({
      runtimes: [
        runtime('claude-a'),
        ...Object.keys(others).map((name, _index, [first]) =>
          runtime(`claude-${name}`, {
            credential: {
              id: `claude-${parts.oneLogin === true ? first : name}-login`,
              store: parts.hostTargets === true ? 'host' : 'ferretry',
            },
          }),
        ),
      ],
      credentials: [
        credential('claude-a-login', { ...markOf('a'), ...used('source' in parts ? parts.source : 96) }),
        ...Object.entries(others).map(([name, percent]) =>
          credential(`claude-${name}-login`, {
            ...markOf(name),
            usage: {
              ...used(override ?? percent).usage,
              ...(aged
                ? { at: new Date(NOW - (parts.ageAfter ?? 0) * 1000).toISOString() }
                : parts.ages?.[name] !== undefined && !fresh
                  ? { at: new Date(NOW - (parts.ages[name] ?? 0) * 1000).toISOString() }
                  : parts.targetAge === undefined || fresh
                    ? {}
                    : { at }),
            },
          }),
        ),
      ],
      tools: [tool('claude', true)],
    });
  const moves: {
    sessionId: string;
    agent: string;
    note?: string;
    atBreak?: true;
    noteIfCut?: { note: string; sinceMs: number };
  }[] = [];
  const leads: LeadRequest[] = [];
  const proposed: string[] = [];
  const proposedFor = new Set<string>();
  const raised: {
    sessionId: string;
    askId: string;
    at: string;
    from: string;
    trigger: 'rate_limited' | 'budget_exceeded' | 'login_ended' | 'verdict';
  }[] = [];
  const notices: string[] = [];
  /** What the owner's list of ferrets the Warden could not move was told. */
  const listed: string[] = [];
  let tries = 0;
  const agents = new Map<string, string>(
    Array.from(
      { length: Math.max(3, parts.ferrets ?? 3) },
      (_, index) => [`s${String(index + 1)}`, 'claude-a-wrapper'] as const,
    ),
  );
  let ledger: unknown;
  const service = new WardenAutoMoveService({
    lead: async request => {
      leads.push(request);
      return parts.leadHears?.(leads.length) === false ? 'unsent' : 'pending';
    },
    facts: async () => {
      factsReads += 1;
      return build(
        parts.fillTo !== undefined && factsReads > 2 ? parts.fillTo : undefined,
        parts.ageAfter !== undefined && factsReads > 2,
      );
    },
    launchOf: async () => ({ model: 'exact-model' }),
    ownerHold: async () => parts.hold,
    ...(parts.drivenQuiet === undefined ? {} : { drivenQuiet: parts.drivenQuiet }),
    ...(parts.refresh === undefined
      ? {}
      : {
          // The kernel's clock, as a clock that has run out at once: the bound is over as soon as it is asked for.
          after: (_delayMs: number, action: () => void) => {
            if (parts.refresh === 'hangs') action();
            return () => undefined;
          },
          refreshNumbers: async (ids: readonly string[]) => {
            refreshed.push(ids);
            if (parts.refresh === 'throws') throw new Error('Logins did not answer');
            if (parts.refresh === 'hangs') await new Promise<void>(() => undefined);
            if (parts.refresh === 'fills') fresh = true;
            return [];
          },
        }),
    blockingJobs: async () => parts.jobs ?? [],
    stopsJobs: () => false,
    stopJobs: async () => ({ stopped: [], survivors: [] }),
    move: async (sessionId, request) => {
      if (parts.breakPassed === true) throw new BreakPassedError();
      tries += 1;
      const refused = parts.refusal?.();
      if (refused !== undefined) throw refused;
      moves.push({
        sessionId,
        agent: request.agent,
        ...(request.note === undefined ? {} : { note: request.note }),
        ...(request.atBreak === undefined ? {} : { atBreak: request.atBreak }),
        ...(request.noteIfCut === undefined ? {} : { noteIfCut: request.noteIfCut }),
      });
      agents.set(sessionId, request.agent);
    },
    propose: async (proposal, because) => {
      proposed.push(because);
      proposedFor.add(proposal.sessionId);
      // The owner's open question, as Asks keeps it: it stands until answered.
      raised.push({
        sessionId: proposal.sessionId,
        askId: `A${String(raised.length + 1)}`,
        at: new Date(NOW).toISOString(),
        from: proposal.from,
        trigger: proposal.trigger,
      });
      return 'raised';
    },
    resume: async () => undefined,
    agentOf: async sessionId => agents.get(sessionId),
    ledger: {
      read: async () => ledger,
      write: async memory => {
        ledger = memory;
      },
    },
    notifyOwner: async notice => {
      notices.push(notice.title);
    },
    emit: async () => undefined,
    journal: {
      record: (kind, data) => {
        records.push(kind);
        if (kind === 'fleet.warden_near_move_refused') refusals.push(data);
      },
    },
    mask: async text => {
      if (parts.maskFails === true) throw new Error('the vault is closed');
      return text.replaceAll('made-up-key', '[hidden]');
    },
    failed: async (_id, detail) => void listed.push(detail),
    approvals: async (sessionId, from, _since, askId) => {
      const rows = raised.filter(
        row => row.sessionId === sessionId && row.from === from && (askId === undefined || row.askId === askId),
      );
      const [first] = rows;
      return {
        open: rows.length,
        rejected: false,
        ...(first === undefined
          ? {}
          : { approval: { askId: first.askId, at: first.at, from: first.from, trigger: first.trigger } }),
      };
    },
  });
  const sweep = async (fleetViews: readonly WardenSessionView[], settings = config(), nowMs = NOW) =>
    await service.run({ fleet: fleetViews, config: settings, nowMs });
  /** One working ferret, tried at a break: what the round does (`auto-move-working.ts`). */
  const atBreak = async (id: string, nowMs = NOW) => {
    const [subject] = workingNearSubjects([view(id, 'working')], config(), build());
    return subject === undefined ? undefined : await service.moveWorking(subject, config(), nowMs);
  };
  return {
    sweep,
    atBreak,
    begin: async (nowMs = NOW) => await service.beginWorkingRound(nowMs),
    /** The Warden asked Logins for numbers `secondsAgo` seconds before NOW (its own once-a-minute memory). */
    askedNumbers: (secondsAgo: number) => {
      (service as unknown as { lastNumbersMs: number }).lastNumbersMs = NOW - secondsAgo * 1000;
    },
    moves,
    leads,
    proposed,
    proposedFor,
    refreshed,
    records,
    refusals,
    listed,
    tries: () => tries,
    stale: () => {
      fresh = false;
    },
    notices,
    ledger: () => (ledger ?? EMPTY_AUTO_MOVE_MEMORY) as AutoMoveMemory,
  };
}

describe('moving a ferret before its login is cut off', () => {
  it('should move an idle ferret at 96 percent to a login with room, and hand it no note', async () => {
    const r = rig();
    const result = await r.sweep([view('s1')]);
    expect(r.moves.map(move => move.agent)).toEqual(['claude-b-wrapper']);
    // Its turn is over: a first message would start one nobody asked for, so a move before the cut sends no note.
    expect(r.moves[0]?.note).toBeUndefined();
    expect([...result.moved]).toEqual(['s1']);
    expect(r.notices).toEqual([]);
  });

  it('should not move at 94, or with the setting at 100, or on a reading that is not there', async () => {
    for (const parts of [{ source: 94 }, { source: 99 }, { source: undefined }] as const) {
      const r = rig(parts);
      await r.sweep([view('s1')], parts.source === 99 ? config(100) : config());
      expect(r.moves).toEqual([]);
      expect(r.leads).toEqual([]);
    }
  });

  it('should never move a ferret in the middle of a turn', async () => {
    const r = rig();
    const result = await r.sweep([view('s1', 'working')]);
    expect(r.moves).toEqual([]);
    expect(result.actions).toEqual([]);
  });

  it('should say nothing and move nothing while a program of its own runs, or the owner holds it', async () => {
    for (const parts of [
      { jobs: [{ pid: 9, command: 'bun run dev' }] },
      { hold: 'it has an input open for the owner' },
    ]) {
      const r = rig(parts);
      const result = await r.sweep([view('s1')]);
      expect(r.moves).toEqual([]);
      expect(result.actions).toEqual([]);
      expect(r.notices).toEqual([]);
      expect(r.leads).toEqual([]);
    }
  });

  it('should ask the owner, not move, between logins that are not both marked allowed', async () => {
    const r = rig({ allowed: false });
    await r.sweep([view('s1')]);
    expect(r.moves).toEqual([]);
    // The rig keeps no open approvals, so the same request is asked again within the sweep: one sentence either way.
    expect([...new Set(r.proposed)]).toEqual(['claude-a-wrapper is at 96% of its 5-hour limit']);
  });

  it('should move a ferret the owner drives only when its screen reads quiet', async () => {
    const none = rig();
    await none.sweep([view('s1', 'your-turn', 'interactive')]);
    expect(none.moves).toEqual([]);
    const typing = rig({ drivenQuiet: async () => 'someone is typing in it' });
    await typing.sweep([view('s1', 'your-turn', 'interactive')]);
    expect(typing.moves).toEqual([]);
    const quiet = rig({ drivenQuiet: async () => undefined });
    await quiet.sweep([view('s1', 'your-turn', 'interactive')]);
    expect(quiet.moves.map(move => move.agent)).toEqual(['claude-b-wrapper']);
  });

  it('should treat a target with no fresh reading, or one itself near its limit, as no room: one line, one lead message, once', async () => {
    const r = rig({ others: { b: undefined, c: 96 } });
    const first = await r.sweep([view('s1')]);
    expect(r.moves).toEqual([]);
    expect(first.actions.map(action => action.detail)).toEqual([
      expect.stringContaining('claude-a-wrapper is at 96% of its 5-hour limit: no other login has room'),
    ]);
    expect(r.leads.length).toBe(1);
    expect(r.proposed).toEqual([]);
    expect(r.notices).toEqual([]);
    const second = await r.sweep([view('s1')], config(), NOW + 60_000);
    expect(second.actions).toEqual([]);
    expect(new Set(r.leads.map(lead => lead.causeKey)).size).toBe(1);
  });

  it('should tell the truth when the logins have room and only the marks are missing: not allowed, not "no room"', async () => {
    const r = rig({ allowed: false, others: { b: 10, c: 10 }, targetAge: 3600 });
    const first = await r.sweep([view('s1')]);
    expect(r.moves).toEqual([]);
    expect(r.proposed).toEqual([]);
    expect(first.actions.map(action => action.detail)).toEqual([
      expect.stringContaining('claude-a-wrapper is at 96% of its 5-hour limit: automatic moves are not allowed for'),
    ]);
    expect(first.actions[0]?.detail).toContain('Allow automatic moves');
    expect(first.actions[0]?.detail).not.toContain('no other login has room');
    expect(r.leads.length).toBe(1);
  });

  it('should tell the lead alone, with the true words, that a running ferret near an unmarked login is not moved: never the owner\u2019s list', async () => {
    const r = rig({ allowed: false, others: { b: 10, c: 10 }, targetAge: 3600 });
    await r.sweep([view('s1')]);
    await r.sweep([view('s1')], config(), NOW + 60_000);
    expect(r.leads.length).toBeGreaterThan(0);
    expect(r.leads.every(lead => lead.leadOnly === true)).toBe(true);
    const said = JSON.stringify(r.leads.map(lead => lead.cause));
    expect(said).toContain('automatic moves are not allowed for');
    expect(said).not.toContain('no_login');
    // The words as the lead reads them: one sentence, one full stop, no capital in the middle.
    const cause = r.leads[0]?.cause;
    expect(cause).toBeDefined();
    const report = buildLeadReport({ id: 's1', name: 'Ferret' }, cause as NonNullable<typeof cause>);
    expect(report.why).toContain('The Warden did not move it: automatic moves are not allowed for claude-');
    expect(report.why).not.toContain('..');
    expect(report.why).not.toContain(': Automatic');
    expect(new Set(r.leads.map(lead => lead.causeKey)).size).toBe(1);
    expect(r.notices).toEqual([]);
  });

  it('should tell the lead alone that a running ferret near its limit has no login to go to: never the owner\u2019s list', async () => {
    const r = rig({ others: { b: 97, c: 96 } });
    await r.sweep([view('s1')]);
    expect(r.leads.length).toBeGreaterThan(0);
    expect(r.leads.every(lead => lead.leadOnly === true)).toBe(true);
    expect(r.notices).toEqual([]);
  });

  it('should tell each lead once that the login of its ferret has nowhere to go, and ferrets with no lead once together', async () => {
    const r = rig({ others: { b: 97, c: 96 }, ferrets: 5 });
    const of = (id: string, parent?: string): WardenSessionView => {
      const one = view(id);
      return parent === undefined ? one : { ...one, config: { ...one.config, parent } };
    };
    const fleet = [of('s1'), of('s2', 'lead-1'), of('s3', 'lead-1'), of('s4', 'lead-2'), of('s5')];
    const first = await r.sweep(fleet);
    expect(r.moves).toEqual([]);
    expect(r.leads.map(lead => lead.sessionId)).toEqual(['s1', 's2', 's4']);
    expect(new Set(r.leads.map(lead => lead.causeKey)).size).toBe(3);
    expect(first.actions).toHaveLength(3);
    const second = await r.sweep(fleet, config(), NOW + 60_000);
    expect(second.actions).toEqual([]);
    expect(r.leads).toHaveLength(3);
  });

  it('should tell a lead again at the next look when nobody could reach it, and write the ferret’s own line once', async () => {
    const r = rig({ others: { b: 97, c: 96 }, leadHears: nth => nth > 1 });
    const one = view('s2');
    const fleet = [{ ...one, config: { ...one.config, parent: 'lead-1' } }];
    const actions = [];
    for (const minute of [0, 1, 2]) actions.push(...(await r.sweep(fleet, config(), NOW + minute * 60_000)).actions);
    expect(r.leads).toHaveLength(2);
    expect(actions).toHaveLength(1);
  });

  it('should still say "no room" when the logins are marked and really none has room', async () => {
    const r = rig({ others: { b: 97, c: 96 } });
    const first = await r.sweep([view('s1')]);
    expect(first.actions.map(action => action.detail)).toEqual([expect.stringContaining('no other login has room')]);
  });

  for (const [form, parts] of [
    ['no room', { others: { b: 20, c: 20 }, targetAge: 3600, refresh: 'nothing' as const }],
    ['not marked', { markedOnly: ['a'], others: { b: 20, c: 20 }, targetAge: 3600, refresh: 'nothing' as const }],
  ] as const)
    it(`should tell the lead ONE line and ask Logins once in the hour while the reset time moves by under a second (${form})`, async () => {
      const r = rig(parts);
      const wobbles = [0, 800, -700, 300, -900, 400];
      try {
        for (const [look, shift] of wobbles.entries()) {
          wobble.ms = shift;
          await r.sweep([view('s1')], config(), NOW + look * 60_000);
        }
        expect(new Set(r.leads.map(lead => lead.causeKey)).size).toBe(1);
        expect(r.refreshed.length).toBeLessThanOrEqual(1);
        // A really new window is a new line.
        wobble.ms = 2 * 60 * 60_000;
        await r.sweep([view('s1')], config(), NOW + 7 * 60_000);
        expect(new Set(r.leads.map(lead => lead.causeKey)).size).toBe(2);
      } finally {
        wobble.ms = 0;
      }
    });

  it('should name the targets that are not marked when the source is marked and they have room', async () => {
    const r = rig({ markedOnly: ['a'], others: { b: 10, c: 10 }, targetAge: 3600 });
    const first = await r.sweep([view('s1')]);
    expect(r.moves).toEqual([]);
    expect(first.actions.map(action => action.detail)).toEqual([
      expect.stringContaining('automatic moves are not allowed for claude-b-wrapper, claude-c-wrapper'),
    ]);
  });

  describe('a marked login with room comes first, also near the limit', () => {
    it('should move to the marked login when an unmarked one has MORE room: no question', async () => {
      const r = rig({ markedOnly: ['a', 'b'], others: { b: 40, c: 10 } });
      await r.sweep([view('s1')]);
      expect(r.moves.map(move => move.agent)).toEqual(['claude-b-wrapper']);
      expect(r.proposed).toEqual([]);
    });

    it('should do the same when every number is a minute old (inside the near rule, past the 30 second one) and the unmarked name comes first', async () => {
      // All weigh the same past 30 seconds, so the name used to decide: claude-b (unmarked) before claude-c (marked)
      const r = rig({ markedOnly: ['a', 'c'], others: { b: 10, c: 10 }, targetAge: 60 });
      await r.sweep([view('s1')]);
      expect(r.moves.map(move => move.agent)).toEqual(['claude-c-wrapper']);
      expect(r.proposed).toEqual([]);
    });

    it('should take the marked login with the MOST room by its near reading, not the first name, when several are marked', async () => {
      // past 30 seconds the spread weighs every login the same, so the alphabet used to decide: claude-b (40% used) before claude-c (10%)
      const r = rig({ markedOnly: ['a', 'b', 'c'], others: { b: 40, c: 10 }, targetAge: 60 });
      await r.sweep([view('s1')]);
      expect(r.moves.map(move => move.agent)).toEqual(['claude-c-wrapper']);
      expect(r.proposed).toEqual([]);
    });

    it('should ask nothing while a marked login\u2019s number is only too old because the ask is paused for the minute, an unmarked one fresh', async () => {
      const r = rig({
        markedOnly: ['a', 'b'],
        others: { b: 10, c: 10 },
        ages: { b: 3600, c: 0 },
        refresh: 'nothing',
      });
      r.askedNumbers(10);
      await r.sweep([view('s1')]);
      expect(r.moves).toEqual([]);
      expect(r.proposed).toEqual([]);
      expect(r.leads).toEqual([]);
    });

    it('should still ask ONE question when only unmarked logins have room', async () => {
      const r = rig({ markedOnly: ['a'], others: { b: 10, c: 10 } });
      await r.sweep([view('s1'), view('s2')]);
      expect(r.moves).toEqual([]);
      expect([...new Set(r.proposed)]).toEqual(['claude-a-wrapper is at 96% of its 5-hour limit']);
    });

    it('should ask nothing when the marked login took a ferret in this sweep: the next look moves the next ferret', async () => {
      const r = rig({ markedOnly: ['a', 'b'], others: { b: 10, c: 10 } });
      const first = await r.sweep([view('s1'), view('s2'), view('s3')]);
      // one ferret to the marked login; the rest wait, and an unmarked login with room does not turn the wait into a question
      expect(r.moves.map(move => move.agent)).toEqual(['claude-b-wrapper']);
      expect(r.proposed).toEqual([]);
      expect(r.leads).toEqual([]);
      expect([...first.moved].length).toBe(1);
    });
  });

  it('should move nothing when the targets’ readings go stale between the choice and the gate', async () => {
    const r = rig({ others: { b: 10, c: 10 }, ageAfter: 300 });
    const result = await r.sweep([view('s1')]);
    expect(r.moves).toEqual([]);
    expect([...result.moved]).toEqual([]);
  });

  it('should give each login one ferret in a sweep: ten ferrets pass 95 together, the rest wait for the next sweep', async () => {
    const r = rig({ others: { b: 10, c: 10 } });
    const result = await r.sweep([view('s1'), view('s2'), view('s3')]);
    expect(r.moves.map(move => move.agent).toSorted()).toEqual(['claude-b-wrapper', 'claude-c-wrapper']);
    expect([...result.moved].length).toBe(2);
    // The third finds no room left in THIS sweep, but that is a wait, not "no login has room": nobody is told.
    expect(r.leads).toEqual([]);
    expect(result.actions.filter(action => action.outcome === 'held')).toEqual([]);
  });

  it('should take a target reading 45 seconds old as a move, not a question; 91 seconds old as nothing at all', async () => {
    const fresh = rig({ targetAge: 45 });
    await fresh.sweep([view('s1')]);
    expect(fresh.moves.map(move => move.agent)).toEqual(['claude-b-wrapper']);
    expect(fresh.proposed).toEqual([]);
    const old = rig({ targetAge: 91 });
    await old.sweep([view('s1')]);
    expect(old.moves).toEqual([]);
    expect(old.proposed).toEqual([]);
  });

  it('should move nothing, and say nothing, when the target fills up between the choice and the gate', async () => {
    const r = rig({ fillTo: 99 });
    const result = await r.sweep([view('s1')]);
    expect(r.moves).toEqual([]);
    expect(result.actions).toEqual([]);
    expect(r.leads).toEqual([]);
    expect(r.notices).toEqual([]);
  });

  it('should ask the owner ONCE for a login of twelve resting ferrets, and not again for the others', async () => {
    const r = rig({ allowed: false, ferrets: 12 });
    const fleet = Array.from({ length: 12 }, (_, index) => view(`s${String(index + 1)}`));
    await r.sweep(fleet);
    await r.sweep(fleet, config(), NOW + 60_000);
    expect(r.moves).toEqual([]);
    expect([...r.proposedFor]).toEqual(['s1']);
    expect(r.proposedFor.size).toBe(1);
  });

  describe('a fresh number for the targets, asked of Logins only just before a move', () => {
    const HOUR_MS = 60 * 60_000;

    it('should ask once and then move when the targets had no number for an hour and a ferret stands at 96', async () => {
      const r = rig({ targetAge: 3600, refresh: 'fills' });
      await r.sweep([view('s1')]);
      expect(r.refreshed).toEqual([['claude-b-login', 'claude-c-login']]);
      expect(r.moves.map(move => move.agent)).toEqual(['claude-b-wrapper']);
      // Each ask is written in the journal, with ids only.
      expect(r.records).toContain('fleet.warden_move_number_read');
    });

    it('should not ask when a ferret is not near its limit, and not when the targets\u2019 numbers are fresh', async () => {
      const calm = rig({ source: 94, targetAge: 3600, refresh: 'fills' });
      await calm.sweep([view('s1')]);
      const fresh = rig({ refresh: 'fills' });
      await fresh.sweep([view('s1')]);
      const working = rig({ targetAge: 3600, refresh: 'fills' });
      await working.sweep([view('s1', 'working')]);
      expect([calm.refreshed, fresh.refreshed, working.refreshed]).toEqual([[], [], []]);
      expect(calm.moves).toEqual([]);
      expect(fresh.moves).toHaveLength(1);
    });

    it('should ask at most once a minute for the whole Warden', async () => {
      const r = rig({ targetAge: 3600, refresh: 'fills' });
      await r.sweep([view('s1'), view('s2')]);
      expect(r.refreshed).toHaveLength(1);
      r.stale();
      await r.sweep([view('s3')], config(), NOW + 30_000);
      expect(r.refreshed).toHaveLength(1);
      expect(r.moves).toHaveLength(2);
      await r.sweep([view('s3')], config(), NOW + 61_000);
      expect(r.refreshed).toHaveLength(2);
      expect(r.moves).toHaveLength(3);
    });

    it('should ask again only every hour when the numbers say none has room: ten looks are one ask', async () => {
      const r = rig({ targetAge: 3600, refresh: 'nothing' });
      for (let look = 0; look < 10; look += 1) await r.sweep([view('s1')], config(), NOW + look * 61_000);
      expect(r.refreshed).toHaveLength(1);
      expect(r.moves).toEqual([]);
      await r.sweep([view('s1')], config(), NOW + HOUR_MS + 61_000);
      expect(r.refreshed).toHaveLength(2);
    });

    it('should treat a read that fails like no number: nothing moved, nothing thrown, and no second try at once', async () => {
      const r = rig({ targetAge: 3600, refresh: 'throws' });
      await r.sweep([view('s1')]);
      await r.sweep([view('s1')], config(), NOW + 61_000);
      expect(r.refreshed).toHaveLength(1);
      expect(r.moves).toEqual([]);
    });

    it('should never name the terminal\u2019s own sign-in to the read: no move, ONE line to the lead that says why, and no question to the owner', async () => {
      const r = rig({ targetAge: 3600, refresh: 'fills', hostTargets: true, ferrets: 3 });
      await r.sweep([view('s1'), view('s2')]);
      expect(r.refreshed).toEqual([]);
      expect(r.moves).toEqual([]);
      expect(r.proposedFor.size).toBe(0);
      expect(r.leads).toHaveLength(1);
      expect(JSON.stringify(r.leads[0])).toContain('terminal');
    });

    it('should not ask the owner a question for the terminal\u2019s own sign-in either, with a number that is there: no move and ONE line to the lead', async () => {
      const r = rig({ hostTargets: true, ferrets: 2 });
      await r.sweep([view('s1'), view('s2')]);
      expect(r.moves).toEqual([]);
      expect(r.proposedFor.size).toBe(0);
      expect(r.leads).toHaveLength(1);
      expect(JSON.stringify(r.leads[0])).toContain('terminal');
    });

    it('should free the move lock after a bound when the read hangs: no number, no move, and the next ferret is not kept waiting', async () => {
      const r = rig({ targetAge: 3600, refresh: 'hangs' });
      // The read never answers; the clock's bound runs out, so the sweep ends instead of waiting for ever.
      await r.sweep([view('s1'), view('s2')]);
      expect(r.refreshed).toHaveLength(1);
      expect(r.moves).toEqual([]);
    });

    it('should not move on a number that is too old when there is no way to ask', async () => {
      const r = rig({ targetAge: 3600 });
      await r.sweep([view('s1')]);
      expect(r.moves).toEqual([]);
      expect(r.records).not.toContain('fleet.warden_move_number_read');
    });
  });

  describe('a ferret in the middle of a turn, at a break between two steps', () => {
    it('should be moved at 98 percent, told to go on and to do no step again; at 97 it is no subject', async () => {
      expect(await rig({ source: 97 }).atBreak('s1')).toBeUndefined();
      const r = rig({ source: 98 });
      expect(await r.atBreak('s1')).toMatchObject({ moved: true, action: { outcome: 'done' } });
      expect(r.moves).toMatchObject([{ sessionId: 's1', agent: 'claude-b-wrapper', atBreak: true }]);
      expect(r.moves[0]?.note).toContain('98% of its 5-hour limit');
      expect(r.moves[0]?.note).toContain('do none of them again, and go on with your task where you were');
      expect(r.ledger().sessions.s1?.moves).toHaveLength(1);
    });

    it('should count nothing, say nothing and tell nobody when the break had passed: the next one is tried', async () => {
      const r = rig({ source: 98, breakPassed: true });
      expect(await r.atBreak('s1')).toMatchObject({ moved: false, breakPassed: true });
      expect(r.ledger().sessions.s1?.moves ?? []).toEqual([]);
      expect(r.ledger().sessions.s1?.retry).toBeUndefined();
      expect([r.leads, r.notices]).toEqual([[], []]);
    });

    it('should keep every hold of a resting one: a program of its own, the owner’s hold, a screen nobody could read', async () => {
      for (const parts of [{ jobs: [{ pid: 9, command: 'bun run dev' }] }, { hold: 'it has an input open' }]) {
        const r = rig({ source: 99, ...parts });
        expect(await r.atBreak('s1')).toMatchObject({ moved: false });
        expect([r.moves, r.leads, r.notices]).toEqual([[], [], []]);
      }
    });

    it('should stay where it is when every login is full, and say so once', async () => {
      const r = rig({ source: 98, others: { b: 97, c: 85 } });
      expect((await r.atBreak('s1'))?.action?.detail).toContain('Nothing is cut yet; it carries on where it is');
      expect(await r.atBreak('s1', NOW + 15_000)).toEqual({ moved: false, memory: r.ledger() });
      expect(r.moves).toEqual([]);
      expect(r.leads).toHaveLength(1);
    });

    it('should ask the owner nothing between logins that are not both allowed: it works on', async () => {
      const r = rig({ source: 98, markedOnly: ['a'] });
      expect(await r.atBreak('s1')).toMatchObject({ moved: false });
      expect([r.moves, r.proposed]).toEqual([[], []]);
    });

    it('should neither move nor ask when a login is taken out right before the move', async () => {
      const r = rig({ source: 98, takenOut: true });
      expect(await r.atBreak('s1')).toMatchObject({ moved: false });
      expect([r.moves, r.proposed]).toEqual([[], []]);
      // The same moment of a RESTING one is a question to the owner, as ever.
      const resting = rig({ takenOut: true });
      await resting.sweep([view('s1')]);
      expect([resting.moves.length, resting.proposed.length]).toEqual([0, 1]);
    });

    it('should send one ferret to a login in a round, and none where one was sent a moment ago', async () => {
      const r = rig({ source: 98, others: { b: 10 } });
      await r.begin();
      expect(await r.atBreak('s1')).toMatchObject({ moved: true });
      expect(await r.atBreak('s2')).toMatchObject({ moved: false });
      await r.begin(NOW + 5_000);
      expect(await r.atBreak('s2', NOW + 5_000)).toMatchObject({ moved: false });
      await r.begin(NOW + 15_000);
      expect(await r.atBreak('s2', NOW + 15_000)).toMatchObject({ moved: true });
    });
  });

  it('should send one ferret to a LOGIN in a look, however many runtimes stand on it, at rest and at work', async () => {
    const resting = rig({ oneLogin: true });
    await resting.sweep([view('s1'), view('s2')]);
    expect(resting.moves.map(move => move.sessionId)).toEqual(['s1']);
    const r = rig({ source: 98, oneLogin: true });
    await r.begin();
    expect(await r.atBreak('s1')).toMatchObject({ moved: true });
    expect(await r.atBreak('s2')).toMatchObject({ moved: false });
    await r.begin(NOW + 5_000);
    expect(await r.atBreak('s2', NOW + 5_000)).toMatchObject({ moved: false });
    expect(r.moves).toHaveLength(1);
    // Two logins with a runtime each take one each.
    const two = rig();
    await two.sweep([view('s1'), view('s2')]);
    expect(two.moves).toHaveLength(2);
  });

  describe('a move before the limit that Ferrets refuses', () => {
    const PAUSE_MS = 2 * 60_000;
    const helper = (code: string) =>
      new MovePreflightRefusal({ code, reason: 'It started 1 helper that may still be running (run made-up-key).' });
    /** Both kinds: a working one at its break, a resting one at the sweep. */
    const tryIt = async (r: ReturnType<typeof rig>, how: 'at work' | 'at rest', nowMs = NOW) =>
      how === 'at work'
        ? (await r.atBreak('s1', nowMs))?.action
        : (await r.sweep([view('s1')], config(), nowMs)).actions[0];

    it('should be told to nobody while a helper of its own runs, and be made at a break once that is done', async () => {
      for (const how of ['at work', 'at rest'] as const)
        for (const code of ['refused', 'unresumable']) {
          let runs = true;
          const r = rig({ source: 98, refusal: () => (runs ? helper(code) : undefined) });
          expect(await tryIt(r, how)).toBeUndefined();
          expect([r.moves, r.notices, r.leads, r.listed, r.proposed]).toEqual([[], [], [], [], []]);
          expect(r.ledger().sessions.s1?.moves ?? []).toEqual([]);
          expect(r.refusals).toEqual([
            {
              sessionId: 's1',
              from: 'claude-a-wrapper',
              to: 'claude-b-wrapper',
              code,
              reason: 'It started 1 helper that may still be running (run [hidden]).',
            },
          ]);
          // It is not asked again at every look, and nobody hears more of it then either.
          await tryIt(r, how, NOW + 15_000);
          expect(r.tries()).toBe(1);
          runs = false;
          await r.begin(NOW + PAUSE_MS);
          expect(await tryIt(r, how, NOW + PAUSE_MS)).toMatchObject({ outcome: 'done' });
          expect([r.moves.length, r.notices, r.leads, r.listed]).toEqual([1, [], [], []]);
        }
    });

    it('should leave the wait for its jobs as it began when a look at work sees none of them and the move is refused', async () => {
      const job = { pid: 9, command: 'bun run dev' };
      const seen = { jobs: [job] as Parts['jobs'] };
      const r = rig({
        source: 100,
        refusal: () => helper('refused'),
        get jobs() {
          return seen.jobs;
        },
      });
      const atLimit = view('s1', 'your-turn', 'auto', 'rate_limited');
      await r.sweep([atLimit]);
      const wait = r.ledger().sessions.s1?.asked;
      expect(wait).toMatchObject({ at: new Date(NOW).toISOString(), from: 'claude-a-wrapper' });
      // A message is tried on the full login: the ferret is at work, and its job is not named just now.
      seen.jobs = [];
      expect(await r.atBreak('s1', NOW + 15_000)).toMatchObject({ moved: false });
      expect([r.tries(), r.ledger().sessions.s1?.asked]).toEqual([1, wait]);
      // Seen again at rest: the same wait goes on. Ended at rest: the wait is over.
      seen.jobs = [job];
      await r.sweep([atLimit], config(), NOW + 30_000);
      expect(r.ledger().sessions.s1?.asked?.at).toBe(wait?.at);
      seen.jobs = [];
      await r.sweep([atLimit], config(), NOW + 45_000);
      expect(r.ledger().sessions.s1?.asked).toBeUndefined();
    });

    describe('a look just as a message goes in: at rest, at no limit yet, and no job named', () => {
      const job = { pid: 9, command: 'bun run dev' };
      /** The wait began at NOW under a limit that ends then (`undefined`: nobody knows), and the next look found the ferret so. */
      const goingIn = async (resetAt: number | undefined) => {
        const seen = { jobs: [job] as Parts['jobs'] };
        const r = rig({
          source: 100,
          refusal: () => helper('refused'),
          get jobs() {
            return seen.jobs;
          },
        });
        const plain = view('s1', 'your-turn', 'auto', 'rate_limited');
        const atLimit =
          resetAt === undefined
            ? plain
            : ({
                ...plain,
                state: { ...plain.state, quota: { resetAt } },
              } as WardenSessionView);
        const look = async (limited: boolean, jobs: Parts['jobs'], seconds: number) => {
          seen.jobs = jobs;
          await r.sweep([limited ? atLimit : view('s1')], config(), NOW + seconds * 1000);
          return r.ledger().sessions.s1?.asked?.at;
        };
        const began = await look(true, [job], 0);
        expect(began).toBe(new Date(NOW).toISOString());
        const after = await look(false, [], 15);
        expect(r.tries()).toBe(1);
        return { look, began, after };
      };
      const HOUR = 3_600_000;

      it('should leave the wait as it began, under the same limit', async () => {
        const { look, began, after } = await goingIn(NOW + HOUR);
        expect([after, await look(true, [job], 30)]).toEqual([began, began]);
      });

      it('should end it when the ferret stays at no limit for more than three minutes', async () => {
        const { look, began } = await goingIn(NOW + HOUR);
        expect([await look(false, [], 190), await look(false, [], 200)]).toEqual([began, undefined]);
      });

      it('should end it at once, as ever, when nobody knows when the limit ends', async () => {
        const { look, after } = await goingIn(undefined);
        expect([after, await look(true, [job], 30)]).toEqual([undefined, new Date(NOW + 30_000).toISOString()]);
      });
    });

    it('should drop the wait with the move itself when the ferret is moved at a break: it was for the login it left', async () => {
      const seen = { jobs: [{ pid: 9, command: 'bun run dev' }] as Parts['jobs'] };
      const r = rig({
        source: 100,
        get jobs() {
          return seen.jobs;
        },
      });
      await r.sweep([view('s1', 'your-turn', 'auto', 'rate_limited')]);
      expect(r.ledger().sessions.s1?.asked?.from).toBe('claude-a-wrapper');
      seen.jobs = [];
      expect(await r.atBreak('s1', NOW + 15_000)).toMatchObject({ moved: true });
      expect([r.moves.length, r.ledger().sessions.s1?.asked]).toEqual([1, undefined]);
    });

    it('should be told to nobody when it is refused for good, tried again an hour later at the earliest, and speak at the limit at once', async () => {
      const r = rig({
        source: 98,
        refusal: () => new MovePreflightRefusal({ code: 'unresumable', reason: 'It cannot be resumed there.' }),
      });
      expect(await tryIt(r, 'at work')).toBeUndefined();
      await tryIt(r, 'at work', NOW + 59 * 60_000);
      expect([r.tries(), r.notices, r.leads, r.listed]).toEqual([1, [], [], []]);
      const cut = await r.sweep([view('s1', 'your-turn', 'auto', 'rate_limited')], config(), NOW + 1_000);
      expect(cut.actions).toMatchObject([{ outcome: 'failed' }]);
      expect([r.tries(), r.notices.length + r.listed.length > 0, r.leads.length]).toEqual([2, true, 1]);
    });

    it('should be told as ever when it broke after the pane was let go: the ferret may stand still', async () => {
      for (const how of ['at work', 'at rest'] as const) {
        const r = rig({
          source: 98,
          refusal: () => new MovePreflightRefusal({ code: 'refused', reason: 'no space left' }, true),
        });
        expect(await tryIt(r, how)).toMatchObject({ outcome: 'failed' });
        expect([r.refusals, r.leads.length]).toEqual([[], 1]);
      }
    });

    it('should name a refusal by its code alone when its words cannot be masked', async () => {
      const r = rig({ source: 98, maskFails: true, refusal: () => helper('refused') });
      await tryIt(r, 'at work');
      expect(r.refusals.map(row => [row.code, row.reason])).toEqual([['refused', undefined]]);
    });
  });

  it('should bring words for a ferret at rest whose turn turns out to be cut, and for no other', async () => {
    const [resting, working, limited] = [rig(), rig({ source: 98 }), rig({ source: 100 })];
    await resting.sweep([view('s1')]);
    await working.atBreak('s1');
    await limited.sweep([view('s1', 'your-turn', 'auto', 'rate_limited')]);
    expect(resting.moves[0]?.note).toBeUndefined();
    const { note, ...which } = resting.moves[0]?.noteIfCut ?? {};
    // True on both logins: a move that fails here starts it again on the one it left.
    expect(note).toContain('was moving you from claude-a-wrapper to claude-b-wrapper because');
    expect(note).toContain('go on with it where it stopped');
    // A cut of this moment, by the time of the look.
    expect(which).toEqual({ sinceMs: NOW - 60_000 });
    expect([working.moves[0]?.noteIfCut, limited.moves[0]?.noteIfCut]).toEqual([undefined, undefined]);
    expect([working.moves.length, limited.moves.length]).toEqual([1, 1]);
  });

  it('should leave a ferret on a limit to today\u2019s rule, unchanged', async () => {
    const r = rig({ source: 100 });
    await r.sweep([view('s1', 'your-turn', 'auto', 'rate_limited')]);
    expect(r.moves[0]?.note).toContain('hit its usage limit');
  });
});
