import { describe, it } from 'bun:test';
import should from 'should';
import { DEFAULT_WARDEN_CONFIG, type WardenConfig } from '../../daemon/lib/protocol.ts';
import type { AgentJob, FleetCredentialView } from '../../daemon/lib/foreign.ts';
import {
  type AutoMoveMemory,
  type AutoMoveSessionMemory,
  EMPTY_AUTO_MOVE_MEMORY,
  endKey,
  type LoginEndRecord,
  recordMove,
} from '../../daemon/lib/auto-move.ts';
import { WardenAutoMoveService } from '../../daemon/lib/auto-move-service.ts';
import { MovePreflightRefusal, moveNeverSucceeds, retryableMoveRefusal } from '../../daemon/lib/move-retry.ts';
import { reportLimitStop, type LimitStopPort } from '../../daemon/lib/auto-move-limit-stop.ts';
import type { LeadOutcome, LeadRequest } from '../../daemon/lib/lead-teller.ts';
import type { StopInput } from '../../contract/stops.ts';
import type { MoveProposal } from '../../daemon/lib/move-proposal.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { credential, facts, runtime, tool } from '../support/pack.ts';

/** The lead hears why a ferret was not moved, or cannot be: the real sentence, once, and what it can do. */

const NOW = Date.parse('2026-12-18T18:00:00.000Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const FACTS_NOW = new Date(NOW).toISOString();

const config = (
  autoMove: Partial<WardenConfig['autoMove']> = {},
  resume = false,
  when: WardenConfig['autoMove']['when'] = ['rate_limited', 'budget_exceeded'],
): WardenConfig => ({
  ...DEFAULT_WARDEN_CONFIG,
  mayActAlone: { ...DEFAULT_WARDEN_CONFIG.mayActAlone, resume },
  autoMove: { ...DEFAULT_WARDEN_CONFIG.autoMove, enabled: true, when, ...autoMove },
});

const limited = (resetAt?: number, agent = 'claude-a-wrapper'): WardenSessionView =>
  ({
    config: { id: 's1', mode: 'auto', agent, harness: 'claude', model: 'exact-model' },
    state: { status: 'rate_limited', ...(resetAt === undefined ? {} : { quota: { resetAt } }) },
    hasLiveMonitor: true,
  }) as WardenSessionView;

const marked = (id: string, extra: Partial<FleetCredentialView> = {}): FleetCredentialView =>
  credential(id, { allowAutoMove: true, usage: { fiveHour: { usedPercent: 10 }, weekly: {} }, ...extra });

/** a and b both marked "Allow automatic moves", b measured now. */
const markedPair = facts({
  now: FACTS_NOW,
  runtimes: [runtime('claude-a'), runtime('claude-b')],
  credentials: [marked('claude-a-login'), marked('claude-b-login')],
  tools: [tool('claude', true)],
});

/** a alone marked: b is a stranger the owner has not allowed. */
const unmarkedPair = facts({
  now: FACTS_NOW,
  runtimes: [runtime('claude-a'), runtime('claude-b')],
  credentials: [
    marked('claude-a-login'),
    credential('claude-b-login', { usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
  ],
  tools: [tool('claude', true)],
});

/** b was never read: it has no usage number at all. */
const unreadPair = facts({
  now: FACTS_NOW,
  runtimes: [runtime('claude-a'), runtime('claude-b')],
  credentials: [marked('claude-a-login'), marked('claude-b-login', { usage: { fiveHour: {}, weekly: {} } })],
  tools: [tool('claude', true)],
});

/** Every other login is switched off: no login can take it. */
const nowhere = facts({
  now: FACTS_NOW,
  runtimes: [runtime('claude-a'), runtime('claude-b', { disabled: { source: 'runtime' } })],
  credentials: [credential('claude-a-login'), credential('claude-b-login')],
  tools: [tool('claude', true)],
});

/** Nothing can take it, and a second runtime of its own login is among the logins that were looked at (it shares the quota). */
const sharedLogin = facts({
  now: FACTS_NOW,
  runtimes: [
    runtime('claude-a'),
    runtime('claude-a2', { credential: { id: 'claude-a-login', store: 'ferretry' } }),
    runtime('claude-b', { disabled: { source: 'runtime' } }),
  ],
  credentials: [credential('claude-a-login'), credential('claude-b-login')],
  tools: [tool('claude', true)],
});

const job: AgentJob = { pid: 4242, command: 'bun run dev' };

/** The owner approved this one: the approval path carries it out. */
const approvedProposal: MoveProposal = {
  sessionId: 's1',
  from: 'claude-a-wrapper',
  to: 'claude-b-wrapper',
  trigger: 'rate_limited',
  episode: 'r1',
};

interface Options {
  readonly mask?: (text: string) => Promise<string>;
  readonly facts?: () => Promise<ReturnType<typeof facts>>;
  readonly jobs?: readonly AgentJob[];
  /** The job read itself fails (port absent, Ferrets error). */
  readonly jobsError?: Error;
  readonly survivors?: readonly AgentJob[];
  readonly move?: () => Promise<void>;
  readonly resume?: () => Promise<void>;
  readonly propose?: () => 'raised' | { readonly refused: string };
  readonly ledger?: unknown;
  readonly hold?: string;
  readonly noLead?: boolean;
  /** The stops ladder's door: a ferret cut at its limit that no login can take is reported there first. */
  readonly stops?: LimitStopPort;
  readonly agentOf?: (sessionId: string) => string | undefined;
  /** The owner already holds an open approval ("A1") for claude-a: what an approved move is answering. */
  readonly approved?: boolean;
  /** What Asks answers about the approvals on claude-a, instead of the ones this rig raised. */
  readonly approvals?: () => { readonly open: number; readonly rejected: boolean; readonly approval?: ApprovalRow };
}
type ApprovalRow = NonNullable<AutoMoveSessionMemory['proposed']>;

function rig(options: Options = {}) {
  const told: LeadRequest[] = [];
  const proposed: MoveProposal[] = [];
  const raised: NonNullable<AutoMoveSessionMemory['proposed']>[] =
    options.approved === true
      ? [{ askId: 'A1', at: new Date(NOW - HOUR).toISOString(), from: 'claude-a-wrapper', trigger: 'rate_limited' }]
      : [];
  const notices: string[] = [];
  const keys = new Set<string>();
  const agents = new Map([['s1', 'claude-a-wrapper']]);
  let ledger: unknown = options.ledger;
  const service = new WardenAutoMoveService({
    ...(options.mask === undefined ? {} : { mask: options.mask }),
    facts: options.facts ?? (async () => markedPair),
    ownerHold: async () => options.hold,
    blockingJobs: async () => {
      if (options.jobsError !== undefined) throw options.jobsError;
      return options.jobs ?? [];
    },
    stopJobs: async () => ({ stopped: [], survivors: options.survivors ?? [] }),
    move: async (sessionId, request) => {
      await options.move?.();
      agents.set(sessionId, request.agent);
    },
    propose: async proposal => {
      proposed.push(proposal);
      const outcome = options.propose?.() ?? 'raised';
      if (outcome === 'raised' && !raised.some(row => row.from === proposal.from && row.trigger === proposal.trigger))
        raised.push({
          askId: 'A' + (raised.length + 1),
          at: new Date(NOW).toISOString(),
          from: proposal.from,
          trigger: proposal.trigger,
        });
      return outcome;
    },
    approvals: async (_sessionId, from, _sinceMs, askId) => {
      if (options.approvals !== undefined) return options.approvals();
      const rows = raised.filter(row => row.from === from && (askId === undefined || row.askId === askId));
      return { open: rows.length, rejected: false, ...(rows[0] === undefined ? {} : { approval: rows[0] }) };
    },
    resume: async () => {
      await options.resume?.();
    },
    launchOf: async () => ({ model: 'exact-model' }),
    agentOf: async sessionId => (options.agentOf === undefined ? agents.get(sessionId) : options.agentOf(sessionId)),
    ledger: {
      read: async () => ledger,
      write: async memory => {
        ledger = memory;
      },
    },
    notifyOwner: async notice => {
      // A keyed notice is ONE raise per key, as Asks' keyed raise makes it.
      if (notice.key !== undefined) {
        if (keys.has(notice.key)) return;
        keys.add(notice.key);
      }
      notices.push(notice.subject);
    },
    emit: async () => undefined,
    journal: { record: () => undefined },
    ...(options.stops === undefined ? {} : { stops: options.stops }),
    ...(options.noLead === true
      ? {}
      : {
          lead: async (request: LeadRequest): Promise<LeadOutcome> => {
            // The teller tells one report once: the same cause key and words are one report, however often it is offered.
            const same = (earlier: LeadRequest) =>
              earlier.causeKey === request.causeKey && JSON.stringify(earlier.cause) === JSON.stringify(request.cause);
            if (!told.some(same)) told.push(request);
            return 'lead';
          },
        }),
  });
  const run = async (fleet: readonly WardenSessionView[], settings = config(), nowMs = NOW) =>
    await service.run({ fleet, config: settings, nowMs });
  return { service, told, proposed, notices, agents, raised, run, ledger: () => ledger as AutoMoveMemory };
}

const why = (request: LeadRequest | undefined) =>
  request?.cause.kind === 'move_rejected' || request?.cause.kind === 'cannot_move' ? request.cause.why : undefined;

describe('a move that was only proposed: the lead hears why', () => {
  it('should distinguish a later episode on the same pair and its structured refusal reason', async () => {
    let current = unreadPair;
    const r = rig({ facts: async () => current });
    await r.run([limited(NOW + HOUR)]);
    await r.run([{ ...limited(), state: { status: 'running' } }]);
    // The owner's approval was answered and closed meanwhile (a standing one is never asked twice).
    r.raised.length = 0;
    current = unmarkedPair;
    await r.run([limited(NOW + 2 * HOUR)]);
    should(r.told).have.length(2);
    should(r.told[0]?.causeKey).not.equal(r.told[1]?.causeKey);
    should(why(r.told[0])).containEql({ code: 'no_fresh_reading' });
    should(why(r.told[1])).containEql({ code: 'not_allowed' });
  });
  it('should say the pair is not both marked "Allow automatic moves", and tell once however many sweeps see it', async () => {
    // Arrange
    const r = rig({ facts: async () => unmarkedPair });

    // Act
    await r.run([limited()]);
    await r.run([limited()], config(), NOW + MINUTE);
    await r.run([limited()], config(), NOW + 2 * MINUTE);

    // Assert
    should(r.told).have.length(1);
    should(r.told[0]).containEql({
      sessionId: 's1',
      causeKey: 'claude-a-wrapper->claude-b-wrapper:h499338:{"code":"not_allowed"}',
      ownerFallback: false,
    });
    should(r.told[0]?.cause).containEql({
      kind: 'move_rejected',
      from: 'claude-a-wrapper',
      to: 'claude-b-wrapper',
      because: 'claude-a-wrapper hit its usage limit',
    });
    should(why(r.told[0])).eql({ code: 'not_allowed' });
  });

  it('should say the target has no fresh reading, in the reading’s own words', async () => {
    // Arrange
    const r = rig({ facts: async () => unreadPair });

    // Act
    await r.run([limited()]);

    // Assert
    const reason = why(r.told[0]);
    should(reason).containEql({ code: 'no_fresh_reading' });
    should((reason as { reading: string }).reading).startWith('no fresh reading');
  });

  it('should tell the lead when the reset is known, and say the Warden resumes it there only if it may', async () => {
    // Arrange
    const reset = NOW + 2 * HOUR;
    const mayResume = rig({ facts: async () => unmarkedPair });
    const mayNot = rig({ facts: async () => unmarkedPair });

    // Act
    await mayResume.run([limited(reset)], config({}, true));
    await mayNot.run([limited(reset)], config({}, false));

    // Assert
    should(mayResume.told[0]?.cause).containEql({ resetAt: reset, resumesItself: true });
    should(mayNot.told[0]?.cause).containEql({ resetAt: reset });
    should(mayNot.told[0]?.cause).not.have.property('resumesItself');
  });

  it('should offer no reset time when the reset has already passed', async () => {
    // Arrange
    const r = rig({ facts: async () => unmarkedPair });

    // Act
    await r.run([limited(NOW - MINUTE)]);

    // Assert
    should(r.told[0]?.cause).not.have.property('resetAt');
  });

  it('should tell nobody when both logins are marked and the Warden simply moves it', async () => {
    // Arrange
    const r = rig();

    // Act
    const result = await r.run([limited()]);

    // Assert
    should(result.actions.map(action => action.outcome)).eql(['done']);
    should(r.told).have.length(0);
  });

  it('should say when the proposal could not be raised, once', async () => {
    // Arrange
    const r = rig({ facts: async () => unmarkedPair, propose: () => ({ refused: 'the board is full' }) });

    // Act
    await r.run([limited()]);
    await r.run([limited()], config(), NOW + MINUTE);

    // Assert
    should(r.told).have.length(1);
    should(why(r.told[0])).eql({
      code: 'proposal_refused',
      reason: 'the board is full',
    });
  });

  it('should behave exactly as before when there is no way to tell a lead', async () => {
    // Arrange
    const r = rig({ facts: async () => unmarkedPair, noLead: true });

    // Act
    const result = await r.run([limited()]);

    // Assert
    should(result.actions.map(action => action.outcome)).eql(['held']);
    should(r.proposed).have.length(1);
  });
});

describe('the owner said No, or approving it was refused: the lead hears it', () => {
  const proposal: MoveProposal = {
    sessionId: 's1',
    from: 'claude-a-wrapper',
    to: 'claude-b-wrapper',
    trigger: 'rate_limited',
    episode: 'r1',
  };

  it('should report one structured refusal when an approved move fails', async () => {
    const r = rig({
      approved: true,
      move: async () => {
        throw new Error('pane refused');
      },
    });
    await r.service.approve(proposal, config(), NOW, 'A1');
    should(r.told).have.length(1);
    should(why(r.told[0])).eql({ code: 'move_refused', to: proposal.to, reason: 'pane refused' });
  });

  it('should report jobs from an approved move once', async () => {
    const r = rig({ approved: true, jobs: [job] });
    await r.service.approve(proposal, config(), NOW, 'A1');
    should(r.told).have.length(1);
    should(why(r.told[0])).eql({ code: 'jobs', jobs: 'pid 4242 (bun)', approved: true });
  });

  it('should hear the owner’s No, once, in the words of the limit', async () => {
    // Arrange
    const r = rig();

    // Act
    await r.service.declined(proposal);
    await r.service.declined({ ...proposal, trigger: 'budget_exceeded' });
    await r.service.declined({ ...proposal, trigger: 'login_ended' });
    await r.service.declined({ ...proposal, trigger: 'verdict' });

    // Assert
    should(r.told.map(request => request.causeKey)).eql(
      Array(4).fill('claude-a-wrapper->claude-b-wrapper:r1:declined:{"code":"owner_declined"}'),
    );
    should(r.told.map(request => (request.cause as { because: string }).because)).eql([
      'claude-a-wrapper hit its usage limit',
      'claude-a-wrapper passed its hard spend budget on this machine',
      'claude-a-wrapper ended and needs signing in again',
      "the Warden's investigation found it stuck on claude-a-wrapper",
    ]);
    should(why(r.told[0])).eql({ code: 'owner_declined' });
    should(r.told[0]?.ownerFallback).equal(false);
  });

  it('should hear why an approved move was refused, and nothing when it was made', async () => {
    // Arrange: the ferret has since moved off claude-a.
    const gone = rig({ approved: true, agentOf: () => 'claude-c-wrapper' });
    const moved = rig({ approved: true });

    // Act
    const refused = await gone.service.approve(proposal, config(), NOW, 'A1');
    const done = await moved.service.approve(proposal, config(), NOW, 'A1');

    // Assert
    should(refused).eql({ refused: 'it is no longer on claude-a-wrapper, so it was not moved' });
    should(gone.told).have.length(1);
    should(gone.told[0]?.causeKey).startWith('claude-a-wrapper->claude-b-wrapper:r1:approve:');
    should(why(gone.told[0])).eql({
      code: 'refused',
      reason: 'it is no longer on claude-a-wrapper, so it was not moved',
      approved: true,
    });
    should(done).equal('moved');
    should(moved.told).have.length(0);
  });
});

describe('a ferret that cannot be moved: the lead hears why', () => {
  it('should mask provider detail before clipping an existing owner notice', async () => {
    const secret = 'PRIVATE_SENTINEL_'.repeat(30);
    const r = rig({
      mask: async text => text.replaceAll(secret, '[masked]'),
      move: async () => {
        throw new Error(secret);
      },
    });
    await r.run([limited()]);
    should(r.notices).have.length(1);
    should(r.notices[0]).not.containEql('PRIVATE_SENTINEL_');
    should(r.notices[0]).containEql('[masked]');
  });

  it('should preserve the refusal while emitting no raw owner notice if masking is unavailable', async () => {
    const r = rig({
      mask: async () => {
        throw new Error('vault unavailable');
      },
      move: async () => {
        throw new Error('private refusal');
      },
    });
    await r.run([limited()]);
    should(r.notices).have.length(0);
    should(r.told).have.length(1);
    should(why(r.told[0])).containEql({ code: 'move_refused' });
  });
  it('should say no login could take it, with every login tried, and the reset it waits for', async () => {
    // Arrange
    const reset = NOW + 3 * HOUR;
    const r = rig({ facts: async () => nowhere });

    // Act
    await r.run([limited(reset)], config({}, true));
    await r.run([limited(reset)], config({}, true), NOW + MINUTE);

    // Assert
    should(r.told).have.length(1);
    should(r.told[0]?.cause).containEql({ kind: 'cannot_move', from: 'claude-a-wrapper', resetAt: reset });
    should(why(r.told[0])).containEql({ code: 'no_login' });
    should((why(r.told[0]) as { tried: string }).tried).startWith('Tried');
    should(r.told[0]?.ownerFallback).equal(false);
    should(r.notices).have.length(1);
  });

  it('should say nothing about a reset when no reading gave one', async () => {
    // Arrange
    const r = rig({ facts: async () => nowhere });

    // Act
    await r.run([limited()]);

    // Assert
    should(r.told[0]?.cause).not.have.property('resetAt');
  });

  it('should hear that the hourly cap stopped a move, with how many moves and the most allowed', async () => {
    // Arrange
    const ledger = recordMove(EMPTY_AUTO_MOVE_MEMORY, 's1', NOW - 5 * MINUTE);
    const r = rig({ ledger });

    // Act
    await r.run([limited()], config({ maxMovesPerHour: 1 }));
    await r.run([limited()], config({ maxMovesPerHour: 1 }), NOW + MINUTE);

    // Assert
    should(r.told).have.length(1);
    should(why(r.told[0])).eql({ code: 'cap', moves: 1, max: 1 });
    should(r.told[0]?.cause).not.have.property('to');
    should(r.notices).have.length(1);
  });

  it('should hear that background jobs stand in the way of a move it was allowed to make', async () => {
    // Arrange
    const r = rig({ jobs: [job] });

    // Act
    const keeps = config({ forceStopBackground: false });
    await r.run([limited()], keeps);
    // The first sweep only starts the wait (default 5 minutes): nobody is told yet.
    should(r.told).have.length(0);
    await r.run([limited()], keeps, NOW + 6 * MINUTE);
    await r.run([limited()], keeps, NOW + 7 * MINUTE);

    // Assert
    should(r.told).have.length(1);
    should(why(r.told[0])).eql({ code: 'jobs', jobs: 'pid 4242 (bun)', waitedMinutes: 5 });
    should(r.told[0]?.cause).containEql({ to: 'claude-b-wrapper' });
  });

  it('should say a scheduled move will be checked again, and an approved one needs a new approval', async () => {
    // Arrange
    const scheduled = rig({ jobs: [job] });
    const approved = rig({ approved: true, jobs: [job] });

    // Act
    const keeps = config({ forceStopBackground: false });
    const waiting = await scheduled.run([limited()], keeps);
    const sweep = await scheduled.run([limited()], keeps, NOW + 5 * MINUTE);
    await approved.service.approve(approvedProposal, config(), NOW, 'A1');

    // Assert: a scheduled move first waits, and says so; an approved one never waits.
    should(waiting.actions[0]?.detail).containEql('waits up to 5 minutes');
    should(sweep.actions[0]?.detail).containEql('does not let the Warden stop them');
    should(sweep.actions[0]?.detail).containEql('The Warden will check again.');
    should(sweep.actions[0]?.detail).not.containEql('Approve it again');
    should(approved.told[0]?.cause).containEql({ why: { code: 'jobs', jobs: 'pid 4242 (bun)', approved: true } });
  });

  it("should carry on to the move when the job read fails: the move's own gate decides, nobody is told", async () => {
    // Arrange
    const scheduled = rig({ jobsError: new Error('pane gone') });
    const approved = rig({ approved: true, jobsError: new Error('pane gone') });

    // Act
    const sweep = await scheduled.run([limited()]);
    const answer = await approved.service.approve(approvedProposal, config(), NOW, 'A1');

    // Assert: the read was advisory, so both reached ports.move and it went through; no hold, no lead report, no refusal.
    should(scheduled.agents.get('s1')).equal('claude-b-wrapper');
    should(approved.agents.get('s1')).equal('claude-b-wrapper');
    should(scheduled.told).eql([]);
    should(approved.told).eql([]);
    should(sweep.actions[0]?.detail ?? '').not.containEql('could not be read');
    should(answer).not.have.property('refused');
  });

  it("should let the move's own refusal decide when the job read fails", async () => {
    // Arrange
    const r = rig({
      jobsError: new Error('pane gone'),
      move: async () => {
        throw new Error('its safety check refused: a tool call is still running');
      },
    });

    // Act
    await r.run([limited()]);

    // Assert: it was the gate's refusal that was reported, not the unreadable read.
    should(why(r.told[0])).containEql({ code: 'move_refused' });
    should(r.agents.get('s1')).equal('claude-a-wrapper');
  });

  it('should hear that jobs survived the Warden stopping them', async () => {
    // Arrange
    const r = rig({ jobs: [job], survivors: [job] });

    // Act
    await r.run([limited()]);
    await r.run([limited()], config(), NOW + 5 * MINUTE);

    // Assert
    should(why(r.told[0])).eql({ code: 'survivors', jobs: 'pid 4242 (bun)' });
    should(r.notices).have.length(1);
  });

  it('should hear that the live gate stopped a scheduled move, once', async () => {
    // Arrange: the owner's approval is open on this login at the last look, so nothing is moved.
    const row: ApprovalRow = {
      askId: 'A9',
      at: new Date(NOW).toISOString(),
      from: 'claude-a-wrapper',
      trigger: 'rate_limited',
    };
    // It is raised in the moment between choosing the move and the last look: Asks answers nothing until the facts are re-read.
    let facts = 0;
    const r = rig({
      facts: async () => {
        facts += 1;
        return markedPair;
      },
      approvals: () => (facts >= 2 ? { open: 1, rejected: false, approval: row } : { open: 0, rejected: false }),
    });

    // Act
    const first = await r.run([limited()]);
    await r.run([limited()], config(), NOW + MINUTE);

    // Assert
    should(r.agents.get('s1')).equal('claude-a-wrapper');
    should(first.actions.map(action => action.outcome)).eql(['held']);
    should(r.told).have.length(1);
    should(why(r.told[0])).eql({ code: 'refused', reason: 'the move approval is still unanswered.' });
  });

  it('should leave the one report of an approved move the gate stopped to its answer', async () => {
    // Arrange: the answering approval is not the only open one.
    const row: ApprovalRow = {
      askId: 'A1',
      at: new Date(NOW - HOUR).toISOString(),
      from: 'claude-a-wrapper',
      trigger: 'rate_limited',
    };
    const r = rig({ approvals: () => ({ open: 2, rejected: false, approval: row }) });
    const proposal: MoveProposal = {
      sessionId: 's1',
      from: 'claude-a-wrapper',
      to: 'claude-b-wrapper',
      trigger: 'rate_limited',
      episode: 'r1',
    };

    // Act
    const answered = await r.service.approve(proposal, config(), NOW, 'A1');

    // Assert
    should(answered).have.property('refused').containEql('does not belong to the current stay');
    should(r.told).have.length(1);
    should(why(r.told[0])).containEql({ code: 'refused' });
  });

  it('should hear that the move itself was refused, in Ferrets’ own words', async () => {
    // Arrange
    const r = rig({
      move: async () => {
        throw new Error('the pane is busy');
      },
    });

    // Act
    await r.run([limited(NOW + HOUR)], config({}, true));
    await r.run([limited(NOW + HOUR)], config({}, true), NOW + MINUTE);

    // Assert
    should(r.told).have.length(1);
    should(r.told[0]?.cause).containEql({
      kind: 'cannot_move',
      from: 'claude-a-wrapper',
      because: 'claude-a-wrapper hit its usage limit',
      resetAt: NOW + HOUR,
      resumesItself: true,
    });
    should(why(r.told[0])).eql({ code: 'move_refused', to: 'claude-b-wrapper', reason: 'the pane is busy' });
    should(r.told[0]?.causeKey).equal('exhausted|rate_limited|claude-a-wrapper|r' + String(NOW + HOUR));
    should(r.notices).have.length(1);
  });

  it('should tell the lead and the owner a move refused for good as such: no retry, the harness sentence whole', async () => {
    const sentence =
      'this conversation ran a subagent; start a new conversation on this login instead. Nothing was changed.';
    const r = rig({
      move: async () => {
        throw new MovePreflightRefusal({ code: 'unresumable', reason: sentence });
      },
    });

    await r.run([limited(NOW + HOUR)], config({}, true));
    await r.run([limited(NOW + HOUR)], config({}, true), NOW + MINUTE);

    should(r.told).have.length(1);
    should(why(r.told[0])).containEql({ code: 'move_refused', never: true, reason: sentence });
    should(r.notices).have.length(1);
    should(r.notices[0]).equal(sentence);
  });

  it('should not call a helper that may still run, or a helper file that changed, for good: the retry and the command stay', async () => {
    const sentences = [
      'this conversation started 1 helper that may still be running (no finished notice is in it yet), so it was not copied to the other Claude account; it can move when it has finished (or stop it), so move it again then. Nothing was changed.',
      "a helper's transcript of this conversation changed or could not be read while it was being copied, so nothing was written; try the move again in a moment. Nothing was changed.",
    ];
    for (const sentence of sentences) {
      const r = rig({
        move: async () => {
          throw new MovePreflightRefusal({ code: 'unresumable', reason: sentence });
        },
      });

      await r.run([limited(NOW + HOUR)], config({}, true));

      should(why(r.told[0])).not.have.property('never');
      should(why(r.told[0])).containEql({ code: 'move_refused', reason: sentence });
      should(moveNeverSucceeds(new MovePreflightRefusal({ code: 'unresumable', reason: sentence }))).equal(false);
      should(retryableMoveRefusal(new MovePreflightRefusal({ code: 'unresumable', reason: sentence }))).equal(true);
    }
  });

  it('should not call it for good when the harness could not even check: the old words and the command stay', async () => {
    const r = rig({
      move: async () => {
        throw new MovePreflightRefusal({
          code: 'unresumable',
          reason: 'Ferretry could not check whether this conversation can be resumed. Nothing was changed.',
        });
      },
    });

    await r.run([limited(NOW + HOUR)], config({}, true));

    should(why(r.told[0])).not.have.property('never');
    should(why(r.told[0])).containEql({ code: 'move_refused' });
  });

  it('should keep an ordinary refusal as it was: no never, a retry later', async () => {
    const r = rig({
      move: async () => {
        throw new MovePreflightRefusal({ code: 'refused', reason: 'a job is still running' });
      },
    });

    await r.run([limited(NOW + HOUR)], config({}, true));

    should(why(r.told[0])).not.have.property('never');
  });

  it('should hear of an unexpected failure, once, and not for a ferret held for the owner', async () => {
    // Arrange
    const failing = rig({
      facts: async () => {
        throw new Error('the usage feed broke');
      },
    });
    const held = rig({ hold: 'it has an input open' });

    // Act
    await failing.run([limited()]);
    await failing.run([limited()], config(), NOW + MINUTE);
    await held.run([limited()]);

    // Assert
    should(failing.told).have.length(1);
    should(why(failing.told[0])).eql({ code: 'unexpected', reason: 'the usage feed broke' });
    should(held.told).have.length(0);
  });

  it('should hear that a resume Ferrets refused at the reset, and the owner’s list holds it when no ferret leads', async () => {
    // Arrange
    const r = rig({
      facts: async () => nowhere,
      resume: async () => {
        throw new Error('its folder is gone');
      },
    });

    // Act
    await r.run([limited(NOW - MINUTE)], config({}, true));
    await r.run([limited(NOW - MINUTE)], config({}, true), NOW + MINUTE);

    // Assert
    const resumes = r.told.filter(request => why(request)?.code === 'resume_refused');
    should(resumes).have.length(1);
    should(resumes[0]?.cause).containEql({ kind: 'cannot_move', from: 'claude-a-wrapper' });
    should((resumes[0]!.cause as { because: string }).because).startWith('the claude-a-wrapper limit reset at ');
    should((why(resumes[0]) as { reason: string }).reason).containEql('its folder is gone');
    should(resumes[0]).not.have.property('ownerFallback');
  });

  it('should hear nothing when the ferret resumed fine at its reset', async () => {
    // Arrange
    const r = rig({ facts: async () => nowhere });

    // Act
    await r.run([limited(NOW - MINUTE)], config({}, true));

    // Assert
    should(r.told.filter(request => why(request)?.code === 'resume_refused')).have.length(0);
  });
});

describe('a login that ended', () => {
  const ENDED = { signIn: 3, reason: 'time_limit', since: '2026-12-18T13:17:00.000Z' };
  const alone = (ended: boolean) =>
    facts({
      now: FACTS_NOW,
      runtimes: [runtime('claude-4')],
      credentials: [credential('claude-4-login', ended ? { ended: ENDED } : {})],
      tools: [tool('claude', true)],
    });
  const onDead = (): WardenSessionView =>
    ({
      config: { id: 's1', mode: 'auto', agent: 'claude-4-wrapper', harness: 'claude', model: 'exact-model' },
      state: { status: 'running' },
      hasLiveMonitor: true,
    }) as WardenSessionView;
  const endedConfig = (resume: boolean) => config({}, resume, ['login_ended']);

  it('should hear that no login can take it and it waits, naming the login to sign in; never the owner’s list', async () => {
    // Arrange
    const r = rig({ facts: async () => alone(true) });
    r.agents.set('s1', 'claude-4-wrapper');

    // Act
    await r.run([onDead()], endedConfig(true));
    await r.run([onDead()], endedConfig(true), NOW + MINUTE);

    // Assert
    should(r.told).have.length(1);
    should(r.told[0]?.ownerFallback).equal(false);
    should(r.told[0]?.cause).containEql({ kind: 'cannot_move', from: 'claude-4-wrapper' });
    should(why(r.told[0])).containEql({ code: 'parked', login: 'claude-4-login', resumesItself: true });
    should(r.told[0]?.causeKey).startWith('login_ended|claude-4-wrapper|');
  });

  it('should not promise a resume when the owner does not let the Warden resume alone', async () => {
    // Arrange
    const r = rig({ facts: async () => alone(true) });
    r.agents.set('s1', 'claude-4-wrapper');

    // Act
    await r.run([onDead()], endedConfig(false));

    // Assert
    should(why(r.told[0])).not.have.property('resumesItself');
  });

  it('should hear that the resume after it was signed in again was refused', async () => {
    // Arrange
    const key = endKey('s1', 'claude-4-login', ENDED.signIn);
    const parked: LoginEndRecord = {
      ferret: 's1',
      login: 'claude-4-login',
      signIn: ENDED.signIn,
      agent: 'claude-4-wrapper',
      phase: 'parked',
      at: new Date(NOW - HOUR).toISOString(),
    };
    const r = rig({
      facts: async () => alone(false),
      ledger: { sessions: {}, ends: { [key]: parked } },
      resume: async () => {
        throw new Error('the pane is gone');
      },
    });
    r.agents.set('s1', 'claude-4-wrapper');

    // Act
    await r.run([onDead()], endedConfig(true));

    // Assert
    should(r.told).have.length(1);
    should(r.told[0]?.causeKey).startWith(`${key}:resume:`);
    should(why(r.told[0])).eql({ code: 'resume_refused', reason: 'the pane is gone' });
    should(r.told[0]?.cause).containEql({ because: 'claude-4-wrapper was signed in again' });
    should(r.told[0]).not.have.property('ownerFallback');
  });
});

describe('a verdict’s move (an investigation named a login)', () => {
  const source = { agent: 'claude-a-wrapper', harness: 'claude' as const, model: 'exact-model' };
  const verdict = { sessionId: 's1', source, named: 'claude-b' };

  it('should tell the lead the move was only proposed, once', async () => {
    // Arrange
    const r = rig();

    // Act
    const target = await r.service.failover(verdict, config(), NOW);

    // Assert
    should(target.agent).equal('claude-b-wrapper');
    should(r.told).have.length(1);
    should(r.told[0]?.cause).containEql({
      kind: 'move_rejected',
      from: 'claude-a-wrapper',
      to: 'claude-b-wrapper',
      because: "the Warden's investigation found it stuck on claude-a-wrapper",
    });
    should(why(r.told[0])).eql({ code: 'investigation' });
  });

  it('should say the target has no fresh reading when it has none', async () => {
    // Arrange
    const r = rig({ facts: async () => unreadPair });

    // Act
    await r.service.failover(verdict, config(), NOW);

    // Assert
    should(why(r.told[0])).containEql({ code: 'no_fresh_reading' });
  });

  it('should tell the lead the hourly cap refused it', async () => {
    // Arrange
    const r = rig({ ledger: recordMove(EMPTY_AUTO_MOVE_MEMORY, 's1', NOW - 5 * MINUTE) });

    // Act
    const refused = await r.service
      .failover(verdict, config({ maxMovesPerHour: 1 }), NOW)
      .catch((error: Error) => error);

    // Assert
    should((refused as Error).message).match(/^not moved: it was already moved once/);
    should(why(r.told[0])).eql({ code: 'cap', moves: 1, max: 1 });
  });

  it('should tell the lead no login could take it, with the logins tried', async () => {
    // Arrange
    const r = rig({ facts: async () => nowhere });

    // Act
    const refused = await r.service.failover(verdict, config(), NOW).catch((error: Error) => error);

    // Assert
    should((refused as Error).message).match(/^no login could take it\./);
    should(why(r.told[0])).containEql({ code: 'no_login' });
    should((why(r.told[0]) as { tried: string }).tried).startWith('Tried');
  });

  it('should tell nobody of a failure that is not about where to go', async () => {
    // Arrange
    const r = rig({
      facts: async () => {
        throw new Error('no usage feed');
      },
    });

    // Act
    const refused = await r.service.failover(verdict, config(), NOW).catch((error: Error) => error);

    // Assert
    should((refused as Error).message).equal('no usage feed');
    should(r.told).have.length(0);
  });
});

describe('a ferret cut at its limit that no login can take: the stops ladder', () => {
  /** A door that remembers what it was handed, and fails when told to. */
  function door(failing = false, settleFailures = 0) {
    const reports: StopInput[] = [];
    const settled: { readonly key: string; readonly why: string }[] = [];
    let failedSettles = 0;
    const port: LimitStopPort = {
      report: async stop => {
        if (failing) throw new Error('the ladder is off');
        reports.push(stop);
        return { id: reports.length };
      },
      settle: async (key, why) => {
        settled.push({ key, why });
        if (failedSettles < settleFailures) {
          failedSettles += 1;
          throw new Error('the ladder cannot write');
        }
      },
    };
    return { port, reports, settled };
  }
  const named = (resetAt?: number): WardenSessionView => {
    const view = limited(resetAt);
    return { ...view, config: { ...view.config, teammate: 'ada' } } as WardenSessionView;
  };

  const strikeOfA: AutoMoveMemory = {
    ...EMPTY_AUTO_MOVE_MEMORY,
    loginFailed: { 'claude-a-login': { at: new Date(NOW - MINUTE).toISOString(), reason: 'did not start' } },
  };

  it("should raise no stop, and tell nobody, for a ferret that ENDED on a login that did not start (the revive's road): the login's item says it", async () => {
    // Arrange: claude-a is struck off (a ferret moved there gave no sign of life), this one stands dead on it, and no other login can take it
    const door1 = door();
    const r = rig({ facts: async () => sharedLogin, stops: door1.port, ledger: strikeOfA });
    const dead = { ...named(), state: { status: 'failed' } } as WardenSessionView;

    // Act: two looks
    await r.service.goOn(dead, config(), NOW);
    await r.service.goOn(dead, config(), NOW + MINUTE);

    // Assert: the owner has the login's item; the LEAD is told once, and what is true: the login did not start (never a usage limit)
    should(door1.reports).have.length(0);
    should(r.notices).have.length(0);
    should(new Set(r.told.map(request => request.causeKey)).size).equal(1);
    should(r.told[0]).containEql({ ownerFallback: false, leadOnly: true });
    should(JSON.stringify(r.told[0]?.cause)).containEql('claude-a-wrapper did not start');
    should(JSON.stringify(r.told[0]?.cause)).not.containEql('usage limit');
    // The whole letter: of a login that did not start nobody reads that it "ran out"
    should(JSON.stringify(r.told[0]?.cause)).containEql('shares the login');
    should(JSON.stringify(r.told[0]?.cause)).not.containEql('ran out');
  });

  for (const [name, extra] of [
    ['no reset in its state', {}],
    ['an old reset in its state', { quota: { resetAt: NOW + 5 * HOUR } }],
  ] as const)
    it(
      'should tell the lead of a ferret that ENDED on a login that did not start ONCE over five looks, each a sweep and then the revive, ' +
        name,
      async () => {
        // Arrange: the sweep takes the episode of a ferret that is no subject of the look away at every look; the strike of the login stays
        const r = rig({ facts: async () => nowhere, stops: door().port, ledger: strikeOfA });
        const dead = { ...named(), state: { status: 'failed', ...extra } } as unknown as WardenSessionView;

        // Act: five looks as the program makes them
        for (let look = 0; look < 5; look++) {
          await r.run([dead], config(), NOW + look * MINUTE);
          await r.service.goOn(dead, config(), NOW + look * MINUTE);
        }

        // Assert: one key (the login's strike), so the lead's teller sends one letter
        should(new Set(r.told.map(request => request.causeKey)).size).equal(1);
        should(r.told.length).be.above(0);
      },
    );

  it('should tell the lead once also after a restart between two looks: a new service over the same ledger', async () => {
    const first = rig({ facts: async () => nowhere, stops: door().port, ledger: strikeOfA });
    const dead = { ...named(), state: { status: 'failed' } } as unknown as WardenSessionView;
    await first.run([dead], config(), NOW);
    await first.service.goOn(dead, config(), NOW);

    const second = rig({ facts: async () => nowhere, stops: door().port, ledger: first.ledger() });
    await second.run([dead], config(), NOW + 2 * MINUTE);
    await second.service.goOn(dead, config(), NOW + 2 * MINUTE);

    should(new Set([...first.told, ...second.told].map(request => request.causeKey)).size).equal(1);
  });

  it('should raise no stop for a ferret that the Warden moved onto a login that did not start, though the sweep finds it with the limit of its OLD login', async () => {
    // Arrange: claude-a did not start for this ferret (its move there was the strike), and the ferret still reads as cut at a limit
    const door1 = door();
    const at = new Date(NOW - 30 * MINUTE).toISOString();
    const landed: AutoMoveMemory = {
      ...strikeOfA,
      loginFailed: { 'claude-a-login': { at, reason: 'did not start' } },
      sessions: { s1: { moves: [at] } },
    };
    const r = rig({ facts: async () => sharedLogin, stops: door1.port, ledger: landed });

    // Act
    await r.run([named(NOW + 2 * HOUR)]);

    // Assert: the login's item says it, and nowhere does it say that this login hit a usage limit or ran out; its lead is told what is true
    should(door1.reports).have.length(0);
    should(r.notices).have.length(0);
    should(JSON.stringify(r.told.map(request => request.cause))).not.containEql('usage limit');
    should(JSON.stringify(r.told.map(request => request.cause))).containEql('shares the login');
    should(JSON.stringify(r.told.map(request => request.cause))).not.containEql('ran out');
    should(new Set(r.told.map(request => request.causeKey)).size).equal(1);
    // The reset time of the OLD login (two hours ahead) is no wait for this one: the cause carries none, and neither does what the lead reads
    should(r.told[0]?.cause).not.have.property('resetAt');
    should(r.told[0]?.cause).not.have.property('resumesItself');
  });

  it('should still raise the stop of a ferret that lived on a login and truly reaches its limit there, though the login refuses new starts: nobody stands still without a word', async () => {
    // Arrange: the same struck login, and a ferret that works on it and is cut at its limit (the sweep finds it)
    const door1 = door();
    const r = rig({ facts: async () => nowhere, stops: door1.port, ledger: strikeOfA });

    // Act
    await r.run([named(NOW + 2 * HOUR)]);

    // Assert: as on a login that starts
    should(new Set(door1.reports.map(stop => stop.key)).size).equal(1);
    should(door1.reports[0]?.sentence).containEql('hit its usage limit');
  });

  it('should report ONE stop through the door before anybody is told, and tell the lead nothing by the old route', async () => {
    const door1 = door();
    const r = rig({ facts: async () => nowhere, stops: door1.port });

    await r.run([named(NOW + 2 * HOUR)]);
    await r.run([named(NOW + 2 * HOUR)], config(), NOW + MINUTE);

    should(new Set(door1.reports.map(stop => stop.key)).size).equal(1);
    const [stop] = door1.reports;
    should(stop?.key.startsWith('warden.limit:s1:')).equal(true);
    should(stop).containEql({ kind: 'paused', by: 'warden' });
    should(stop?.ferrets).eql([{ id: 's1', name: 'ada' }]);
    should(stop?.sentence).containEql('ada stands still: claude-a-wrapper hit its usage limit, back at ');
    should(stop?.sentence).match(/No other login can take it \(|There is no other login of this kind/u);
    should(stop?.canDo[0]?.startsWith('Wait')).equal(true);
    should(stop?.canDo).containEql('Stop it, if its work can wait: fy stop s1');
    should(stop?.canDo.some(line => line.includes('fy ferret move s1 -a <runtime>'))).equal(true);
    should(r.told).have.length(0);
    // Sam is told nothing of his own here: the ladder raises its one item when nobody took it.
    should(r.notices).have.length(0);
    const sentence = stop?.sentence ?? '';
    should(sentence.indexOf('back at ')).be.above(-1);
    should(sentence.indexOf('back at ')).be.below(
      sentence.search(/No other login can take it|There is no other login/u),
    );
    should(sentence.length).be.belowOrEqual(400);
  });

  it('should give two ferrets of one login whose reads of ONE reset differ by a second the same chain key, and a later window another', async () => {
    const door1 = door();
    // one run for each ferret (the stops are made in the same way, whichever ferret comes first)
    const as = (id: string, resetAt: number): WardenSessionView => {
      const view = named(resetAt);
      return { ...view, config: { ...view.config, id } } as WardenSessionView;
    };
    await rig({ facts: async () => nowhere, stops: door1.port, agentOf: () => 'claude-a-wrapper' }).run([
      as('s1', NOW + 2 * HOUR),
    ]);
    await rig({ facts: async () => nowhere, stops: door1.port, agentOf: () => 'claude-a-wrapper' }).run([
      as('s2', NOW + 2 * HOUR + 1_000),
    ]);
    await rig({ facts: async () => nowhere, stops: door1.port, agentOf: () => 'claude-a-wrapper' }).run([
      as('s3', NOW + 7 * HOUR),
    ]);
    const keys = door1.reports.map(stop => stop.tellLeads);
    should(keys).have.length(3);
    should(keys[0]).equal(keys[1]);
    should(keys[2]).not.equal(keys[0]);
    // the stops' own keys stay one per ferret
    should(new Set(door1.reports.map(stop => stop.key)).size).equal(3);
  });

  it('should name the episode (login and reset) for the chain line, never the ferret, so ten ferrets of one login are one line', async () => {
    const door1 = door();
    const r = rig({ facts: async () => nowhere, stops: door1.port });
    await r.run([named(NOW + 2 * HOUR)]);
    const [stop] = door1.reports;
    should(stop?.tellLeads?.startsWith('limit|claude-a-wrapper|')).equal(true);
    should(stop?.tellLeads?.includes('s1')).equal(false);
  });

  describe('a login that ended and that no login can take', () => {
    const ENDED = { signIn: 3, reason: 'time_limit', since: '2026-12-18T13:17:00.000Z' };
    const alone = facts({
      now: FACTS_NOW,
      runtimes: [runtime('claude-4')],
      credentials: [credential('claude-4-login', { ended: ENDED })],
      tools: [tool('claude', true)],
    });
    const onDead = (): WardenSessionView =>
      ({
        config: {
          id: 's1',
          mode: 'auto',
          agent: 'claude-4-wrapper',
          harness: 'claude',
          model: 'exact-model',
          teammate: 'ada',
        },
        state: { status: 'running' },
        hasLiveMonitor: true,
      }) as WardenSessionView;
    const endedConfig = config({}, true, ['login_ended']);

    it('should report ONE stop for the ladder, with the chain and no item of its own, and tell the lead nothing by the old line', async () => {
      const door1 = door();
      const r = rig({ facts: async () => alone, stops: door1.port });
      r.agents.set('s1', 'claude-4-wrapper');

      await r.run([onDead()], endedConfig);
      await r.run([onDead()], endedConfig, NOW + MINUTE);
      await r.run([onDead()], endedConfig, NOW + 2 * MINUTE);

      should(new Set(door1.reports.map(stop => stop.key)).size).equal(1);
      const [stop] = door1.reports;
      should(stop?.key.startsWith('warden.ended:s1|claude-4-login|')).equal(true);
      should(stop).containEql({ kind: 'paused', by: 'warden', ownerHasItem: true });
      should(stop?.tellLeads).equal('ended|claude-4-login|3');
      should(stop?.sentence).containEql(
        'ada stands still: its login claude-4-wrapper ended and needs signing in again',
      );
      should(r.told).have.length(0);
      should(r.notices).have.length(0);
    });

    it('should settle the stop when the ferret is gone, and tell the old way when there is no door or it fails', async () => {
      const door1 = door();
      const r = rig({ facts: async () => alone, stops: door1.port });
      r.agents.set('s1', 'claude-4-wrapper');
      await r.run([onDead()], endedConfig);
      should(door1.settled).have.length(0);

      await r.run([], endedConfig, NOW + 2 * MINUTE);

      should(door1.settled.map(each => each.key)).eql([door1.reports[0]?.key]);

      const broken = door(true);
      const failing = rig({ facts: async () => alone, stops: broken.port });
      failing.agents.set('s1', 'claude-4-wrapper');
      await failing.run([onDead()], endedConfig);
      should(failing.told).have.length(1);
    });
  });

  it('should say the Warden resumes it by itself when it will, and say no reset time when none was shown', async () => {
    const withReset = door();
    await rig({ facts: async () => nowhere, stops: withReset.port }).run([named(NOW + HOUR)], config({}, true));
    should(withReset.reports[0]?.canDo[0]).containEql('it goes on by itself at ');

    const noReset = door();
    await rig({ facts: async () => nowhere, stops: noReset.port }).run([named()]);
    should(noReset.reports[0]?.sentence).containEql('nobody can say when it is back');
    should(noReset.reports[0]?.canDo.some(line => line.startsWith('Wait'))).equal(false);
  });

  it('should tell the lead the old way when no door is there, or the report fails: a stop is never left unheard', async () => {
    const none = rig({ facts: async () => nowhere });
    await none.run([named()]);
    should(none.told).have.length(1);
    should(none.notices.length).be.above(0);

    const broken = door(true);
    const failing = rig({ facts: async () => nowhere, stops: broken.port });
    await failing.run([named()]);
    should(failing.told).have.length(1);
    should(failing.notices.length).be.above(0);
    should(why(failing.told[0])).containEql({ code: 'no_login' });
  });

  it('should settle the stop when the limit is over, once the ferret works again', async () => {
    const door1 = door();
    const r = rig({ facts: async () => nowhere, stops: door1.port });
    await r.run([named(NOW + HOUR)]);
    should(door1.settled).have.length(0);

    await r.run([{ ...named(), state: { status: 'running' } } as WardenSessionView], config(), NOW + 2 * MINUTE);

    should(door1.settled.map(each => each.key)).eql([door1.reports[0]?.key]);
    should(door1.settled[0]?.why).containEql('its limit is over');
  });

  it('should settle the stop in the very sweep that moves the ferret on, not at the next one', async () => {
    const door1 = door();
    const open = { room: false };
    const r = rig({ facts: async () => (open.room ? markedPair : nowhere), stops: door1.port });
    await r.run([named(NOW + 2 * HOUR)]);
    should(door1.reports).have.length(1);
    should(door1.settled).have.length(0);

    // Act: a login has room, and the sweep moves the ferret on to it
    open.room = true;
    await r.run([named(NOW + 2 * HOUR)], config(), NOW + 4 * MINUTE);

    should(r.agents.get('s1')).equal('claude-b-wrapper');
    should(door1.settled.map(each => each.key)).eql([door1.reports[0]?.key]);
    should(door1.settled[0]?.why).containEql('its limit is over');
  });

  it('should call a spend limit a spend limit, not a usage limit', async () => {
    const spend = door();
    const r = rig({ facts: async () => nowhere, stops: spend.port });
    await r.service.relocate(
      {
        id: 's1',
        name: 'ada',
        agent: 'claude-a-wrapper',
        harness: 'claude',
        model: 'exact-model',
        mode: 'auto',
        trigger: 'budget_exceeded',
      },
      config(),
      NOW,
    );
    should(spend.reports[0]?.sentence).containEql('passed the spend limit the owner set for this computer');
    should(spend.reports[0]?.sentence).not.containEql('usage limit');
  });

  it('should say only that no login can take it, never "no other login of this kind", when the logins cannot be masked', async () => {
    const door1 = door();
    await rig({
      facts: async () => nowhere,
      stops: door1.port,
      mask: async () => {
        throw new Error('masking is down');
      },
    }).run([named(NOW + HOUR)]);
    const sentence = door1.reports[0]?.sentence ?? '';
    should(sentence).containEql('No other login can take it.');
    should(sentence).not.containEql('of this kind');
  });

  it('should say in a few words why each other login cannot take it: another provider, lacks the model, or just cannot', async () => {
    const door1 = door();
    const outcome = await reportLimitStop(door1.port, {
      ferret: { id: 's1', name: 'ada' },
      login: 'claude-a-wrapper',
      reason: 'usage',
      tried: [
        { runtime: 'codex-b', why: 'codex-b is on another provider' },
        { runtime: 'claude-c', why: 'claude-c does not list the model exact-model' },
        { runtime: 'claude-d', why: 'claude-d refused for a reason of its own' },
      ],
      episode: 'ep-1',
      nowMs: NOW,
    });
    should(outcome).equal('reported');
    const sentence = door1.reports[0]?.sentence ?? '';
    should(sentence).containEql('codex-b another provider');
    should(sentence).containEql('claude-c lacks the model');
    should(sentence).containEql('claude-d cannot take it');
  });

  it('should keep the sentence whole and in order with five other logins: the reset first, three named, the rest counted', async () => {
    const others = ['b', 'c', 'd', 'e', 'f'];
    const many = facts({
      now: FACTS_NOW,
      runtimes: [
        runtime('claude-a'),
        ...others.map(each => runtime('claude-' + each, { disabled: { source: 'runtime' } })),
      ],
      credentials: [credential('claude-a-login'), ...others.map(each => credential('claude-' + each + '-login'))],
      tools: [tool('claude', true)],
    });
    const door1 = door();
    await rig({ facts: async () => many, stops: door1.port }).run([named(NOW + HOUR)]);
    const sentence = door1.reports[0]?.sentence ?? '';
    should(sentence.length).be.belowOrEqual(400);
    should(sentence.indexOf('back at ')).be.below(sentence.indexOf('No other login can take it'));
    should(sentence).containEql('and 2 more)');
  });

  it('should settle again at the next look when the settle failed: a working ferret never climbs to the owner', async () => {
    const door1 = door(false, 1);
    const r = rig({ facts: async () => nowhere, stops: door1.port });
    await r.run([named(NOW + HOUR)]);
    const working = [{ ...named(), state: { status: 'running' } } as WardenSessionView];

    await r.run(working, config(), NOW + 2 * MINUTE);
    should(door1.settled).have.length(1);
    await r.run(working, config(), NOW + 3 * MINUTE);
    should(door1.settled).have.length(2);
    await r.run(working, config(), NOW + 4 * MINUTE);

    should(door1.settled).have.length(2);
    should(new Set(door1.settled.map(each => each.key)).size).equal(1);
  });

  it('should keep the stop for the same limit, and make a new one for a new limit', async () => {
    const door1 = door();
    const r = rig({ facts: async () => nowhere, stops: door1.port });
    await r.run([named(NOW + HOUR)]);
    await r.run([{ ...named(), state: { status: 'running' } } as WardenSessionView], config(), NOW + 2 * MINUTE);
    await r.run([named(NOW + 3 * HOUR)], config(), NOW + 3 * MINUTE);

    should(new Set(door1.reports.map(stop => stop.key)).size).equal(2);
  });
});
