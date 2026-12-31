import { describe, it } from 'bun:test';
import should from 'should';
import { DEFAULT_WARDEN_AUTO_MOVE } from '../../contract/wire.ts';
import { dialogLearnService } from '../../daemon/dialog-learn.ts';
import { DEFAULT_WARDEN_CONFIG, type WardenConfig } from '../../daemon/lib/protocol.ts';
import type { FleetCredentialView } from '../../daemon/lib/foreign.ts';
import {
  type AutoMoveMemory,
  chooseFailoverTarget,
  chooseMoveTarget,
  EMPTY_AUTO_MOVE_MEMORY,
  endKey,
  type LoginEndRecord,
  pickSpread,
  providerOf,
  recordMove,
  withLoginYes,
} from '../../daemon/lib/auto-move.ts';
import { WardenAutoMoveService } from '../../daemon/lib/auto-move-service.ts';
import { type MoveProposal, proposalKey } from '../../daemon/lib/move-proposal.ts';
import { ownerFacingDialog, watchableDialogs } from '../../daemon/login-ended-dialog.ts';
import { ownerHoldReason } from '../../daemon/lib/owner-hold.ts';
import {
  DialogLearnRefused,
  WardenDialogWatch,
  type DialogNotice,
  type WardenFleetSession,
} from '../../daemon/lib/index.ts';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { statusOf } from '../../daemon/fleet.ts';
import type { FerretSummary } from '@ferretry/core-ferrets/contract';
import { classifyEnd } from '../../daemon/lib/revive.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { credential, facts, runtime, tool } from '../support/pack.ts';
import type { ApprovedWaitsFile } from '../../contract/approved-waits.ts';
import { yesOverOlderNo } from '../../daemon/lib/auto-move-memory.ts';

const NOW = Date.parse('2026-12-08T20:00:00.000Z');
const DAY = 24 * 60 * 60_000;
const ENDED = { signIn: 3, reason: 'time_limit', since: '2026-12-08T13:17:00.000Z' };

const config = (when: WardenConfig['autoMove']['when'] = ['login_ended'], targets: string[] = []): WardenConfig => ({
  ...DEFAULT_WARDEN_CONFIG,
  enabled: true,
  mayActAlone: { ...DEFAULT_WARDEN_CONFIG.mayActAlone, resume: true },
  autoMove: { ...DEFAULT_WARDEN_CONFIG.autoMove, enabled: true, when, targets, minHeadroomPercent: 20 },
});

const ferret = (
  id: string,
  agent: string,
  mode: 'auto' | 'interactive' = 'auto',
  status = 'running',
): WardenSessionView =>
  ({
    config: { id, mode, agent, harness: 'claude', model: 'exact-model' },
    state: { status },
    hasLiveMonitor: true,
  }) as WardenSessionView;

/** One approval of Asks as the rig can keep it: who it is about, its raise key and time, and the owner's No when there is one. */
interface ApprovalRow {
  readonly sessionId: string;
  readonly from: string;
  readonly askId: string;
  readonly raiseKey: string;
  readonly at: string;
  readonly trigger: 'login_ended' | 'rate_limited';
  rejected?: true;
  rejectedAt?: string;
  /** The owner's Yes was taken and the ask is closed (a Yes that waits for jobs). */
  answered?: true;
}

/** What Asks says of one ferret's approvals on one login: the rows the rig keeps, the way `approvals` answers (the exact row when an id is named). */
const viewOfRows = (rows: readonly ApprovalRow[], id: string, from: string, askId?: string) => {
  const mine = rows.filter(row => row.sessionId === id && row.from === from);
  const picked =
    askId === undefined
      ? (mine.filter(row => row.rejected === true).at(-1) ?? mine.at(-1))
      : mine.find(row => row.askId === askId);
  const { sessionId: _own, ...approval } = picked ?? ({} as ApprovalRow);
  if (askId !== undefined && picked?.answered === true)
    return { open: 0, rejected: false, answeredYes: { askId, raiseKey: picked.raiseKey, at: picked.at } };
  return {
    open:
      askId === undefined
        ? mine.filter(row => row.rejected !== true).length
        : picked !== undefined && picked.rejected !== true
          ? 1
          : 0,
    rejected: askId === undefined ? mine.some(row => row.rejected === true) : picked?.rejected === true,
    ...(picked === undefined ? {} : { approval }),
  };
};

/** A login row with the self-renewing fields. */
const login = (id: string, overrides: Partial<FleetCredentialView> = {}) => credential(id, overrides);
const measured = (usedPercent: number): Partial<FleetCredentialView> => ({
  usage: { fiveHour: { usedPercent }, weekly: { usedPercent } },
});

/** claude-4 (ended), two subscriptions, a 1-year token login, and a fourth login. */
const world = (parts: { dead?: Partial<FleetCredentialView>; extra?: readonly FleetCredentialView[] } = {}) =>
  facts({
    now: new Date(NOW).toISOString(),
    runtimes: [
      runtime('claude-4'),
      runtime('claude-2'),
      runtime('claude-3'),
      runtime('claude-token', { credential: { id: 'claude-token-login', store: 'environment' } }),
      runtime('claude-work'),
    ],
    credentials: [
      login('claude-4-login', { ended: ENDED, ...parts.dead }),
      login('claude-2-login', measured(20)),
      login('claude-3-login', measured(20)),
      login('claude-token-login', { store: 'environment', provider: 'anthropic' }),
      login('claude-work-login'),
      ...(parts.extra ?? []),
    ],
    tools: [tool('claude', true)],
  });

interface Rig {
  readonly service: WardenAutoMoveService;
  readonly moves: { sessionId: string; agent: string }[];
  /** The approvals the Warden asked for, as the moves they would make. */
  readonly proposed: { sessionId: string; agent: string; proposal: MoveProposal }[];
  readonly resumed: string[];
  /** The words each was resumed with. */
  readonly resumeWords: string[];
  readonly notices: { sessionId: string; trigger: string; title: string }[];
  readonly leads: { causeKey: string; leadOnly?: true }[];
  readonly agents: Map<string, string>;
  /** The raise keys of the questions the Warden closed itself. */
  readonly withdrawn: string[];
  ledger: unknown;
}

function rig(
  fleetFacts: ReturnType<typeof world>,
  agents: Readonly<Record<string, string>>,
  options: {
    ledger?: unknown;
    move?: (rig: Rig) => void | Promise<void>;
    ownerHold?: (sessionId: string) => Promise<string | undefined>;
    jobs?: readonly { pid: number; command: string }[];
    resume?: (sessionId: string) => Promise<void>;
    propose?: () => 'raised' | { readonly refused: string };
    agentOf?: (sessionId: string) => Promise<string | undefined>;
    journal?: (kind: string, data: unknown) => void;
    facts?: () => ReturnType<typeof world>;
    /** The call that asks Logins for a fresh number of these logins. Left out: the port is absent. */
    refresh?: (loginIds: readonly string[]) => Promise<void> | void;
    /** The owner said No to the question about this source login (the approval is answered and rejected). */
    rejected?: boolean;
    /** The questions that stand open from before (a restart): copied into the new rig. */
    standing?: Rig['proposed'];
    /** Asks cannot be read (every read of the approvals throws), or the closing of a question fails. */
    approvalsThrow?: boolean;
    withdrawThrow?: boolean;
    /** Asks as a list of rows (a new question adds one, the owner's No is set on it): the approvals are read from it, not made up. */
    rows?: ApprovalRow[];
    /** The time a new row is raised at. */
    rowAt?: () => number;
    /** The file of the owner's Yes that wait for jobs (one object shared by the looks of a story), and the jobs each ferret has. */
    waitsFile?: { current: ApprovedWaitsFile };
    jobsOf?: (sessionId: string) => readonly { pid: number; command: string }[];
  } = {},
): Rig {
  const state: Rig = {
    service: undefined as unknown as WardenAutoMoveService,
    moves: [],
    proposed: [],
    resumed: [],
    resumeWords: [],
    notices: [],
    leads: [],
    agents: new Map(Object.entries(agents)),
    withdrawn: [],
    ledger: options.ledger,
  };
  state.proposed.push(...(options.standing ?? []));
  const service = new WardenAutoMoveService({
    approvals: async (id, from, _since, askId) => {
      if (options.approvalsThrow === true) throw new Error('asks unreadable');
      if (options.rows !== undefined) return viewOfRows(options.rows, id, from, askId);
      const proposed = state.proposed.find(entry => entry.sessionId === id && entry.proposal.from === from);
      const row =
        proposed === undefined
          ? undefined
          : {
              at: new Date(NOW).toISOString(),
              askId: 'A1',
              from,
              trigger: proposed.proposal.trigger,
              // Asks says so on the row itself: who rejected it and when.
              ...(options.rejected === true
                ? { rejected: true as const, rejectedAt: new Date(NOW + 30_000).toISOString() }
                : {}),
            };
      return {
        open: row === undefined || options.rejected === true ? 0 : 1,
        rejected: row !== undefined && options.rejected === true,
        ...(row === undefined || (askId !== undefined && askId !== row.askId) ? {} : { approval: row }),
      };
    },
    facts: async () => options.facts?.() ?? fleetFacts,
    ...(options.refresh === undefined
      ? {}
      : {
          refreshNumbers: async (loginIds: readonly string[]) => {
            await options.refresh?.(loginIds);
          },
        }),
    lead: async request => {
      state.leads.push({
        causeKey: request.causeKey,
        ...(request.leadOnly === true ? { leadOnly: true as const } : {}),
      });
      return 'pending';
    },
    ownerHold: async sessionId => await options.ownerHold?.(sessionId),
    blockingJobs: async sessionId => (options.jobsOf?.(sessionId) ?? options.jobs ?? []) as never,
    ...(options.waitsFile === undefined
      ? {}
      : {
          waits: {
            read: async () => (options.waitsFile as { current: ApprovedWaitsFile }).current,
            update: async (change: (file: ApprovedWaitsFile) => ApprovedWaitsFile) => {
              const holder = options.waitsFile as { current: ApprovedWaitsFile };
              holder.current = change(holder.current);
              return holder.current;
            },
          },
        }),
    stopJobs: async () => ({ stopped: [], survivors: [] }),
    move: async (sessionId, request) => {
      await options.move?.(state);
      state.moves.push({ sessionId, agent: request.agent });
      state.agents.set(sessionId, request.agent);
    },
    propose: async proposal => {
      state.proposed.push({ sessionId: proposal.sessionId, agent: proposal.to, proposal });
      options.rows?.push({
        sessionId: proposal.sessionId,
        from: proposal.from,
        askId: `A${String((options.rows?.length ?? 0) + 1)}`,
        raiseKey: proposalKey(proposal) ?? '',
        at: new Date(options.rowAt?.() ?? NOW).toISOString(),
        trigger: 'login_ended',
      });
      return options.propose?.() ?? 'raised';
    },
    resume: async (sessionId, message) => {
      await options.resume?.(sessionId);
      state.resumeWords.push(message);
      state.resumed.push(sessionId);
    },
    withdraw: async (sessionId, from) => {
      if (options.withdrawThrow === true) throw new Error('asks closed nothing');
      state.withdrawn.push(`${sessionId}|${from}`);
    },
    launchOf: async () => ({ model: 'exact-model' }),
    agentOf: async sessionId => (options.agentOf ? await options.agentOf(sessionId) : state.agents.get(sessionId)),
    ledger: {
      read: async () => state.ledger,
      write: async memory => {
        state.ledger = memory;
      },
    },
    notifyOwner: async notice => {
      state.notices.push({ sessionId: notice.sessionId, trigger: notice.trigger, title: notice.title });
    },
    emit: async () => undefined,
    journal: { record: (kind: string, data: unknown) => options.journal?.(kind, data) },
  });
  return Object.assign(state, { service });
}

const ids = (count: number, prefix = 'f'): string[] => Array.from({ length: count }, (_, index) => `${prefix}${index}`);
const onDead = (names: readonly string[], agent = 'claude-4-wrapper') =>
  Object.fromEntries(names.map(name => [name, agent]));
const tally = (moves: readonly { agent: string }[]): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const move of moves) counts[move.agent] = (counts[move.agent] ?? 0) + 1;
  return counts;
};
const ends = (rig: Rig): Record<string, LoginEndRecord> => (rig.ledger as AutoMoveMemory).ends ?? {};

