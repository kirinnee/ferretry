import { describe, expect, it } from 'bun:test';
import { DEFAULT_WARDEN_CONFIG, type WardenConfig } from '../../daemon/lib/protocol.ts';
import { EMPTY_AUTO_MOVE_MEMORY, type AutoMoveMemory } from '../../daemon/lib/auto-move.ts';
import { WardenAutoMoveService } from '../../daemon/lib/auto-move-service.ts';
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

const used = (percent: number | undefined) => ({
  usage: {
    fiveHour: percent === undefined ? {} : { usedPercent: percent, resetsAt: '2026-11-01T15:00:00.000Z' },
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
  /** How many ferrets rest on the source login. */
  readonly ferrets?: number;
}

function rig(parts: Parts = {}) {
  const others = parts.others ?? { b: 10, c: 10 };
  const allowMark = parts.allowed === false ? {} : { allowAutoMove: true as const };
  const at = new Date(NOW - (parts.targetAge ?? 0) * 1000).toISOString();
  const build = (override?: number) =>
    facts({
      runtimes: [runtime('claude-a'), ...Object.keys(others).map(name => runtime(`claude-${name}`))],
      credentials: [
        credential('claude-a-login', { ...allowMark, ...used('source' in parts ? parts.source : 96) }),
        ...Object.entries(others).map(([name, percent]) =>
          credential(`claude-${name}-login`, {
            ...allowMark,
            usage: { ...used(override ?? percent).usage, ...(parts.targetAge === undefined ? {} : { at }) },
          }),
        ),
      ],
      tools: [tool('claude', true)],
    });
  let factsReads = 0;
  const moves: { sessionId: string; agent: string; note?: string }[] = [];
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
      return 'pending';
    },
    facts: async () => {
      factsReads += 1;
      return build(parts.fillTo !== undefined && factsReads > 2 ? parts.fillTo : undefined);
    },
    launchOf: async () => ({ model: 'exact-model' }),
    ownerHold: async () => parts.hold,
    ...(parts.drivenQuiet === undefined ? {} : { drivenQuiet: parts.drivenQuiet }),
    blockingJobs: async () => parts.jobs ?? [],
    stopsJobs: () => false,
    stopJobs: async () => ({ stopped: [], survivors: [] }),
    move: async (sessionId, request) => {
      moves.push({ sessionId, agent: request.agent, ...(request.note === undefined ? {} : { note: request.note }) });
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
    journal: { record: () => undefined },
    failed: async () => undefined,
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
  return {
    sweep,
    moves,
    leads,
    proposed,
    proposedFor,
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

  it('should leave a ferret on a limit to today\u2019s rule, unchanged', async () => {
    const r = rig({ source: 100 });
    await r.sweep([view('s1', 'your-turn', 'auto', 'rate_limited')]);
    expect(r.moves[0]?.note).toContain('hit its usage limit');
  });
});