describe('no label decides where a ferret may go', () => {
  const source = { agent: 'claude-a-wrapper', harness: 'claude' as const, model: 'exact-model' };
  const input = (targets: string[] = []) => ({
    source,
    facts: facts({
      runtimes: [runtime('claude-a'), runtime('claude-b')],
      credentials: [login('claude-a-login'), login('claude-b-login')],
      tools: [tool('claude', true)],
    }),
    targets,
    minHeadroomPercent: 0,
  });

  it('should take any ready login of the same harness as a target, named or not', () => {
    // Act
    const any = chooseMoveTarget(input());
    const named = chooseMoveTarget(input(['claude-b']));
    const verdict = chooseFailoverTarget({ ...input(), named: 'claude-b' });

    // Assert
    for (const choice of [any, named, verdict]) should(choice.kind).equal('chosen');
  });
});

describe('providerOf', () => {
  it('should read the login’s declared provider, so a token login is a normal target for a Claude ferret', () => {
    // Arrange
    const token = runtime('claude-token', { credential: { id: 'claude-token-login', store: 'environment' } });
    const undeclared = facts({ credentials: [login('claude-token-login', { store: 'environment' })] });
    const declared = facts({
      credentials: [login('claude-token-login', { store: 'environment', provider: 'anthropic' })],
    });

    // Act + Assert
    should(providerOf(token, undeclared)).equal('login:claude-token-login');
    should(providerOf(token, declared)).equal('anthropic');
    should(providerOf(runtime('claude-a'), declared)).equal('anthropic');
  });
});

describe('login_ended moves', () => {
  it('should PROPOSE moving 5 ferrets off an ended login as ONE question, move none, and tell the owner nothing per ferret', async () => {
    // Arrange
    const names = ids(5);
    const fleet = names.map(name => ferret(name, 'claude-4-wrapper'));
    const r = rig(world(), onDead(names));

    // Act
    const result = await r.service.run({ fleet, config: config(), nowMs: NOW });

    // Assert
    should(r.moves).deepEqual([]);
    should(r.proposed).have.length(1);
    should(r.proposed.every(entry => entry.proposal.trigger === 'login_ended')).be.true();
    should(result.moved.size).equal(0);
    should(r.notices).deepEqual([]);
  });

  /** The ended world with these logins marked, the two targets' numbers `ageMs` old until Logins has been asked, and the ask counted. */
  const asking = (
    markedIds: readonly string[],
    ageMs: number,
    names: readonly string[],
    extra: readonly FleetCredentialView[] = [],
  ) => {
    const base = world({ extra });
    let read = false;
    const asked: (readonly string[])[] = [];
    const r = rig(base, onDead(names), {
      facts: () =>
        ({
          ...base,
          credentials: base.credentials.map(each =>
            markedIds.includes(each.id)
              ? {
                  ...each,
                  allowAutoMove: true as const,
                  ...(each.id === 'claude-4-login'
                    ? {}
                    : { usage: { ...measured(20).usage, at: new Date(NOW - (read ? 0 : ageMs)).toISOString() } }),
                }
              : each,
          ),
        }) as ReturnType<typeof world>,
      refresh: ids => {
        asked.push(ids);
        read = true;
      },
    });
    return { r, asked };
  };
  /** The ended login and the two marked targets only: the other two logins of the world have no reading and would be a question of their own. */
  const trioOf = (base: ReturnType<typeof world>): ReturnType<typeof world> =>
    ({
      ...base,
      runtimes: base.runtimes.filter(each => three.includes(each.credential.id)),
      credentials: base.credentials.filter(each => three.includes(each.id)),
    }) as ReturnType<typeof world>;
  const fleetOf = (names: readonly string[]) => names.map(name => ferret(name, 'claude-4-wrapper'));
  const three = ['claude-4-login', 'claude-2-login', 'claude-3-login'];

  it('should ask for a fresh number of the marked targets first, so a marked pair is moved to and never asked about', async () => {
    const { r, asked } = asking(three, 5 * 60_000, ['f0']);
    await r.service.run({ fleet: fleetOf(['f0']), config: config(), nowMs: NOW });
    should(asked).have.length(1);
    should(asked[0]).deepEqual(['claude-2-login', 'claude-3-login']);
    should(r.proposed).have.length(0);
    should(r.moves).have.length(1);
  });

  it('should read the terminal’s own sign-in NEVER on the ended branch, also when it is the only target', async () => {
    const asked: (readonly string[])[] = [];
    const base = facts({
      now: new Date(NOW).toISOString(),
      runtimes: [
        runtime('claude-4'),
        runtime('claude-host', { credential: { id: 'claude-host-login', store: 'host' } }),
      ],
      credentials: [
        login('claude-4-login', { ended: ENDED, allowAutoMove: true }),
        login('claude-host-login', {
          store: 'host',
          allowAutoMove: true,
          usage: {
            fiveHour: { usedPercent: 20 },
            weekly: { usedPercent: 20 },
            at: new Date(NOW - 5 * 60_000).toISOString(),
          },
        }),
      ],
      tools: [tool('claude', true)],
    });
    const r = rig(base, onDead(['f0']), { refresh: ids => void asked.push(ids) });
    await r.service.run({ fleet: fleetOf(['f0']), config: config(), nowMs: NOW });
    should(asked).deepEqual([]);
    should(r.moves).have.length(0);
  });

  it('should move nothing when the source or a target is not marked, also with a fresh number, and ask only for marked ones', async () => {
    const targetsOnly = asking(['claude-2-login', 'claude-3-login'], 5 * 60_000, ['f0']);
    await targetsOnly.r.service.run({ fleet: fleetOf(['f0']), config: config(), nowMs: NOW });
    should(targetsOnly.r.moves).have.length(0);
    const sourceOnly = asking(['claude-4-login'], 5 * 60_000, ['f0']);
    await sourceOnly.r.service.run({ fleet: fleetOf(['f0']), config: config(), nowMs: NOW });
    should(sourceOnly.asked).deepEqual([]);
    should(sourceOnly.r.moves).have.length(0);
  });

  it('should read once for ten ferrets of one ended login, not ten times', async () => {
    const names = ids(10);
    const { r, asked } = asking(three, 5 * 60_000, names);
    await r.service.run({ fleet: fleetOf(names), config: config(), nowMs: NOW });
    should(asked).have.length(1);
    should(r.proposed).have.length(0);
  });

  it('should move both ferrets of the look with no question when the read brings no newer number, and park nobody, also inside the hour', async () => {
    const names = ids(2);
    const base = world();
    const r = rig(base, onDead(names), {
      facts: () =>
        ({
          ...base,
          credentials: base.credentials.map(each =>
            three.includes(each.id)
              ? {
                  ...each,
                  allowAutoMove: true as const,
                  ...(each.id === 'claude-4-login'
                    ? {}
                    : { usage: { ...measured(20).usage, at: new Date(NOW - 5 * 60_000).toISOString() } }),
                }
              : each,
          ),
        }) as ReturnType<typeof world>,
      refresh: () => undefined,
    });
    await r.service.run({ fleet: fleetOf(names), config: config(), nowMs: NOW });
    // The ask brought no newer number: a marked login that did not answer counts as usable until it says it is full.
    should(r.proposed).have.length(0);
    should(r.moves.map(move => move.sessionId).sort()).deepEqual(['f0', 'f1']);
    should(
      Object.values(ends(r))
        .map(end => end.phase)
        .includes('parked'),
    ).be.false();
  });

  it('should move three ferrets onto the marked login with a fresh number while the other marked login never answers, with no question', async () => {
    const names = ids(3);
    const base = world();
    const r = rig(base, onDead(names), {
      facts: () =>
        ({
          ...base,
          credentials: base.credentials.map(each =>
            three.includes(each.id)
              ? {
                  ...each,
                  allowAutoMove: true as const,
                  ...(each.id === 'claude-4-login'
                    ? {}
                    : each.id === 'claude-2-login'
                      ? { usage: { ...measured(40).usage, at: new Date(NOW).toISOString() } }
                      : { usage: { ...measured(5).usage, at: new Date(NOW - 5 * 60_000).toISOString() } }),
                }
              : each,
          ),
        }) as ReturnType<typeof world>,
      refresh: () => undefined,
    });
    await r.service.run({ fleet: fleetOf(names), config: config(), nowMs: NOW });
    should(r.proposed).have.length(0);
    should(r.moves).have.length(3);
    should(r.moves.every(move => move.agent === 'claude-2-wrapper')).be.true();
  });

  it('should ask ONE question for the login when the SOURCE login is not marked, also while the ask for numbers is paused', async () => {
    const names = ids(2);
    const base = world();
    const r = rig(base, onDead(names), {
      facts: () =>
        ({
          ...base,
          credentials: base.credentials.map(each =>
            ['claude-2-login', 'claude-3-login'].includes(each.id)
              ? {
                  ...each,
                  allowAutoMove: true as const,
                  usage: { ...measured(20).usage, at: new Date(NOW - 5 * 60_000).toISOString() },
                }
              : each,
          ),
        }) as ReturnType<typeof world>,
      refresh: () => undefined,
    });
    await r.service.run({ fleet: fleetOf(names), config: config(), nowMs: NOW });
    should(r.moves).have.length(0);
    should(r.proposed).have.length(1);
  });

  it("should treat an ended login kept in the terminal's own folder like any other SOURCE: ONE question for five ferrets when it is not marked", async () => {
    const names = ids(5);
    const r = rig(world({ dead: { store: 'host' } }), onDead(names));
    await r.service.run({ fleet: fleetOf(names), config: config(), nowMs: NOW });
    should(r.moves).deepEqual([]);
    should(r.proposed).have.length(1);
    should(r.notices).deepEqual([]);
  });

  it("should move the ferrets off an ended login of the terminal's folder when it and the targets are marked, with no question", async () => {
    const names = ids(3);
    const base = trioOf(world({ dead: { store: 'host', allowAutoMove: true } }));
    const r = rig(base, onDead(names), {
      facts: () =>
        ({
          ...base,
          credentials: base.credentials.map(each =>
            ['claude-2-login', 'claude-3-login'].includes(each.id)
              ? {
                  ...each,
                  allowAutoMove: true as const,
                  usage: {
                    ...measured(20).usage,
                    at: new Date(each.id === 'claude-2-login' ? NOW : NOW - 5 * 60_000).toISOString(),
                  },
                }
              : each,
          ),
        }) as ReturnType<typeof world>,
      refresh: () => undefined,
    });
    await r.service.run({ fleet: fleetOf(names), config: config(), nowMs: NOW });
    should(r.proposed).have.length(0);
    should(r.moves).have.length(3);
    should(r.moves.every(move => move.agent !== 'claude-4-wrapper')).be.true();
  });

  it("should do nothing for a login of the terminal's folder that is alive again: the mark is gone, no question stands", async () => {
    const names = ids(3);
    const r = rig(world({ dead: { store: 'host', ended: undefined } }), onDead(names));
    await r.service.run({ fleet: fleetOf(names), config: config(), nowMs: NOW });
    should(r.moves).deepEqual([]);
    should(r.proposed).deepEqual([]);
  });

  it('should tell the lead ONE line per ferret when no login has room, however the words of the numbers change from look to look', async () => {
    const names = ids(2);
    const base = trioOf(world());
    let look = 0;
    let room = false;
    const used = [97, 98, 96, 97, 98];
    const r = rig(base, onDead(names), {
      facts: () =>
        ({
          ...base,
          now: new Date(NOW + look * 120_000).toISOString(),
          credentials: base.credentials.map(each =>
            ['claude-2-login', 'claude-3-login'].includes(each.id)
              ? {
                  ...each,
                  usage: {
                    ...measured(room ? 20 : (used[look] ?? 97)).usage,
                    at: new Date(NOW - 5 * 60_000).toISOString(),
                  },
                }
              : each,
          ),
        }) as ReturnType<typeof world>,
    });
    for (look = 0; look < 5; look += 1)
      await r.service.run({ fleet: fleetOf(names), config: config(), nowMs: NOW + look * 120_000 });
    const keys = new Set(r.leads.map(lead => lead.causeKey));
    should(keys).have.property('size', 1);
    should(r.proposed).have.length(0);
    // A truly NEW cause is still told: the targets now have room but are not marked, so the move is a question and the lead hears that too.
    room = true;
    await r.service.run({ fleet: fleetOf(names), config: config(), nowMs: NOW + 6 * 120_000 });
    should(new Set(r.leads.map(lead => lead.causeKey)).size).be.above(1);
  });

  it('should tell the lead nothing new after a restart of the Warden in between, for a ferret that cannot go anywhere', async () => {
    const names = ids(2);
    const base = trioOf(world());
    const full = {
      ...base,
      credentials: base.credentials.map(each =>
        ['claude-2-login', 'claude-3-login'].includes(each.id)
          ? { ...each, usage: { ...measured(97).usage, at: new Date(NOW - 5 * 60_000).toISOString() } }
          : each,
      ),
    } as ReturnType<typeof world>;
    const first = rig(full, onDead(names));
    await first.service.run({ fleet: fleetOf(names), config: config(), nowMs: NOW });
    const later = rig(full, onDead(names), { ledger: first.ledger });
    await later.service.run({ fleet: fleetOf(names), config: config(), nowMs: NOW + 120_000 });
    should(new Set([...first.leads, ...later.leads].map(lead => lead.causeKey))).have.property('size', 1);
  });

  it('should tell the lead of EACH ended login, though their names differ only by a digit', async () => {
    const both = facts({
      now: new Date(NOW).toISOString(),
      runtimes: [runtime('claude-4'), runtime('claude-5'), runtime('claude-2')],
      credentials: [
        login('claude-4-login', { ended: ENDED }),
        login('claude-5-login', { ended: ENDED }),
        login('claude-2-login', {
          usage: {
            fiveHour: { usedPercent: 97 },
            weekly: { usedPercent: 97 },
            at: new Date(NOW - 5 * 60_000).toISOString(),
          },
        }),
      ],
      tools: [tool('claude', true)],
    });
    const r = rig(both, { f0: 'claude-4-wrapper', f1: 'claude-5-wrapper' });
    await r.service.run({
      fleet: [ferret('f0', 'claude-4-wrapper'), ferret('f1', 'claude-5-wrapper')],
      config: config(),
      nowMs: NOW,
    });
    should(new Set(r.leads.map(lead => lead.causeKey))).have.property('size', 2);
  });

  it('should move a marked pair by itself, and ask nobody, when the ask fails', async () => {
    const base = world();
    const r = rig(base, onDead(['f0']), {
      facts: () =>
        ({
          ...base,
          credentials: base.credentials.map(each =>
            three.includes(each.id)
              ? {
                  ...each,
                  allowAutoMove: true as const,
                  ...(each.id === 'claude-4-login'
                    ? {}
                    : { usage: { ...measured(20).usage, at: new Date(NOW - 5 * 60_000).toISOString() } }),
                }
              : each,
          ),
        }) as ReturnType<typeof world>,
      refresh: () => {
        throw new Error('the read failed');
      },
    });
    await r.service.run({ fleet: fleetOf(['f0']), config: config(), nowMs: NOW });
    await r.service.run({ fleet: fleetOf(['f0']), config: config(), nowMs: NOW + 10_000 });
    should(r.proposed).have.length(0);
    should(r.moves).have.length(1);
  });

  it('should move nothing while login_ended is not a trigger, and remember its stay for approval recovery', async () => {
    // Arrange
    const fleet = [ferret('f0', 'claude-4-wrapper')];
    const r = rig(world(), onDead(['f0']));

    // Act
    await r.service.run({ fleet, config: config(['rate_limited']), nowMs: NOW });

    // Assert
    should(r.moves).deepEqual([]);
    should((r.ledger as AutoMoveMemory).sessions.f0?.stay?.from).equal('claude-4-wrapper');
  });

  it('should propose a rate-limited move to an explicitly named login, like any other, and tell nobody', async () => {
    // Arrange
    const fleet = [ferret('f0', 'claude-2-wrapper', 'auto', 'rate_limited')];
    const r = rig(world(), { f0: 'claude-2-wrapper' });

    // Act
    await r.service.run({ fleet, config: config(['rate_limited'], ['claude-work']), nowMs: NOW });

    // Assert
    should(r.moves).deepEqual([]);
    should(r.proposed.map(entry => entry.agent)).deepEqual(['claude-work-wrapper']);
    should(r.notices).deepEqual([]);
  });

  it('should park a ferret whose login ended when no other login can take it, say so once, and tell nobody', async () => {
    // Arrange: the dead login is the only one there is.
    const alone = facts({
      now: new Date(NOW).toISOString(),
      runtimes: [runtime('claude-4')],
      credentials: [login('claude-4-login', { ended: ENDED })],
      tools: [tool('claude', true)],
    });
    const fleet = [ferret('f0', 'claude-4-wrapper')];
    const r = rig(alone, onDead(['f0']));

    // Act
    const first = await r.service.run({ fleet, config: config(), nowMs: NOW });
    const second = await r.service.run({ fleet, config: config(), nowMs: NOW + 60_000 });
    const third = await r.service.run({ fleet, config: config(), nowMs: NOW + 120_000 });

    // Assert
    should(r.proposed).deepEqual([]);
    should(first.actions.map(action => action.outcome)).deepEqual(['held']);
    should(first.actions[0]?.detail).containEql('carries on by itself once claude-4-wrapper is signed in again');
    should(second.actions).deepEqual([]);
    should(third.actions).deepEqual([]);
    should(r.notices).deepEqual([]);
    should(Object.values(ends(r)).map(end => end.phase)).deepEqual(['parked']);
  });

  it('should ask ONE question for the login, not again on the next sweeps, and tell the owner no notice', async () => {
    // Arrange
    const names = ids(4);
    const fleet = names.map(name => ferret(name, 'claude-4-wrapper'));
    const r = rig(world(), onDead(names));

    // Act
    const first = await r.service.run({ fleet, config: config(), nowMs: NOW });
    const second = await r.service.run({ fleet, config: config(), nowMs: NOW + 60_000 });
    const third = await r.service.run({ fleet, config: config(), nowMs: NOW + 120_000 });

    // Assert
    should(r.moves).deepEqual([]);
    should(first.actions.length).be.above(0);
    should(second.actions.length).be.belowOrEqual(first.actions.length);
    should(third.actions).deepEqual([]);
    should(r.proposed).have.length(1);
    should(r.notices).deepEqual([]);
  });

  it('should propose the target an old intent recorded, once, when its ferret is still on the dead login', async () => {
    // Arrange: an older daemon wrote an `intent` for a ferret that is still on the dead login.
    const key = endKey('f0', 'claude-4-login', ENDED.signIn);
    const intent: LoginEndRecord = {
      ferret: 'f0',
      login: 'claude-4-login',
      signIn: ENDED.signIn,
      agent: 'claude-4-wrapper',
      phase: 'intent',
      to: 'claude-3-wrapper',
      at: new Date(NOW - 60_000).toISOString(),
    };
    const r = rig(world(), onDead(['f0']), { ledger: { sessions: {}, ends: { [key]: intent } } });
    const fleet = [ferret('f0', 'claude-4-wrapper')];

    // Act
    await r.service.run({ fleet, config: config(), nowMs: NOW });
    await r.service.run({ fleet, config: config(), nowMs: NOW + 60_000 });

    // Assert: nothing is moved by a replay; the approval names the recorded target and is asked once.
    should(r.moves).deepEqual([]);
    should(r.proposed.map(entry => entry.agent)).deepEqual(['claude-3-wrapper']);
  });

  it('should close an intent whose move already landed without moving the ferret again', async () => {
    // Arrange: the move happened, the daemon died before it wrote `done`.
    const key = endKey('f0', 'claude-4-login', ENDED.signIn);
    const intent: LoginEndRecord = {
      ferret: 'f0',
      login: 'claude-4-login',
      signIn: ENDED.signIn,
      agent: 'claude-4-wrapper',
      phase: 'intent',
      to: 'claude-3-wrapper',
      at: new Date(NOW - 60_000).toISOString(),
    };
    const r = rig(world(), { f0: 'claude-3-wrapper' }, { ledger: { sessions: {}, ends: { [key]: intent } } });

    // Act
    await r.service.run({ fleet: [ferret('f0', 'claude-4-wrapper')], config: config(), nowMs: NOW });

    // Assert
    should(r.moves).deepEqual([]);
    should(ends(r)[key]?.phase).equal('done');
  });

  it('should leave an approved move that was refused where it is: the ferret stays parked, and the owner reads why and is told', async () => {
    // Arrange
    const r = rig(world(), onDead(['f0']), {
      move: () => {
        throw new Error('the move preflight said no');
      },
    });
    const fleet = [ferret('f0', 'claude-4-wrapper')];
    await r.service.run({ fleet, config: config(), nowMs: NOW });

    // Act
    const outcome = await r.service.approve(r.proposed[0]!.proposal, config(), NOW + 60_000, 'A1');

    // Assert
    should(r.moves).deepEqual([]);
    should((outcome as { refused: string }).refused).containEql('the move preflight said no');
    should(Object.values(ends(r)).map(end => end.phase)).deepEqual(['parked']);
    should(r.notices.map(notice => notice.title)).deepEqual(['Moving f0 failed']);
  });

  it('should ask ONE question for 30 ferrets of one ended login, not 30', async () => {
    // Arrange
    const names = ids(30);
    const fleet = names.map(name => ferret(name, 'claude-4-wrapper'));
    const r = rig(world(), onDead(names));

    // Act
    await r.service.run({ fleet, config: config(), nowMs: NOW });

    // Assert: the choice of the login is the roomiest, spread rows below; the owner is asked once.
    should(r.proposed).have.length(1);
  });

  it('should give a roomier login more, and a login with no fresh reading nothing while a measured one can take it', () => {
    // Arrange
    const f = facts({
      // The roomy login has two runtimes: what counts is the login.
      runtimes: [
        runtime('a'),
        runtime('a2', { credential: { id: 'a-login', store: 'ferretry' } }),
        runtime('b'),
        runtime('t'),
      ],
      credentials: [login('a-login', measured(0)), login('b-login', measured(50)), login('t-login')],
      tools: [tool('claude', true)],
    });
    const placed = new Map<string, number>();

    // Act
    const picks: string[] = [];
    for (let index = 0; index < 8; index += 1) {
      const pick = pickSpread(f.runtimes, f, placed);
      picks.push(pick?.name ?? '?');
      placed.set(pick?.credential.id ?? '', (placed.get(pick?.credential.id ?? '') ?? 0) + 1);
    }

    // Assert: a (100 left) twice as often as b (50); the unmeasured t is never guessed at, so it gets none.
    should(picks.filter(name => name === 'a')).have.length(6);
    should(picks.filter(name => name === 'b')).have.length(2);
    should(picks.filter(name => name === 't')).have.length(0);
    should(picks[0]).equal('a');
  });

  it('should share evenly between logins that all have no fresh reading, and name none ready as none', () => {
    // Arrange: one never read, one read too long ago.
    const f = facts({
      runtimes: [runtime('s'), runtime('t')],
      credentials: [
        login('s-login'),
        login('t-login', {
          usage: { at: new Date(NOW - 600_000).toISOString(), fiveHour: { usedPercent: 5 }, weekly: {} },
        }),
      ],
      tools: [tool('claude', true)],
      now: new Date(NOW).toISOString(),
    });
    const placed = new Map<string, number>();

    // Act
    const picks: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      const pick = pickSpread(f.runtimes, f, placed);
      picks.push(pick?.name ?? '?');
      placed.set(pick?.credential.id ?? '', (placed.get(pick?.credential.id ?? '') ?? 0) + 1);
    }

    // Assert
    should(picks).deepEqual(['s', 't', 's', 't']);
    should(pickSpread([], f, placed)).equal(undefined);
  });

  it('should skip a target whose sign-in ends within 3 days', async () => {
    // Arrange
    const soon = new Date(NOW + 2 * DAY).toISOString();
    const later = new Date(NOW + 10 * DAY).toISOString();
    const names = ids(6);
    const fleet = names.map(name => ferret(name, 'claude-4-wrapper'));
    const w = world();
    const f = {
      ...w,
      credentials: w.credentials.map(credential =>
        credential.id === 'claude-2-login'
          ? { ...credential, expectedEndAt: soon }
          : credential.id === 'claude-3-login'
            ? { ...credential, expectedEndAt: later }
            : credential,
      ),
    };
    const r = rig(f, onDead(names));

    // Act
    await r.service.run({ fleet, config: config(), nowMs: NOW });

    // Assert
    should(tally(r.proposed)['claude-2-wrapper']).equal(undefined);
    should(r.proposed).have.length(1);
  });

  it('should never propose a login that has itself ended', async () => {
    // Arrange
    const w = world();
    const f = {
      ...w,
      credentials: w.credentials.map(credential =>
        credential.id === 'claude-3-login' || credential.id === 'claude-token-login'
          ? { ...credential, ended: ENDED }
          : credential,
      ),
    };
    const r = rig(f, onDead(['f0', 'f1', 'f2']));

    // Act
    await r.service.run({
      fleet: ['f0', 'f1', 'f2'].map(name => ferret(name, 'claude-4-wrapper')),
      config: config(),
      nowMs: NOW,
    });

    // Assert
    // claude-work was never read, so it takes no ferret while a measured login can.
    should([...new Set(r.proposed.map(move => move.agent))].sort()).deepEqual(['claude-2-wrapper']);
  });

  it('should hold everything when the logins cannot be read, then propose on the next sweep', async () => {
    // Arrange
    let up = false;
    const base = rig(world(), onDead(['f0']));
    const flaky = new WardenAutoMoveService({
      approvals: async (id, from) => {
        const proposal = base.proposed.find(entry => entry.sessionId === id && entry.proposal.from === from)?.proposal;
        return {
          open: proposal === undefined ? 0 : 1,
          rejected: false,
          ...(proposal === undefined
            ? {}
            : { approval: { askId: 'A1', at: new Date(NOW).toISOString(), from, trigger: proposal.trigger } }),
        };
      },
      facts: async () => {
        if (!up)
          throw new (await import('../../daemon/lib/facts-unavailable.ts')).FactsUnavailableError('logins are down');
        return world();
      },
      ownerHold: async () => undefined,
      blockingJobs: async () => [],
      stopJobs: async () => ({ stopped: [], survivors: [] }),
      move: async (sessionId, request) => {
        base.moves.push({ sessionId, agent: request.agent });
        base.agents.set(sessionId, request.agent);
      },
      propose: async proposal => {
        base.proposed.push({ sessionId: proposal.sessionId, agent: proposal.to, proposal });
        return 'raised';
      },
      resume: async () => undefined,
      launchOf: async () => ({ model: 'exact-model' }),
      agentOf: async sessionId => base.agents.get(sessionId),
      ledger: {
        read: async () => base.ledger,
        write: async memory => {
          base.ledger = memory;
        },
      },
      notifyOwner: async () => undefined,
      emit: async () => undefined,
      journal: { record: () => undefined },
    });
    const fleet = [ferret('f0', 'claude-4-wrapper')];

    // Act
    await flaky.run({ fleet, config: config(), nowMs: NOW });
    const during = base.proposed.length;
    up = true;
    await flaky.run({ fleet, config: config(), nowMs: NOW + 60_000 });

    // Assert
    should(during).equal(0);
    should(base.proposed).have.length(1);
    should(base.moves).deepEqual([]);
  });

  it('should keep the owner’s No for an ended login across a sweep that could not read the logins', async () => {
    // Arrange: asked once while the logins read, then the logins go down for a sweep.
    let up = true;
    const base = rig(world(), onDead(['f0']));
    const flaky = new WardenAutoMoveService({
      approvals: async (id, from) => {
        const proposal = base.proposed.find(entry => entry.sessionId === id && entry.proposal.from === from)?.proposal;
        return {
          open: proposal === undefined ? 0 : 1,
          rejected: false,
          ...(proposal === undefined
            ? {}
            : { approval: { askId: 'A1', at: new Date(NOW).toISOString(), from, trigger: proposal.trigger } }),
        };
      },
      facts: async () => {
        if (!up)
          throw new (await import('../../daemon/lib/facts-unavailable.ts')).FactsUnavailableError('logins are down');
        return world();
      },
      ownerHold: async () => undefined,
      blockingJobs: async () => [],
      stopJobs: async () => ({ stopped: [], survivors: [] }),
      move: async () => undefined,
      propose: async proposal => {
        base.proposed.push({ sessionId: proposal.sessionId, agent: proposal.to, proposal });
        return 'raised';
      },
      resume: async () => undefined,
      launchOf: async () => ({ model: 'exact-model' }),
      agentOf: async sessionId => base.agents.get(sessionId),
      ledger: {
        read: async () => base.ledger,
        write: async memory => {
          base.ledger = memory;
        },
      },
      notifyOwner: async () => undefined,
      emit: async () => undefined,
      journal: { record: () => undefined },
    });
    const fleet = [ferret('f0', 'claude-4-wrapper')];
    await flaky.run({ fleet, config: config(), nowMs: NOW });
    const explained = await flaky.run({ fleet, config: config(), nowMs: NOW + 1_000 });
    should(explained.actions).have.length(1);
    up = false;

    // Act
    await flaky.run({ fleet, config: config(), nowMs: NOW + 60_000 });
    up = true;
    const recovered = await flaky.run({ fleet, config: config(), nowMs: NOW + 120_000 });

    // Assert: the unread sweep dropped nothing the owner said.
    should((base.ledger as AutoMoveMemory).sessions.f0?.proposed?.trigger).equal('login_ended');
    should(recovered.actions).deepEqual([]);
  });
});

describe('a login that is signed in again', () => {
  const parkedLedger = (signIn: number, ferrets: readonly string[]): unknown => ({
    sessions: {},
    ends: Object.fromEntries(
      ferrets.map(name => [
        endKey(name, 'claude-4-login', signIn),
        {
          ferret: name,
          login: 'claude-4-login',
          signIn,
          agent: 'claude-4-wrapper',
          phase: 'parked',
          at: new Date(NOW - DAY).toISOString(),
        } satisfies LoginEndRecord,
      ]),
    ),
  });

  it('should resume parked ferrets on their own login once it is alive, and forget them', async () => {
    // Arrange
    const names = ['f0', 'f1'];
    const r = rig(world({ dead: { ended: undefined } }), onDead(names), {
      ledger: parkedLedger(ENDED.signIn, names),
    });

    // Act
    const result = await r.service.run({
      fleet: names.map(name => ferret(name, 'claude-4-wrapper')),
      config: config(),
      nowMs: NOW,
    });

    // Assert
    should(r.resumed).deepEqual(names);
    should([...result.resumed]).deepEqual(names);
    should(r.moves).deepEqual([]);
    should(ends(r)).deepEqual({});
  });

  it('should tell one whose jobs were stopped for a move that was then refused, also when its other marks end in the same look', async () => {
    // Arrange: the login is alive again, so what held the ferret for its end is over before it is resumed.
    const ledger = parkedLedger(ENDED.signIn, ['f0']) as AutoMoveMemory;
    const f0 = {
      moves: [],
      held: 'login_ended|claude-4-wrapper|retry',
      stoppedJobs: [{ pid: 7, command: 'make watch' }],
    };
    const r = rig(world({ dead: { ended: undefined } }), onDead(['f0']), { ledger: { ...ledger, sessions: { f0 } } });

    // Act
    await r.service.run({ fleet: [ferret('f0', 'claude-4-wrapper')], config: config(), nowMs: NOW });

    // Assert
    should(r.resumeWords).have.length(1);
    should(r.resumeWords[0]).containEql("- fy job run --name make -- 'make watch'");
    should((r.ledger as AutoMoveMemory).sessions.f0?.stoppedJobs).be.undefined();
  });

  it('should keep them parked while the login is still ended', async () => {
    // Arrange
    const r = rig(world(), onDead(['f0']), { ledger: parkedLedger(ENDED.signIn, ['f0']) });

    // Act
    await r.service.run({ fleet: [ferret('f0', 'claude-4-wrapper')], config: config(), nowMs: NOW });

    // Assert
    should(r.resumed).deepEqual([]);
    should(Object.values(ends(r)).map(end => end.phase)).deepEqual(['parked']);
  });

  it('should end an old episode without a resume when the login died again at a later sign-in', async () => {
    // Arrange
    const r = rig(world({ dead: { ended: { ...ENDED, signIn: ENDED.signIn + 1 } } }), onDead(['f0']), {
      ledger: parkedLedger(ENDED.signIn, ['f0']),
    });

    // Act
    await r.service.run({ fleet: [ferret('f0', 'claude-4-wrapper')], config: config(), nowMs: NOW });

    // Assert: the old key is gone; the new end parks afresh under its own key.
    should(r.resumed).deepEqual([]);
    should(Object.keys(ends(r))).deepEqual([endKey('f0', 'claude-4-login', ENDED.signIn + 1)]);
  });

  it('should never type a resume into an interactive ferret’s own terminal', async () => {
    // Arrange
    const r = rig(world({ dead: { ended: undefined } }), onDead(['f0']), {
      ledger: parkedLedger(ENDED.signIn, ['f0']),
    });

    // Act
    await r.service.run({ fleet: [ferret('f0', 'claude-4-wrapper', 'interactive')], config: config(), nowMs: NOW });

    // Assert
    should(r.resumed).deepEqual([]);
    should(ends(r)).deepEqual({});
  });

  it('should list a resume that did not start as failed, and forget the parked record', async () => {
    // Arrange
    const r = rig(world({ dead: { ended: undefined } }), onDead(['f0']), {
      ledger: parkedLedger(ENDED.signIn, ['f0']),
      resume: async () => {
        throw new Error('the pane is gone');
      },
    });

    // Act
    const result = await r.service.run({ fleet: [ferret('f0', 'claude-4-wrapper')], config: config(), nowMs: NOW });

    // Assert
    should([...result.resumed]).deepEqual([]);
    should(result.actions.map(action => [action.action, action.outcome])).deepEqual([['resume', 'failed']]);
    should(result.actions[0]?.detail).containEql('the pane is gone');
    should(ends(r)).deepEqual({});
  });

  it('should journal a parked ferret it could not read, and keep it parked for the next sweep', async () => {
    // Arrange
    const journal: { kind: string; data: unknown }[] = [];
    const r = rig(world({ dead: { ended: undefined } }), onDead(['f0']), {
      ledger: parkedLedger(ENDED.signIn, ['f0']),
      agentOf: async () => {
        throw new Error('the session store is busy');
      },
      journal: (kind, data) => journal.push({ kind, data }),
    });

    // Act
    await r.service.run({ fleet: [ferret('f0', 'claude-4-wrapper')], config: config(), nowMs: NOW });

    // Assert
    should(r.resumed).deepEqual([]);
    should(Object.values(ends(r)).map(end => end.phase)).deepEqual(['parked']);
    should(journal.map(entry => entry.kind)).containEql('fleet.warden_auto_move_failed');
  });

  it('should leave an intent as it is when its ferret cannot be read, and read it again next sweep', async () => {
    // Arrange
    const key = endKey('f0', 'claude-4-login', ENDED.signIn);
    const intent: LoginEndRecord = {
      ferret: 'f0',
      login: 'claude-4-login',
      signIn: ENDED.signIn,
      agent: 'claude-4-wrapper',
      phase: 'intent',
      to: 'claude-3-wrapper',
      at: new Date(NOW - 60_000).toISOString(),
    };
    const r = rig(world({ dead: { ended: undefined } }), onDead(['f0']), {
      ledger: { sessions: {}, ends: { [key]: intent } },
      agentOf: async () => {
        throw new Error('unreadable');
      },
    });

    // Act
    await r.service.run({ fleet: [ferret('f0', 'claude-4-wrapper')], config: config(), nowMs: NOW });

    // Assert
    should(ends(r)[key]?.phase).equal('intent');
  });
});

describe('revive', () => {
  it('should never revive a login_ended session in place, whatever its last exit was', () => {
    // Arrange
    const events = [
      { type: 'session.exited', time: '2026-12-08T19:00:00.000Z', data: { status: 'failed', exitCode: 1 } },
    ];

    // Act
    const ended = classifyEnd('login_ended', events);
    const failed = classifyEnd('failed', events);

    // Assert
    should(ended).deepEqual({ kind: 'leave', why: 'login_ended' });
    should(failed.kind).equal('revive');
  });
});

describe('defaults and the status vocabulary', () => {
  it('should have login_ended in the default triggers, so a fresh machine moves a ferret off an ended login', () => {
    // Assert
    should([...DEFAULT_WARDEN_AUTO_MOVE.when]).containEql('login_ended');
    should([...DEFAULT_WARDEN_CONFIG.autoMove.when]).containEql('login_ended');
  });

  it('should propose moving a ferret whose status is login_ended, and leave a failed one (terminal) alone', async () => {
    // Arrange
    const fleet = [
      ferret('f0', 'claude-4-wrapper', 'auto', 'login_ended'),
      ferret('f1', 'claude-4-wrapper', 'auto', 'failed'),
    ];
    const r = rig(world(), onDead(['f0', 'f1']));

    // Act
    await r.service.run({ fleet, config: config(), nowMs: NOW });

    // Assert: a `failed` ferret is terminal, so it is not a subject; a `login_ended` one is, and is never revived in place.
    should(r.proposed.map(move => move.sessionId)).deepEqual(['f0']);
    should(Object.keys(ends(r))).deepEqual([endKey('f0', 'claude-4-login', ENDED.signIn)]);
    should(classifyEnd('login_ended', []).kind).equal('leave');
  });
});

describe('a harness that EXITED on its dead login', () => {
  const exited = (cause: FerretSummary['cause']) => ({ state: 'stopped', cause }) as FerretSummary;

  it('should be read as login_ended (not failed), and be moved off its dead login rather than revived', async () => {
    // Arrange: Ferrets says the agent died of the dead login; a crash with no such cause stays failed.
    const status = statusOf(exited({ kind: 'login_ended' }));
    const fleet = [
      ferret('f0', 'claude-4-wrapper', 'auto', status),
      ferret('f1', 'claude-4-wrapper', 'auto', statusOf(exited({ kind: 'agent_crashed', exitCode: 1 }))),
    ];
    const r = rig(world(), onDead(['f0', 'f1']));

    // Act
    await r.service.run({ fleet, config: config(), nowMs: NOW });

    // Assert
    should(status).equal('login_ended');
    should(statusOf(exited({ kind: 'agent_crashed', exitCode: 1 }))).equal('failed');
    should(r.proposed.map(move => move.sessionId)).deepEqual(['f0']);
    should(classifyEnd(status, []).kind).equal('leave');
  });
});

describe('a login_ended ferret that is held is parked, never told, and resumed once its login is back', () => {
  /** Moved as often in the last hour as the settings allow by default. */
  const recentlyMoved = (id: string): AutoMoveMemory =>
    [30, 20, 10].reduce((memory, minutes) => recordMove(memory, id, NOW - minutes * 60_000), EMPTY_AUTO_MOVE_MEMORY);
  const parkedPhases = (r: Rig) => Object.values(ends(r)).map(end => `${end.ferret}:${end.phase}`);

  it('should park a ferret held by the hourly cap without a notice, keeping the first instant', async () => {
    // Arrange
    const fleet = [ferret('f0', 'claude-4-wrapper')];
    const r = rig(world(), onDead(['f0']), { ledger: recentlyMoved('f0') });

    // Act
    const held = await r.service.run({ fleet, config: config(), nowMs: NOW });
    const first = JSON.stringify(ends(r));
    await r.service.run({ fleet, config: config(), nowMs: NOW + 60_000 });

    // Assert
    should(held.moved.size).equal(0);
    should(r.moves).deepEqual([]);
    should(r.notices).deepEqual([]);
    should(parkedPhases(r)).deepEqual(['f0:parked']);
    should(JSON.stringify(ends(r))).equal(first);
  });

  it('should turn a crashed intent that is then held into parked, and resume it when the login is back', async () => {
    // Arrange: an intent from a daemon that died before the move; the ferret is owner-held now, so it cannot be moved.
    const key = endKey('f0', 'claude-4-login', ENDED.signIn);
    const intent: LoginEndRecord = {
      ferret: 'f0',
      login: 'claude-4-login',
      signIn: ENDED.signIn,
      agent: 'claude-4-wrapper',
      phase: 'intent',
      to: 'claude-3-wrapper',
      at: new Date(NOW - 60_000).toISOString(),
    };
    const fleet = [ferret('f0', 'claude-4-wrapper')];
    const held = rig(world(), onDead(['f0']), {
      ledger: { sessions: {}, ends: { [key]: intent } },
      ownerHold: async () => 'the owner is typing',
    });
    await held.service.run({ fleet, config: config(), nowMs: NOW });
    const back = rig(world({ dead: { ended: undefined } }), onDead(['f0']), { ledger: held.ledger });

    // Act
    await back.service.run({ fleet, config: config(), nowMs: NOW + 120_000 });

    // Assert: parked with no target and the first instant kept; then resumed once, ledger empty.
    const { to: _target, ...expected } = intent;
    should(ends(held)[key]).deepEqual({ ...expected, phase: 'parked' });
    should(back.resumed).deepEqual(['f0']);
    should(ends(back)).deepEqual({});
  });

  it('should resume that cap-held ferret exactly once when its login is signed in again', async () => {
    // Arrange
    const fleet = [ferret('f0', 'claude-4-wrapper')];
    const dead = rig(world(), onDead(['f0']), { ledger: recentlyMoved('f0') });
    await dead.service.run({ fleet, config: config(), nowMs: NOW });
    const back = rig(world({ dead: { ended: undefined } }), onDead(['f0']), { ledger: dead.ledger });

    // Act
    const first = await back.service.run({ fleet, config: config(), nowMs: NOW + 120_000 });
    const second = await back.service.run({ fleet, config: config(), nowMs: NOW + 240_000 });

    // Assert
    should(back.resumed).deepEqual(['f0']);
    should([...first.resumed]).deepEqual(['f0']);
    should([...second.resumed]).deepEqual([]);
    should(ends(back)).deepEqual({});
  });

  it('should park an owner-held ferret and resume it when the login is back', async () => {
    // Arrange
    const fleet = [ferret('f0', 'claude-4-wrapper')];
    const held = rig(world(), onDead(['f0']), { ownerHold: async () => 'the owner is typing' });
    await held.service.run({ fleet, config: config(), nowMs: NOW });
    const back = rig(world({ dead: { ended: undefined } }), onDead(['f0']), { ledger: held.ledger });

    // Act
    await back.service.run({ fleet, config: config(), nowMs: NOW + 120_000 });

    // Assert
    should(parkedPhases(held)).deepEqual(['f0:parked']);
    should(held.notices).deepEqual([]);
    should(back.resumed).deepEqual(['f0']);
  });

  it('should park ferrets whose approval could not be raised, list them as failed, and tell nobody per ferret', async () => {
    // Arrange
    const names = ids(3);
    const fleet = names.map(name => ferret(name, 'claude-4-wrapper'));
    const r = rig(world(), onDead(names), { propose: () => ({ refused: 'the board is busy' }) });

    // Act
    const result = await r.service.run({ fleet, config: config(), nowMs: NOW });

    // Assert
    should(result.moved.size).equal(0);
    should(r.notices).deepEqual([]);
    should(parkedPhases(r)).deepEqual(['f0:parked', 'f1:parked', 'f2:parked']);
    should(result.actions.every(action => action.outcome === 'failed')).equal(true);
  });

  it('should park, not ask the dead ferret to stop its jobs, when it has background jobs', async () => {
    // Arrange
    const fleet = [ferret('f0', 'claude-4-wrapper')];
    const r = rig(world(), onDead(['f0']), { jobs: [{ pid: 41, command: 'sleep 99' }] });

    // Act
    await r.service.run({ fleet, config: config(), nowMs: NOW });

    // Assert
    should(r.moves).deepEqual([]);
    should(r.notices).deepEqual([]);
    should(parkedPhases(r)).deepEqual(['f0:parked']);
  });

  it('should not resume a held login_ended ferret at its usage-limit reset: it cannot run until its login is back', async () => {
    // Arrange
    const limited = {
      ...ferret('f0', 'claude-4-wrapper'),
      state: { status: 'running', quota: { resetAt: new Date(NOW - 60_000).toISOString() } },
    } as unknown as WardenSessionView;
    const r = rig(world(), onDead(['f0']), { ledger: recentlyMoved('f0') });

    // Act
    await r.service.run({ fleet: [limited], config: config(), nowMs: NOW });

    // Assert
    should(r.resumed).deepEqual([]);
    should(parkedPhases(r)).deepEqual(['f0:parked']);
  });

  it('should keep the quota triggers as they were: a capped rate-limited ferret is still told', async () => {
    // Arrange
    const limitedView = ferret('f0', 'claude-2-wrapper', 'auto', 'rate_limited');
    const r = rig(world(), { f0: 'claude-2-wrapper' }, { ledger: recentlyMoved('f0') });

    // Act
    await r.service.run({ fleet: [limitedView], config: config(['rate_limited']), nowMs: NOW });

    // Assert
    should(r.notices).have.length(1);
    should(ends(r)).deepEqual({});
  });
});

describe('the login-ended screen', () => {
  const session = (id: string): WardenFleetSession =>
    ({
      config: { id, mode: 'auto', harness: 'claude', model: 'exact-model' },
      state: { status: 'running' },
    }) as unknown as WardenFleetSession;
  const fleet = async (): Promise<readonly WardenFleetSession[]> => ['f0', 'f1', 'f2', 'f3', 'f4'].map(session);
  const showing = (kind: string): Pick<FerretsApi, 'prompt'> =>
    ({ prompt: async () => ({ dialog: { id: 'aaaaaaaaaaaaaaaa', harness: 'claude-code', kind } }) }) as unknown as Pick<
      FerretsApi,
      'prompt'
    >;

  /** The dialog watch over the Warden's own list of dialogs, counting the notices it raises. */
  async function noticesFor(kind: string, watchable: boolean): Promise<number> {
    const raised: DialogNotice[] = [];
    const watch = new WardenDialogWatch({
      dialogs: async () =>
        watchable
          ? await watchableDialogs(showing(kind), fleet)
          : await (await import('../../daemon/dialogs.ts')).ferretInventory(showing(kind), fleet),
      memory: { read: async () => ({}), write: async () => undefined },
      notices: {
        raise: async notice => {
          raised.push(notice);
          return 'created';
        },
        clear: async () => undefined,
      },
      record: () => undefined,
    });
    await watch.look(true);
    return raised.length;
  }

  it('should raise no dialog-watch notice for 5 ferrets showing it, and still raise one for any other screen', async () => {
    // Act
    const loginEnded = await noticesFor('login-ended', true);
    const other = await noticesFor('mcp-servers', true);
    const unfiltered = await noticesFor('login-ended', false);

    // Assert: the control cases prove the filter is what silences it.
    should(loginEnded).equal(0);
    should(other).equal(5);
    should(unfiltered).equal(5);
  });

  const holdOf = (dialogKind: string, filtered: boolean) => async (sessionId: string) =>
    await ownerHoldReason(
      {
        inputCardOpen: () => false,
        phoneApprovalOpen: () => false,
        planAwaitingOwner: () => false,
        heldSecrets: () => 0,
        surfaceAsked: async () => false,
        state: async () => {
          const dialog = { kind: dialogKind, title: 'Session limit reached' };
          return {
            status: 'running',
            ...((filtered ? ownerFacingDialog(dialog) : dialog) === undefined ? {} : { harnessDialog: dialog }),
          };
        },
      },
      sessionId,
    );

  it('should resume a parked ferret whose pane still shows the dead-login line once its login is alive again', async () => {
    // Arrange
    const key = endKey('f0', 'claude-4-login', ENDED.signIn);
    const ledger = {
      sessions: {},
      ends: {
        [key]: {
          ferret: 'f0',
          login: 'claude-4-login',
          signIn: ENDED.signIn,
          agent: 'claude-4-wrapper',
          phase: 'parked',
          at: new Date(NOW - DAY).toISOString(),
        } satisfies LoginEndRecord,
      },
    };
    const fleetNow = [ferret('f0', 'claude-4-wrapper')];
    const alive = world({ dead: { ended: undefined } });
    const held = rig(alive, onDead(['f0']), { ledger, ownerHold: holdOf('login-ended', false) });
    const stuck = rig(alive, onDead(['f0']), { ledger, ownerHold: holdOf('login-ended', true) });

    // Act
    await held.service.run({ fleet: fleetNow, config: config(), nowMs: NOW });
    await stuck.service.run({ fleet: fleetNow, config: config(), nowMs: NOW });

    // Assert: read raw, the stale screen would hold the resume for ever; read as the Warden reads it, it does not.
    should(held.resumed).deepEqual([]);
    should(stuck.resumed).deepEqual(['f0']);
  });

  it('should not teach a rule from the login-ended screen: it reads as no dialog', async () => {
    // Arrange
    const dialog = {
      id: 'aaaaaaaaaaaaaaaa',
      harness: 'claude-code',
      kind: 'login-ended',
      title: 'Session limit reached',
    };
    const learn = dialogLearnService({
      ferrets: { harness: async () => undefined, prompt: async () => ({ dialog }) } as unknown as Pick<
        FerretsApi,
        'harness' | 'prompt'
      >,
      config: { file: () => undefined, write: async () => ({ kind: 'saved' }) } as never,
      state: { write: async () => undefined } as never,
      mask: async text => text,
      proposals: { read: async () => ({}), write: async () => undefined },
      record: () => undefined,
    });

    // Act + Assert
    await learn.learn('f0').then(
      () => should.fail(undefined, undefined, 'learned'),
      (error: unknown) => should(error).be.instanceOf(DialogLearnRefused),
    );
  });

  it('should propose moving a ferret that is showing the dead-login line, not hold it as a screen the owner is answering', async () => {
    // Arrange
    const r = rig(world(), onDead(['f0']), { ownerHold: holdOf('login-ended', true) });

    // Act
    await r.service.run({ fleet: [ferret('f0', 'claude-4-wrapper')], config: config(), nowMs: NOW });

    // Assert
    should(r.proposed).have.length(1);
  });
});

describe('login_ended moves between logins the owner allowed', () => {
  const marked = (...ids: readonly string[]) =>
    facts({
      now: new Date(NOW).toISOString(),
      runtimes: [runtime('claude-4'), runtime('claude-2')],
      credentials: [
        login('claude-4-login', { ended: ENDED, ...(ids.includes('claude-4-login') ? { allowAutoMove: true } : {}) }),
        login('claude-2-login', {
          ...measured(20),
          ...(ids.includes('claude-2-login') ? { allowAutoMove: true } : {}),
        }),
      ],
      tools: [tool('claude', true)],
    });

  it('should MOVE a ferret off an ended login by itself when both logins are allowed, and not park it', async () => {
    // Arrange
    const r = rig(marked('claude-4-login', 'claude-2-login'), onDead(['f0']));

    // Act
    await r.service.run({ fleet: [ferret('f0', 'claude-4-wrapper')], config: config(), nowMs: NOW });
    // The next sweep reads it on its new login: nothing is parked, proposed or moved again.
    await r.service.run({ fleet: [ferret('f0', 'claude-2-wrapper')], config: config(), nowMs: NOW + 60_000 });

    // Assert
    should(r.moves).deepEqual([{ sessionId: 'f0', agent: 'claude-2-wrapper' }]);
    should(r.proposed).deepEqual([]);
    should(r.notices).deepEqual([]);
    should(Object.values(ends(r)).map(end => end.phase)).deepEqual(['done']);
    should(Object.values(ends(r)).map(end => end.to)).deepEqual(['claude-2-wrapper']);
  });

  it('should PROPOSE it and park it when the ended login, or the one it would go to, is not allowed', async () => {
    for (const ids of [['claude-4-login'], ['claude-2-login'], []]) {
      // Arrange
      const r = rig(marked(...ids), onDead(['f0']));

      // Act
      await r.service.run({ fleet: [ferret('f0', 'claude-4-wrapper')], config: config(), nowMs: NOW });

      // Assert
      should(r.moves).deepEqual([]);
      should(r.proposed).have.length(1);
      should(Object.values(ends(r)).map(end => end.phase)).deepEqual(['parked']);
    }
  });

  it('should park a ferret, and move nothing, when both logins are allowed but something of the owner’s is open on it', async () => {
    // Arrange
    const r = rig(marked('claude-4-login', 'claude-2-login'), onDead(['f0']), {
      ownerHold: async () => 'it has an input card open',
    });

    // Act
    await r.service.run({ fleet: [ferret('f0', 'claude-4-wrapper')], config: config(), nowMs: NOW });

    // Assert
    should(r.moves).deepEqual([]);
    should(r.proposed).deepEqual([]);
    should(Object.values(ends(r)).map(end => end.phase)).deepEqual(['parked']);
  });
});

describe('a login_ended move that fails', () => {
  const allowed = { ...measured(20), allowAutoMove: true as const };
  const three = facts({
    now: new Date(NOW).toISOString(),
    runtimes: [runtime('claude-4'), runtime('claude-2'), runtime('claude-3')],
    credentials: [
      login('claude-4-login', { ended: ENDED, allowAutoMove: true }),
      login('claude-2-login', allowed),
      login('claude-3-login', allowed),
    ],
    tools: [tool('claude', true)],
  });

  it('should go to the other login on the next look, and leave the owner to the one item for the dead login', async () => {
    // Arrange: the first move throws, so the ferret is parked on the dead login.
    let attempts = 0;
    const r = rig(three, onDead(['f0']), {
      move: () => {
        if (++attempts === 1) throw new Error('the relaunch failed');
      },
    });
    const fleet = [ferret('f0', 'claude-4-wrapper')];
    await r.service.run({ fleet, config: config(), nowMs: NOW });
    should(Object.values(ends(r)).map(end => end.phase)).deepEqual(['parked']);
    const failed = (r.ledger as AutoMoveMemory).sessions.f0?.failedMoves?.logins;
    should(failed).have.length(1);

    // Act
    await r.service.run({ fleet, config: config(), nowMs: NOW + DAY / 24 });

    // Assert
    should(r.moves).have.length(1);
    should(r.moves[0]?.agent).not.equal(failed?.[0]);
    should(r.notices).be.empty();
    should(Object.values(ends(r)).map(end => end.phase)).deepEqual(['done']);
  });

  it('should report an exhausted ended login ONCE, to the lead alone, though its only target then disappears', async () => {
    // Arrange: the one other login fails the move; then it is gone from the facts.
    const two = facts({
      now: new Date(NOW).toISOString(),
      runtimes: [runtime('claude-4'), runtime('claude-2')],
      credentials: [login('claude-4-login', { ended: ENDED, allowAutoMove: true }), login('claude-2-login', allowed)],
      tools: [tool('claude', true)],
    });
    const alone = facts({
      now: new Date(NOW).toISOString(),
      runtimes: [runtime('claude-4')],
      credentials: [login('claude-4-login', { ended: ENDED, allowAutoMove: true })],
      tools: [tool('claude', true)],
    });
    let gone = false;
    const r = rig(two, onDead(['f0']), {
      facts: () => (gone ? alone : two),
      move: () => {
        throw new Error('the relaunch failed');
      },
    });
    const fleet = [ferret('f0', 'claude-4-wrapper')];

    // Act
    await r.service.run({ fleet, config: config(), nowMs: NOW });
    gone = true;
    await r.service.run({ fleet, config: config(), nowMs: NOW + DAY / 12 });
    await r.service.run({ fleet, config: config(), nowMs: NOW + DAY / 6 });

    // Assert: the login's end is Logins' one item, so the owner hears nothing per ferret, and the lead one report.
    should(r.notices).be.empty();
    should(new Set(r.leads.map(request => request.causeKey)).size).equal(1);
    should(r.leads[0]?.leadOnly).equal(true);
  });
});

describe('ONE question for a login that ended, not one per ferret', () => {
  const names = ids(10);
  const fleet = names.map(name => ferret(name, 'claude-4-wrapper'));
  const unmarked = (): WardenConfig => config();

  it('should ask the owner ONE question for ten ferrets of one ended login, and tell each other lead ONE line, once', async () => {
    // Arrange
    const r = rig(world(), onDead(names));

    // Act
    await r.service.run({ fleet, config: unmarked(), nowMs: NOW });
    await r.service.run({ fleet, config: unmarked(), nowMs: NOW + 60_000 });
    await r.service.run({ fleet, config: unmarked(), nowMs: NOW + 120_000 });

    // Assert
    should(r.moves).deepEqual([]);
    should(r.proposed).have.length(1);
    // The first ferret's own line (its login does not allow the move) and one per ferret that waits behind the question: the same keys at every look.
    should(new Set(r.leads.map(lead => lead.causeKey)).size).equal(10);
    should(r.leads.filter(lead => lead.causeKey.includes(':waits:open:')).length % 9).equal(0);
    // The ferrets that wait behind the question are no second notice to the owner ("4 ferrets could not switch logins"): their lines are for the lead alone.
    should(r.leads.filter(lead => lead.causeKey.includes(':waits:')).every(lead => lead.leadOnly === true)).be.true();
    should(r.notices).deepEqual([]);
  });

  it('should move all ten onto the login the owner said Yes to, each ONCE, and ask nothing more', async () => {
    // Arrange: the question is asked, then answered Yes for the ferret it was about
    const r = rig(world(), onDead(names));
    await r.service.run({ fleet, config: unmarked(), nowMs: NOW });
    const asked = r.proposed[0]?.proposal as MoveProposal;

    // Act
    const answered = await r.service.approve(asked, unmarked(), NOW + 30_000, 'A1');
    for (let look = 1; look <= 8; look++)
      await r.service.run({ fleet, config: unmarked(), nowMs: NOW + 60_000 * look });

    // Assert
    should(answered).equal('moved');
    should(r.moves).have.length(10);
    should(new Set(r.moves.map(move => move.sessionId)).size).equal(10);
    should(new Set(r.moves.map(move => move.agent))).deepEqual(new Set([asked.to]));
    should(r.proposed).have.length(1);
  });

  it('should leave all ten where they are after a No, and ask nothing again until the login is signed in and ended anew', async () => {
    // Arrange
    const first = rig(world(), onDead(names));
    await first.service.run({ fleet, config: unmarked(), nowMs: NOW });
    const said = rig(world(), onDead(names), { ledger: first.ledger, standing: first.proposed, rejected: true });

    // Act
    for (let look = 1; look <= 3; look++)
      await said.service.run({ fleet, config: unmarked(), nowMs: NOW + 60_000 * look });
    const again = rig(
      world({ dead: { ended: { ...ENDED, signIn: 4, since: new Date(NOW + DAY - 3_600_000).toISOString() } } }),
      onDead(names),
      {
        ledger: said.ledger,
        standing: [],
      },
    );
    await again.service.run({ fleet, config: unmarked(), nowMs: NOW + DAY });

    // Assert
    should(said.moves).deepEqual([]);
    should(
      said.leads.filter(lead => lead.causeKey.includes(':waits:no:')).every(lead => lead.leadOnly === true),
    ).be.true();
    should(said.notices).deepEqual([]);
    should(said.proposed.length).equal(1);
    should(again.moves).deepEqual([]);
    should(again.proposed).have.length(1);
  });

  it('should still be ONE question after a restart of the Warden in between', async () => {
    // Arrange
    const before = rig(world(), onDead(names));
    await before.service.run({ fleet, config: unmarked(), nowMs: NOW });

    // Act: a new service on the same ledger, the question still open
    const after = rig(world(), onDead(names), { ledger: before.ledger, standing: before.proposed });
    await after.service.run({ fleet, config: unmarked(), nowMs: NOW + 60_000 });

    // Assert
    should(after.proposed).have.length(1);
    should(after.moves).deepEqual([]);
  });

  it('should close the question by itself when the login is signed in again before the owner answered, and a Yes in that minute moves nothing', async () => {
    // Arrange
    const r = rig(world(), onDead(names));
    await r.service.run({ fleet, config: unmarked(), nowMs: NOW });
    const asked = r.proposed[0]?.proposal as MoveProposal;
    const alive = world({ dead: { ended: undefined } });

    // Act: the same service, now reading the login alive
    const back = rig(alive, onDead(names), { ledger: r.ledger, standing: r.proposed });
    await back.service.run({ fleet, config: unmarked(), nowMs: NOW + 60_000 });
    const yes = await back.service.approve(asked, unmarked(), NOW + 61_000, 'A1');

    // Assert
    should(back.withdrawn).have.length(1);
    should(back.moves).deepEqual([]);
    should(yes).have.property('refused');
    should((yes as { refused: string }).refused).containEql('works again');
  });

  it('should keep the No for the login and its end after the ferret it was asked about is gone, and ask nothing new', async () => {
    // Arrange: asked, answered No while the ferret was there
    const first = rig(world(), onDead(names));
    await first.service.run({ fleet, config: unmarked(), nowMs: NOW });
    const said = rig(world(), onDead(names), { ledger: first.ledger, standing: first.proposed, rejected: true });
    await said.service.run({ fleet, config: unmarked(), nowMs: NOW + 60_000 });
    await said.service.run({ fleet, config: unmarked(), nowMs: NOW + 120_000 });

    // Act: the asked ferret has stopped; the nine others still stand on the login
    const rest = names.slice(1);
    const gone = rig(world(), onDead(rest), { ledger: said.ledger, standing: [] });
    for (let look = 3; look <= 5; look++)
      await gone.service.run({ fleet: fleet.slice(1), config: unmarked(), nowMs: NOW + 60_000 * look });

    // Assert
    should((said.ledger as AutoMoveMemory).loginNo).not.be.undefined();
    should(gone.proposed).deepEqual([]);
    should(gone.moves).deepEqual([]);
  });

  it('should move nothing by the marks after a No, though a fresh number would now allow it', async () => {
    // Arrange: both logins marked, the target's number old: the question is asked, the owner says No
    const base = world();
    const marked = (ageMs: number) =>
      ({
        ...base,
        credentials: base.credentials.map(each =>
          ['claude-4-login', 'claude-2-login', 'claude-3-login'].includes(each.id)
            ? {
                ...each,
                allowAutoMove: true as const,
                ...(each.id === 'claude-4-login'
                  ? {}
                  : { usage: { ...measured(20).usage, at: new Date(NOW - ageMs).toISOString() } }),
              }
            : each,
        ),
      }) as ReturnType<typeof world>;
    const old = rig(base, onDead(names), { facts: () => marked(5 * 60_000) });
    await old.service.run({ fleet, config: unmarked(), nowMs: NOW });
    const said = rig(base, onDead(names), {
      ledger: old.ledger,
      standing: old.proposed,
      rejected: true,
      facts: () => marked(5 * 60_000),
    });
    await said.service.run({ fleet, config: unmarked(), nowMs: NOW + 60_000 });

    // Act: a minute later the numbers are fresh
    const fresh = rig(base, onDead(names), { ledger: said.ledger, standing: [], facts: () => marked(0) });
    for (let look = 2; look <= 4; look++)
      await fresh.service.run({ fleet, config: unmarked(), nowMs: NOW + 60_000 * look });

    // Assert
    should(old.proposed).have.length(1);
    should(fresh.moves).deepEqual([]);
    should(fresh.proposed).deepEqual([]);
  });

  it('should ask again, with a question of its own, when the login read alive once and ended again with the SAME sign-in', async () => {
    // Arrange: asked, then read alive (the question is closed), then ended again with the same sign-in counter
    const first = rig(world(), onDead(names));
    await first.service.run({ fleet, config: unmarked(), nowMs: NOW });
    const alive = rig(world({ dead: { ended: undefined } }), onDead(names), {
      ledger: first.ledger,
      standing: first.proposed,
    });
    await alive.service.run({ fleet, config: unmarked(), nowMs: NOW + 60_000 });

    // Act
    const again = rig(world(), onDead(names), { ledger: alive.ledger, standing: [] });
    await again.service.run({ fleet, config: unmarked(), nowMs: NOW + 120_000 });

    // Assert: a new question, whose raise key differs from the closed one's
    should(alive.withdrawn).have.length(1);
    should(again.proposed).have.length(1);
    should(again.proposed[0]?.proposal.episode).not.equal(first.proposed[0]?.proposal.episode);
  });

  it('should keep the question open when Asks cannot be read or the closing fails, and ask nothing new', async () => {
    // Arrange
    const first = rig(world(), onDead(names));
    await first.service.run({ fleet, config: unmarked(), nowMs: NOW });

    // Act: Asks unreadable at a look; the login alive but the closing fails at another
    const unread = rig(world(), onDead(names), {
      ledger: first.ledger,
      standing: first.proposed,
      approvalsThrow: true,
    });
    await unread.service.run({ fleet, config: unmarked(), nowMs: NOW + 60_000 });
    const stuck = rig(world({ dead: { ended: undefined } }), onDead(names), {
      ledger: first.ledger,
      standing: first.proposed,
      withdrawThrow: true,
    });
    await stuck.service.run({ fleet, config: unmarked(), nowMs: NOW + 120_000 });

    // Assert
    should(unread.proposed).have.length(1);
    should((unread.ledger as AutoMoveMemory).loginNo).be.undefined();
    should(stuck.withdrawn).deepEqual([]);
    should((stuck.ledger as AutoMoveMemory).sessions.f0?.proposed).not.be.undefined();
  });

  it('should take the No for the end named by its raise key only, and never an older end for this one', async () => {
    // Arrange: a No whose key names the sign-in the login has now, and one that names an older sign-in
    const rejected = (episode: string) => ({
      sessions: {
        f0: {
          proposed: {
            at: new Date(NOW).toISOString(),
            from: 'claude-4-wrapper',
            trigger: 'login_ended',
            raiseKey: `warden-move.f0.claude-4-wrapper.claude-2-wrapper.login_ended.${episode}`,
            rejected: true,
            rejectedAt: new Date(NOW + 1_000).toISOString(),
          },
        },
      },
    });

    // Act
    const current = rig(world(), onDead(names), { ledger: rejected('e3') });
    await current.service.run({ fleet, config: unmarked(), nowMs: NOW + 60_000 });
    const older = rig(world(), onDead(names), { ledger: rejected('e2') });
    await older.service.run({ fleet, config: unmarked(), nowMs: NOW + 60_000 });

    // Assert
    should(Object.keys((current.ledger as AutoMoveMemory).loginNo ?? {})).deepEqual(['claude-4-wrapper|e3']);
    should((older.ledger as AutoMoveMemory).loginNo).be.undefined();
  });

  it('should ask the one question for the terminal’s own sign-in like for any other login that is not marked', async () => {
    // Arrange: the only other login is the terminal's own
    const base = world();
    const hostOnly = {
      ...base,
      runtimes: [
        ...base.runtimes.filter(each => each.credential.id === 'claude-4-login'),
        runtime('claude-host', { credential: { id: 'claude-host-login', store: 'host' } }),
      ],
      credentials: [
        login('claude-4-login', { ended: ENDED }),
        login('claude-host-login', { store: 'host', ...measured(20) }),
      ],
    } as ReturnType<typeof world>;
    const r = rig(hostOnly, onDead(['f0']));

    // Act
    await r.service.run({ fleet: [ferret('f0', 'claude-4-wrapper')], config: unmarked(), nowMs: NOW });
    await r.service.run({ fleet: [ferret('f0', 'claude-4-wrapper')], config: unmarked(), nowMs: NOW + 60_000 });

    // Assert
    should(r.proposed.map(entry => entry.proposal.to)).deepEqual(['claude-host-wrapper']);
    should(r.moves).deepEqual([]);
  });

  for (const [what, usage] of [
    ['29 minutes old', { ...measured(20).usage, at: new Date(NOW - 29 * 60_000).toISOString() }],
    ['never read', undefined],
  ] as const) {
    it(`should ask the one question for the terminal’s own sign-in, and move nothing, also when both logins are marked and its number is ${what}`, async () => {
      // Arrange: the only other login is the terminal's own, and both logins are marked
      const base = world();
      const hostOnly = {
        ...base,
        runtimes: [
          ...base.runtimes.filter(each => each.credential.id === 'claude-4-login'),
          runtime('claude-host', { credential: { id: 'claude-host-login', store: 'host' } }),
        ],
        credentials: [
          login('claude-4-login', { ended: ENDED, allowAutoMove: true as const }),
          login('claude-host-login', {
            store: 'host',
            allowAutoMove: true as const,
            ...(usage === undefined ? {} : { usage: usage as FleetCredentialView['usage'] }),
          }),
        ],
      } as ReturnType<typeof world>;
      const r = rig(hostOnly, onDead(['f0']));

      // Act
      await r.service.run({ fleet: [ferret('f0', 'claude-4-wrapper')], config: config(), nowMs: NOW });

      // Assert
      should(r.proposed.map(entry => entry.proposal.to)).deepEqual(['claude-host-wrapper']);
      should(r.moves).deepEqual([]);
    });
  }
});

describe("the owner's Yes of THIS end moves a ferret that holds an OLDER end's No (by the end, never by the clock)", () => {
  const two = ['f0', 'f1', 'f2'];
  const fleet = two.map(name => ferret(name, 'claude-4-wrapper'));
  const unmarked = (): WardenConfig => config();
  const endedAt = (signIn: number, at: number) =>
    world({ dead: { ended: { ...ENDED, signIn, since: new Date(at).toISOString() } } });
  const iso = (ms: number) => new Date(ms).toISOString();

  /** The login's own story over a few looks: the same Asks rows, the same ledger and the same places of the ferrets at every look. */
  function scene(story: { jobsOf?: (sessionId: string) => readonly { pid: number; command: string }[] } = {}) {
    const waitsFile = { current: { format: 1, waits: {}, ranOut: {} } as ApprovedWaitsFile };
    const rows: ApprovalRow[] = [];
    let at = NOW;
    let last: Rig | undefined;
    const moves: { sessionId: string; agent: string }[] = [];
    const told: string[] = [];
    const step = async (facts: ReturnType<typeof world>, nowMs: number): Promise<Rig> => {
      at = nowMs;
      const r = rig(facts, last === undefined ? onDead(two) : Object.fromEntries(last.agents), {
        rows,
        rowAt: () => at,
        ...(story.jobsOf === undefined ? {} : { jobsOf: story.jobsOf, waitsFile }),
        ...(last === undefined ? {} : { ledger: last.ledger, standing: last.proposed }),
      });
      const out = await r.service.run({ fleet, config: unmarked(), nowMs });
      moves.push(...r.moves);
      for (const action of out.actions) told.push(`${action.sessionId}|${action.outcome}|${action.detail ?? ''}`);
      last = r;
      return r;
    };
    /** The owner's Yes to the question `askId` is about. */
    const answerYes = async (proposal: MoveProposal, askId: string, nowMs: number) => {
      const r = last as Rig;
      const before = r.moves.length;
      const answered = await r.service.approve(proposal, unmarked(), nowMs, askId);
      // A Yes that waits for jobs closes its ask: Asks then reads it as ONE answered Yes.
      if (answered === 'waiting') (rows.find(each => each.askId === askId) as ApprovalRow).answered = true;
      moves.push(...r.moves.slice(before));
      return { answered, proposal };
    };
    /** The owner's Yes to the open question about `sessionId`. */
    const yes = async (r: Rig, sessionId: string, nowMs: number) => {
      const proposal = r.proposed.find(entry => entry.sessionId === sessionId)?.proposal as MoveProposal;
      const row = rows.find(each => each.sessionId === sessionId && each.rejected !== true) as ApprovalRow;
      return await answerYes(proposal, row.askId, nowMs);
    };
    const no = (sessionId: string, nowMs: number) => {
      const row = rows.find(each => each.sessionId === sessionId && each.rejected !== true) as ApprovalRow;
      row.rejected = true;
      row.rejectedAt = iso(nowMs);
    };
    /** The owner's Yes to a question about `sessionId` that Asks holds for this end (made here when the Warden asked nothing: a question stood open). */
    const yesToNewQuestion = async (sessionId: string, episode: string, nowMs: number) => {
      const proposal: MoveProposal = {
        sessionId,
        from: 'claude-4-wrapper',
        to: 'claude-2-wrapper',
        trigger: 'login_ended',
        episode,
      };
      const askId = `Y${String(rows.length + 1)}`;
      rows.push({
        sessionId,
        from: proposal.from,
        askId,
        raiseKey: proposalKey(proposal) ?? '',
        at: iso(nowMs - 1_000),
        trigger: 'login_ended',
      });
      return await answerYes(proposal, askId, nowMs);
    };
    return { rows, step, yes, yesToNewQuestion, answerYes, no, moves, told, last: () => last as Rig, waitsFile };
  }

  /** The order faiga saw: the login ends, A is asked and the answer is No; it is signed in again and ends AGAIN; B is asked and the answer is Yes. */
  async function faigasOrder(options: { limit?: 'early' | 'late' | 'untimed'; story?: ReturnType<typeof scene> } = {}) {
    const s = options.story ?? scene();
    const first = await s.step(world(), NOW);
    if (options.limit !== undefined) {
      // the question about A was about a usage LIMIT of this ferret, not about the end of the login
      const row = s.rows.find(each => each.sessionId === 'f0') as { raiseKey: string; trigger: string };
      row.raiseKey =
        proposalKey({
          sessionId: 'f0',
          from: 'claude-4-wrapper',
          to: 'claude-2-wrapper',
          trigger: 'rate_limited',
          episode: 'r1765200000',
        }) ?? '';
      row.trigger = 'rate_limited';
    }
    if (options.limit !== 'late') s.no('f0', NOW + 30_000);
    if (options.limit === 'untimed')
      delete (s.rows.find(each => each.sessionId === 'f0') as { rejectedAt?: string }).rejectedAt;
    await s.step(world(), NOW + 60_000);
    await s.step(world({ dead: { ended: undefined } }), NOW + 2 * 3_600_000);
    const again = await s.step(endedAt(4, NOW + DAY - 3_600_000), NOW + DAY);
    return { s, again, first };
  }

  it('should move A onto the login B was moved to, after "No" for end 1 and "Yes" for end 2', async () => {
    const { s, again } = await faigasOrder();
    should(again.proposed.map(entry => entry.sessionId)).deepEqual(['f0', 'f1']);
    const answered = await s.yes(again, 'f1', NOW + DAY + 30_000);
    const target = answered.proposal.to;
    await s.step(endedAt(4, NOW + DAY - 3_600_000), NOW + DAY + 60_000);
    await s.step(endedAt(4, NOW + DAY - 3_600_000), NOW + DAY + 120_000);
    should(answered.answered).equal('moved');
    should(s.moves.map(move => move.sessionId).sort()).deepEqual(['f0', 'f1', 'f2']);
    should(new Set(s.moves.map(move => move.agent))).deepEqual(new Set([target]));
    // nobody was asked a second time
    should(s.rows.filter(row => row.raiseKey.includes('.e4')).map(row => row.sessionId)).deepEqual(['f1']);
  });

  it('should let an EARLIER No to a usage-limit question give way: the login ends, B answers Yes, A moves too', async () => {
    const { s, again } = await faigasOrder({ limit: 'early' });
    await s.yes(again, 'f1', NOW + DAY + 30_000);
    await s.step(endedAt(4, NOW + DAY - 3_600_000), NOW + DAY + 60_000);
    await s.step(endedAt(4, NOW + DAY - 3_600_000), NOW + DAY + 120_000);
    should(s.moves.map(move => move.sessionId).sort()).deepEqual(['f0', 'f1', 'f2']);
  });

  it('should keep a No to a usage-limit question given AFTER the Yes (the question stood open when the login ended)', async () => {
    const { s } = await faigasOrder({ limit: 'late' });
    await s.yesToNewQuestion('f1', 'e4', NOW + DAY + 30_000);
    s.no('f0', NOW + DAY + 45_000);
    await s.step(endedAt(4, NOW + DAY - 3_600_000), NOW + DAY + 60_000);
    await s.step(endedAt(4, NOW + DAY - 3_600_000), NOW + DAY + 120_000);
    should(s.moves.map(move => move.sessionId)).not.containEql('f0');
    // the one line under Recent actions was told for this end (while the question stood open), never silence
    should(s.told.some(line => line.startsWith('f0|held|'))).be.true();
  });

  it('should keep a No to a usage-limit question whose time cannot be read, or is the very time of the Yes', async () => {
    const untimed = await faigasOrder({ limit: 'untimed' });
    await untimed.s.yes(untimed.again, 'f1', NOW + DAY + 30_000);
    await untimed.s.step(endedAt(4, NOW + DAY - 3_600_000), NOW + DAY + 60_000);
    should(untimed.s.moves.map(move => move.sessionId)).not.containEql('f0');
    const same = await faigasOrder({ limit: 'late' });
    await same.s.yesToNewQuestion('f1', 'e4', NOW + DAY + 30_000);
    same.s.no('f0', NOW + DAY + 30_000);
    await same.s.step(endedAt(4, NOW + DAY - 3_600_000), NOW + DAY + 60_000);
    should(same.s.moves.map(move => move.sessionId)).not.containEql('f0');
  });

  it('should ask and move nothing when end 2 was not answered at all (the old No is not an answer)', async () => {
    const { s, again } = await faigasOrder();
    await s.step(endedAt(4, NOW + DAY - 3_600_000), NOW + DAY + 60_000);
    should(s.moves).deepEqual([]);
    should(again.proposed.map(entry => entry.sessionId)).deepEqual(['f0', 'f1']);
    should(s.told.some(line => line.startsWith('f0|held|') && line.includes('No'))).be.true();
  });

  it('should keep a No of THIS end: it holds the ferret and everybody, also after a Yes of the same end, and says why under Recent actions', async () => {
    const s = scene();
    const first = await s.step(endedAt(4, NOW), NOW);
    s.no('f0', NOW + 30_000);
    await s.step(endedAt(4, NOW), NOW + 60_000);
    // the Yes of the same end (a question the owner answered later for another ferret)
    s.rows.push({
      sessionId: 'f1',
      from: 'claude-4-wrapper',
      askId: 'A9',
      raiseKey:
        proposalKey({
          sessionId: 'f1',
          from: 'claude-4-wrapper',
          to: 'claude-2-wrapper',
          trigger: 'login_ended',
          episode: 'e4',
        }) ?? '',
      at: iso(NOW + 90_000),
      trigger: 'login_ended',
    });
    const said = (
      await s.answerYes(
        { sessionId: 'f1', from: 'claude-4-wrapper', to: 'claude-2-wrapper', trigger: 'login_ended', episode: 'e4' },
        'A9',
        NOW + 100_000,
      )
    ).answered;
    for (let look = 2; look <= 4; look++) await s.step(endedAt(4, NOW), NOW + 60_000 * look + 100_000);
    should(first.proposed.map(entry => entry.sessionId)).deepEqual(['f0']);
    should(said).equal('moved');
    should(s.moves.map(move => move.sessionId)).deepEqual(['f1']);
    should(s.told.some(line => line.startsWith('f0|held|') && line.includes('No'))).be.true();
  });

  it("should keep a No given AFTER the Yes of the same end: the ferret's own No of this end holds", async () => {
    const { s, again } = await faigasOrder();
    await s.yes(again, 'f1', NOW + DAY + 30_000);
    // A's No of end 1 is now ALSO a No of end 2: its row names the end it was given for
    const row = s.rows.find(each => each.sessionId === 'f0') as ApprovalRow;
    (row as { raiseKey: string }).raiseKey =
      proposalKey({
        sessionId: 'f0',
        from: 'claude-4-wrapper',
        to: 'claude-2-wrapper',
        trigger: 'login_ended',
        episode: 'e4',
      }) ?? '';
    await s.step(endedAt(4, NOW + DAY - 3_600_000), NOW + DAY + 60_000);
    await s.step(endedAt(4, NOW + DAY - 3_600_000), NOW + DAY + 120_000);
    should(s.moves.map(move => move.sessionId)).not.containEql('f0');
    should(s.told.some(line => line.startsWith('f0|held|') && line.includes('No'))).be.true();
  });

  it('should hold a ferret whose No cannot be checked (Asks shows no row for it), with a line saying so', async () => {
    const { s, again } = await faigasOrder();
    await s.yes(again, 'f1', NOW + DAY + 30_000);
    s.rows.splice(0, 1);
    await s.step(endedAt(4, NOW + DAY - 3_600_000), NOW + DAY + 60_000);
    await s.step(endedAt(4, NOW + DAY - 3_600_000), NOW + DAY + 120_000);
    should(s.moves.map(move => move.sessionId)).not.containEql('f0');
    should(s.told.some(line => line.startsWith('f0|held|'))).be.true();
  });

  it('should count a question key with the counter of a later question (e2-w1) as the SAME end: a No to e2-w1 holds when the Yes is for e2', () => {
    // Arrange
    const subject = {
      id: 'f0',
      agent: 'claude-4-wrapper',
      harness: 'claude' as const,
      mode: 'auto' as const,
      trigger: 'login_ended' as const,
      signIn: 2,
    };
    const yes = withLoginYes(EMPTY_AUTO_MOVE_MEMORY, 'claude-4-wrapper|e2', 'claude-2-wrapper', NOW);
    const noOf = (episode: string) => ({
      raiseKey:
        proposalKey({
          sessionId: 'f0',
          from: 'claude-4-wrapper',
          to: 'claude-2-wrapper',
          trigger: 'login_ended',
          episode,
        }) ?? '',
    });

    // Act / Assert: the same end (with its counter, with the stay's suffix) never gives way; an older end does
    should(yesOverOlderNo(yes, subject, noOf('e2-w1'), 'claude-2-wrapper')).be.false();
    should(yesOverOlderNo(yes, subject, noOf('e2-s5-w2'), 'claude-2-wrapper')).be.false();
    should(yesOverOlderNo(yes, subject, noOf('e1-w1'), 'claude-2-wrapper')).be.true();
  });

  it('should follow the rule of the end for another ferret while one Yes waits for jobs: an older No gives way, and the waiting ferret moves once when its jobs end', async () => {
    // Arrange: f1 has a background job; its Yes for end 2 waits; f0 holds an EARLIER No to a limit question
    const jobs = new Set(['f1']);
    const s = scene({ jobsOf: id => (jobs.has(id) ? [{ pid: 7, command: 'bun run dev' }] : []) });
    const { again } = await faigasOrder({ limit: 'early', story: s });
    const said = await s.yes(again, 'f1', NOW + DAY + 30_000);

    // Act
    await s.step(endedAt(4, NOW + DAY - 3_600_000), NOW + DAY + 60_000);
    await s.step(endedAt(4, NOW + DAY - 3_600_000), NOW + DAY + 120_000);
    const whileWaiting = s.moves.map(move => move.sessionId).sort();
    jobs.delete('f1');
    await s.step(endedAt(4, NOW + DAY - 3_600_000), NOW + DAY + 180_000);
    await s.step(endedAt(4, NOW + DAY - 3_600_000), NOW + DAY + 240_000);

    // Assert
    should(said.answered).equal('waiting');
    should(whileWaiting).deepEqual(['f0', 'f2']);
    should(s.moves.map(move => move.sessionId).sort()).deepEqual(['f0', 'f1', 'f2']);
    should(Object.keys(s.waitsFile.current.waits)).deepEqual([]);
  });

  it('should keep a No given after the Yes where the Yes waits for jobs: the ferret with the later No stays, the waiting one moves', async () => {
    // Arrange
    const jobs = new Set(['f1']);
    const s = scene({ jobsOf: id => (jobs.has(id) ? [{ pid: 7, command: 'bun run dev' }] : []) });
    await faigasOrder({ limit: 'late', story: s });
    const said = await s.yesToNewQuestion('f1', 'e4', NOW + DAY + 30_000);
    s.no('f0', NOW + DAY + 45_000);

    // Act
    await s.step(endedAt(4, NOW + DAY - 3_600_000), NOW + DAY + 60_000);
    jobs.delete('f1');
    await s.step(endedAt(4, NOW + DAY - 3_600_000), NOW + DAY + 120_000);
    await s.step(endedAt(4, NOW + DAY - 3_600_000), NOW + DAY + 180_000);

    // Assert
    should(said.answered).equal('waiting');
    should(s.moves.map(move => move.sessionId)).not.containEql('f0');
    should(s.moves.map(move => move.sessionId)).containEql('f1');
  });

  it('should hold a ferret with a question still open, whatever the Yes of the later end says', async () => {
    const s = scene();
    await s.step(world(), NOW);
    // the question about f0 is never answered; the login is signed in and ends again; another ferret's question is answered Yes
    await s.step(world({ dead: { ended: undefined } }), NOW + 2 * 3_600_000);
    const again = await s.step(endedAt(4, NOW + DAY - 3_600_000), NOW + DAY);
    const open = s.rows.filter(row => row.sessionId === 'f0' && row.rejected !== true).length;
    if (!again.proposed.some(entry => entry.sessionId === 'f1')) return;
    await s.yes(again, 'f1', NOW + DAY + 30_000);
    await s.step(endedAt(4, NOW + DAY - 3_600_000), NOW + DAY + 60_000);
    should(open).equal(1);
    should(s.moves.map(move => move.sessionId)).not.containEql('f0');
  });
});
