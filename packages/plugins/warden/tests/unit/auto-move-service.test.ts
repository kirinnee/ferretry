import { MovePreflightRefusal } from '../../daemon/lib/move-retry.ts';
import { OfflineRefusedError } from '../../daemon/lib/offline-guard.ts';
import { describe, it } from 'bun:test';
import { DEFAULT_WARDEN_CONFIG, type WardenAction, type WardenConfig } from '../../daemon/lib/protocol.ts';
import should from 'should';
import type { AgentJob } from '../../daemon/lib/foreign.ts';
import {
  type AutoMoveMemory,
  type AutoMoveSessionMemory,
  type AutoMoveSubject,
  EMPTY_AUTO_MOVE_MEMORY,
  loginYesKey,
  pruneAutoMoveMemory,
  recordMove,
  waitingFerrets,
  parseAutoMoveMemory,
} from '../../daemon/lib/auto-move.ts';
import { sweepIntervalMs } from '../../daemon/lib/config.ts';
import { moveNote, type StoppedAgentJobs, WardenAutoMoveService } from '../../daemon/lib/auto-move-service.ts';
import { type LoginChoice, type MoveProposal, proposalKey, proposalWords } from '../../daemon/lib/move-proposal.ts';
import type { AskedWhy } from '../../daemon/lib/auto-move-allowed.ts';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { wardenAsks } from '../support/asks.ts';
import { leadReportKey } from '../../daemon/lib/lead-report.ts';
import type { LeadOutcome, LeadRequest } from '../../daemon/lib/lead-teller.ts';
import { FactsUnavailableError } from '../../daemon/lib/facts-unavailable.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { credential, facts, runtime, tool } from '../support/pack.ts';
import type { ApprovedWaitsFile } from '../../contract/approved-waits.ts';

const NOW = Date.parse('2026-11-01T12:00:00.000Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The proposals a sweep at `NOW` raises carry this episode (a limit that shows no reset time: the hour it was seen). */
const EPISODE = `h${String(Math.floor(NOW / HOUR))}`;
/** The question for a pair that is not allowed (a switch is off) is marked soft: it is looked at again and goes when the pair is allowed. */
const SOFT_EPISODE = `${EPISODE}-soft`;

const config = (changes: Partial<WardenConfig['autoMove']> = {}): WardenConfig => ({
  ...DEFAULT_WARDEN_CONFIG,
  // The quota triggers only: these tests are about a limit, and an ended login has its own file (login-ended-moves).
  autoMove: { ...DEFAULT_WARDEN_CONFIG.autoMove, enabled: true, when: ['rate_limited', 'budget_exceeded'], ...changes },
});

const limited = (id = 's1', status = 'rate_limited', agent = 'claude-a-wrapper', resetAt?: number): WardenSessionView =>
  ({
    config: { id, mode: 'auto', agent, harness: 'claude', model: 'exact-model' },
    state: { status, ...(resetAt === undefined ? {} : { quota: { resetAt } }) },
    hasLiveMonitor: true,
  }) as WardenSessionView;

const fleetFacts = facts({
  runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
  // b and c were read now (the facts helper stamps a number with `now`): a move onto them is onto a measured login.
  credentials: [
    credential('claude-a-login'),
    credential('claude-b-login', { usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
    credential('claude-c-login', { usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
  ],
  tools: [tool('claude', true)],
});

const job: AgentJob = { pid: 4242, command: 'bun run dev' };

describe('investigation refusal wording', () => {
  it('should retain the investigation trigger for approved job and preflight refusals', async () => {
    for (const refusal of ['jobs', 'preflight']) {
      const { service, recorded } = subject({
        // The owner holds the open approval this approve answers.
        approvals: () => ({
          open: 1,
          rejected: false,
          approval: {
            askId: 'A1',
            at: new Date(NOW - 60_000).toISOString(),
            from: 'claude-a-wrapper',
            trigger: 'verdict',
          },
        }),
        jobs: () => (refusal === 'preflight' ? [] : [job]),
        move: () => {
          throw new Error('preflight refused');
        },
      });
      await service.approve(
        { sessionId: 's1', from: 'claude-a-wrapper', to: 'claude-b-wrapper', trigger: 'verdict', episode: 'v1' },
        config(),
        NOW,
        'A1',
      );
      should(recorded.leads).have.length(1);
      const cause = recorded.leads[0]!.cause;
      should(cause.kind).not.equal('died');
      should(JSON.stringify(cause)).containEql('investigation found it stuck');
      should(JSON.stringify(cause)).not.containEql('hit its usage limit');
      should(recorded.moves).have.length(0);
    }
  });

  it('should stop nothing and go on to the move when the jobs cannot be read: the read is advisory, nothing is held or told', async () => {
    const { service, recorded } = subject({
      approvals: () => ({
        open: 1,
        rejected: false,
        approval: {
          askId: 'A1',
          at: new Date(NOW - 60_000).toISOString(),
          from: 'claude-a-wrapper',
          trigger: 'verdict',
        },
      }),
      jobs: () => {
        throw new Error('the pane could not be read');
      },
    });
    const answer = await service.approve(
      { sessionId: 's1', from: 'claude-a-wrapper', to: 'claude-b-wrapper', trigger: 'verdict', episode: 'v1' },
      config({ forceStopBackground: true }),
      NOW,
      'A1',
    );
    should(answer).equal('moved');
    should(recorded.stoppedFor).eql([]);
    should(recorded.moves).have.length(1);
    should(recorded.leads).eql([]);
    should(recorded.notices).eql([]);
    should(recorded.journal).containEql('fleet.warden_auto_move_jobs_unread');
  });

  it('should distinguish a refused proposal raise from an approved move that failed', async () => {
    const { service, recorded } = subject({ propose: () => ({ refused: 'Asks unavailable' }) });
    await service.run({ fleet: [limited()], config: config(), nowMs: NOW });
    should(recorded.leads).have.length(1);
    should(recorded.leads[0]?.cause).containEql({ why: { code: 'proposal_refused', reason: 'Asks unavailable' } });
  });
});

const overBudget: AutoMoveSubject = {
  id: 's1',
  agent: 'claude-a-wrapper',
  harness: 'claude',
  model: 'exact-model',
  mode: 'auto',
  trigger: 'budget_exceeded',
};

interface Recorded {
  readonly leads: LeadRequest[];
  readonly moves: Record<string, unknown>[];
  /** What each move was told to keep (the model and effort), in order. */
  readonly keeps: unknown[];
  /** The approvals the Warden asked the owner for, with the sentence each was raised for. */
  readonly proposed: (MoveProposal & { readonly because: string; readonly reading?: string })[];
  readonly resumed: string[];
  /** The turn each resume handed the ferret. */
  readonly resumeNotes: string[];
  /** The one message each go-on for a driven ferret typed, by ferret. */
  readonly said: { readonly sessionId: string; readonly message: string; readonly sendId: string }[];
  readonly stoppedFor: string[];
  /** What was asked of Ferrets before a job was stopped: the ferret, the login, the model. */
  readonly asked: (readonly [string, string, string])[];
  readonly notices: { sessionId: string; title: string; subject: string; key?: string; facts?: unknown }[];
  /** The owner's item for a login a moved ferret gave no sign of life on: raised (login, wrapper, until) and closed (login). */
  readonly brokenRaised: {
    login: string;
    wrapper: string;
    untilMs: number;
    ferret?: string;
    more?: number;
    waits?: boolean;
  }[];
  readonly brokenCleared: string[];
  readonly events: { sessionId: string; type: string; data: Readonly<Record<string, unknown>> }[];
  readonly journal: string[];
  /** The "how many stand there" number each question was asked with. */
  readonly standings: (number | undefined)[];
  /** The logins each card was drawn with, and why it was asked although a login could be moved to (the switch, the address, the hour). */
  readonly logins: (readonly LoginChoice[] | undefined)[];
  readonly whys: (AskedWhy | undefined)[];
  /** The questions taken back because what they asked about passed by itself. */
  readonly withdrawn: {
    readonly sessionId: string;
    readonly from: string;
    readonly askId: string | undefined;
    /** How many questions stood (this one included) at the moment it was taken away. */
    readonly standing: number;
  }[];
  /** The ledger as the mover last wrote it. */
  ledger: unknown;
  /** The login each ferret is on now: a move changes it, as the real move restamps the session. */
  readonly agents: Map<string, string>;
  /** The file of the owner's Yes that wait for jobs, as the port last wrote it. */
  waits: ApprovedWaitsFile;
  /** Every row the mover wrote to Recent actions, in order. */
  readonly actions: WardenAction[];
  /** Every extra line of the question: the third thing each `propose` was handed. */
  readonly ranOut: (string | undefined)[];
  /** The actions the Warden asked the clock to run later (a rig that holds them back runs them by hand). */
  readonly afters: (() => void)[];
}

const NO_WAITS: ApprovedWaitsFile = { format: 1, waits: {}, ranOut: {} };

function subject(
  options: {
    /** Masks what the owner reads; a throw is text that cannot be masked. Left out: nothing masks. */
    readonly mask?: (text: string) => Promise<string>;
    /** Collects the logins each notice says were looked at. */
    readonly looked?: (string | undefined)[];
    readonly hold?: string;
    /** A hold read afresh each time, for a card that opens while the mover awaits. */
    readonly holdNow?: () => string | undefined;
    /** A hold that reads what it is asked for (the page rule): what each look is for decides what it finds. */
    readonly holdFor?: (
      kind: { readonly loginEnded?: boolean; readonly pages?: 'any' | 'with-owner' | 'ignored' } | undefined,
    ) => string | undefined;
    readonly jobs?: () => readonly AgentJob[];
    readonly stop?: () => StoppedAgentJobs;
    /** Runs when the jobs are known and before the Warden is asked whether they may still be stopped. */
    readonly beforeStop?: () => void;
    /** Whether the wiring can stop jobs at all; left out, the port does not say (it can). */
    readonly stopsJobs?: boolean;
    /** From when jobs may be stopped, as the port says it. Left out: the port does not say (always). */
    readonly stopsFrom?: () => Promise<number | undefined>;
    /** Why the move would be refused whatever runs in the pane; left out, Ferrets cannot be asked. */
    readonly moveRefusal?: () => Promise<string | undefined>;
    readonly move?: () => Promise<void> | void;
    /** The move LANDS (the ferret is on the new login) and then fails, as the real port answers it: a refusal coded "failed", the pane let go. */
    readonly landsThenFails?: string | ((agent: string) => string | undefined);
    /** The code the refusal carries (default `ended_at_start`, the move's proof that the new program ended; `failed` for every other end). */
    readonly landsCode?: string;
    /** The login's own item cannot be raised (Asks is away): the item does not stand. */
    readonly brokenRaiseFails?: () => boolean;
    /** The refusal came from BEFORE the pane was let go (default: after it). */
    readonly refusedBeforeLetGo?: boolean;
    /** What the Asks port answers a proposal with (default: it is raised). */
    readonly propose?: (
      proposal: MoveProposal,
      because: string,
      reading?: string,
      standing?: number,
    ) => Promise<'raised'> | 'raised' | { readonly refused: string };
    /** The Asks port can take a question back (a switch put on, a number that came): the question is gone from the owner's list. */
    readonly withdraws?: boolean;
    /** The clock's "later" actions are kept in `recorded.afters` and run by the test. */
    readonly holdAfter?: boolean;
    readonly readLedger?: () => unknown;
    /** While this says so, Asks holds no open question: the question a refused pick was on has gone (answered, withdrawn) by the time it is drawn again. */
    readonly vanish?: { now: boolean };
    /** The owner answers Yes in the very moment the question is taken back: Asks keeps the answer and closes nothing. */
    readonly answerAtWithdraw?: boolean;
    /** The file cannot be written while this says so (a write that is refused leaves the ledger as it was). */
    readonly writeRefused?: (memory: AutoMoveMemory) => boolean;
    /** The time (epoch ms) of an owner No, once there is one: the approvals read it as a closed rejected ask. */
    readonly rejectedAt?: () => number | undefined;
    /** The login the answered Yes is recorded as asked for: left out, the one that was proposed (a different one is a Yes about another move). */
    readonly answeredTo?: string;
    /** Wires the file of waiting Yes (in memory); the number is how many calls of `update` fail before it works. */
    readonly waits?:
      | true
      | { readonly start?: ApprovedWaitsFile; readonly writesFail?: boolean; readonly readFails?: boolean };
    readonly facts?: () => Promise<typeof fleetFacts>;
    /** The call that asks Logins for a fresh number of these logins. Left out: the port is absent. */
    readonly refresh?: (loginIds: readonly string[]) => unknown;
    /** The kernel's clock for the bound on the ask: `expire` runs the action at once, as a clock whose ten seconds are over. */
    readonly expireAsk?: boolean | (() => boolean);
    readonly launchOf?: () => Promise<{ readonly model: string; readonly effort?: string } | undefined>;
    readonly ledger?: unknown;
    /** What the mover is told when the facts cannot be read, for a provider outage a test can end. */
    readonly failed?: (sessionId: string, detail: string) => void;
    readonly resume?: () => Promise<void> | void;
    /** The wiring has no way to send one message to a driven ferret. */
    readonly noSay?: boolean;
    /** What the one message came to: typed now, or kept by Mailbox for a person's text and taken back. Left out: typed. */
    readonly sayFate?: 'sent' | 'withdrawn';
    /** Mailbox refuses the message (text standing in the box): the call throws with this reason. */
    readonly sayRefused?: string;
    /** What the end of the transcript shows after the reset. Left out: nothing since before it. */
    readonly movedSince?: () => 'moved' | 'cancelled' | 'waiting' | 'quiet' | 'unread';
    /** The identity of the ferret's current launch; it changes when it is started again. Left out: not readable. */
    readonly launchKeyOf?: () => string | undefined;
    /** What the lead's outbox answers each telling with (default: it is recorded, `pending`). */
    readonly leadOutcome?: (request: LeadRequest) => LeadOutcome;
    /** Called before the owner notice is recorded: a throw is a refused notice (Asks said no). */
    readonly notify?: () => Promise<void> | void;
    /** Throws from this call of `agentOf` on (1-based), for a read that fails mid-run. */
    readonly agentOfThrowsFrom?: number;
    /** From this call of `agentOf` on (1-based), the ferret reads as already on another login. */
    readonly agentOfMovedFrom?: number;
    readonly approvals?: (
      sessionId: string,
      from: string,
      sinceMs?: number,
      askId?: string,
    ) =>
      | Promise<{ open: number; rejected: boolean; approval?: NonNullable<AutoMoveSessionMemory['proposed']> }>
      | { open: number; rejected: boolean; approval?: NonNullable<AutoMoveSessionMemory['proposed']> };
  } = {},
) {
  let agentReads = 0;
  const raisedKeys = new Set<string>();
  let asked = '';
  const { approvals } = options;
  const raised: NonNullable<AutoMoveSessionMemory['proposed']>[] = [];
  /** The first line of each question, by ask: what the owner reads, and what a Yes reads back. */
  const becauses = new Map<string, string>();
  const recorded: Recorded = {
    leads: [],
    moves: [],
    keeps: [],
    proposed: [],
    standings: [],
    logins: [],
    whys: [],
    withdrawn: [],
    resumed: [],
    resumeNotes: [],
    said: [],
    stoppedFor: [],
    asked: [],
    notices: [],
    brokenRaised: [],
    brokenCleared: [],
    events: [],
    journal: [],
    ledger: options.ledger,
    agents: new Map([['s1', 'claude-a-wrapper']]),
    waits: (options.waits !== undefined && options.waits !== true ? options.waits.start : undefined) ?? NO_WAITS,
    ranOut: [],
    afters: [],
    actions: [],
  };
  const waitsOptions = options.waits === undefined || options.waits === true ? {} : options.waits;
  /** The asks the owner said Yes to: closed, with their proposal. */
  const answered = new Map<string, { askId: string; proposal: MoveProposal; at: string }>();
  const service = new WardenAutoMoveService({
    lead: async request => {
      recorded.leads.push(request);
      // A rig that lands a move has no lead unless a row says so: the owner's list is then the one line.
      return options.leadOutcome?.(request) ?? (options.landsThenFails === undefined ? 'pending' : 'unsent');
    },
    ...(options.mask === undefined ? {} : { mask: options.mask }),
    facts: options.facts ?? (async () => fleetFacts),
    ...(options.holdAfter === true
      ? {
          after: (_delayMs: number, action: () => void) => {
            recorded.afters.push(action);
            return () => undefined;
          },
        }
      : {}),
    ...(options.expireAsk !== undefined && options.expireAsk !== false
      ? {
          after: (_delayMs: number, action: () => void) => {
            if (options.expireAsk === true || (typeof options.expireAsk === 'function' && options.expireAsk()))
              action();
            return () => undefined;
          },
        }
      : {}),
    ...(options.refresh === undefined
      ? {}
      : {
          refreshNumbers: async (loginIds: readonly string[]) => {
            const held = await options.refresh?.(loginIds);
            return Array.isArray(held) ? held : [];
          },
        }),
    launchOf: options.launchOf ?? (async () => ({ model: 'exact-model' })),
    ownerHold: async (_sessionId, kind) => options.holdFor?.(kind) ?? options.holdNow?.() ?? options.hold,
    blockingJobs: async () => options.jobs?.() ?? [],
    ...(options.stopsJobs === undefined ? {} : { stopsJobs: () => options.stopsJobs === true }),
    ...(options.stopsFrom === undefined ? {} : { stopsJobsFrom: options.stopsFrom }),
    ...(options.moveRefusal === undefined
      ? {}
      : {
          moveRefusal: async (sessionId: string, agent: string, keep: { readonly model: string }) => {
            recorded.asked.push([sessionId, agent, keep.model]);
            return await options.moveRefusal?.();
          },
        }),
    stopJobs: async (sessionId, stillMay) => {
      options.beforeStop?.();
      if (!(await stillMay())) return { stopped: [], survivors: [] };
      recorded.stoppedFor.push(sessionId);
      return options.stop?.() ?? { stopped: [job], survivors: [] };
    },
    move: async (sessionId, request) => {
      asked = request.agent;
      await options.move?.();
      const landsAlone = typeof options.landsThenFails === 'string' ? options.landsThenFails : undefined;
      if (landsAlone !== undefined) {
        recorded.agents.set(sessionId, request.agent);
        // What the real port throws for a move that landed and then failed: a refusal, coded "failed", after the pane was let go.
        throw new MovePreflightRefusal(
          { code: options.landsCode ?? 'failed', reason: landsAlone },
          options.refusedBeforeLetGo !== true,
        );
      }
      const { from: _from, keep, ...moved } = request;
      recorded.keeps.push(keep);
      recorded.moves.push({ sessionId, ...moved });
      recorded.agents.set(sessionId, request.agent);
      const lands = typeof options.landsThenFails === 'function' ? options.landsThenFails(request.agent) : undefined;
      if (lands !== undefined)
        throw new MovePreflightRefusal(
          { code: options.landsCode ?? 'ended_at_start', reason: lands },
          options.refusedBeforeLetGo !== true,
        );
    },
    ...(options.waits === undefined
      ? {}
      : {
          waits: {
            read: async () => {
              if (waitsOptions.readFails === true) throw new Error('the file is damaged');
              return recorded.waits;
            },
            update: async (change: (file: ApprovedWaitsFile) => ApprovedWaitsFile) => {
              if (waitsOptions.writesFail === true) throw new Error('the disk is full');
              recorded.waits = change(recorded.waits);
              return recorded.waits;
            },
          },
        }),
    ...(options.withdraws === true
      ? {
          withdraw: async (sessionId: string, from: string, askId?: string) => {
            recorded.withdrawn.push({ sessionId, from, askId, standing: raised.length });
            // As Asks closes a question: by the login it was asked from AND by its id.
            const at = raised.findIndex(row => row.from === from && (askId === undefined || row.askId === askId));
            const last = recorded.proposed.at(-1);
            if (options.answerAtWithdraw === true && at >= 0 && last !== undefined) {
              const id = raised[at]?.askId ?? 'A1';
              answered.set(id, { askId: id, proposal: last, at: new Date(NOW).toISOString() });
              return;
            }
            if (at >= 0) raised.splice(at, 1);
          },
        }
      : {}),
    propose: async (proposal, because, reading, standing, ranOut, why, logins) => {
      recorded.logins.push(logins);
      recorded.whys.push(why);
      recorded.ranOut.push(ranOut);
      recorded.proposed.push({ ...proposal, because, ...(reading === undefined ? {} : { reading }) });
      recorded.standings.push(standing);
      const outcome = (await options.propose?.(proposal, because, reading, standing)) ?? 'raised';
      if (
        outcome === 'raised' &&
        !raised.some(
          row =>
            row.from === proposal.from &&
            row.trigger === proposal.trigger &&
            (options.withdraws !== true || row.raiseKey === proposalKey(proposal)),
        )
      )
        raised.push({
          askId: 'A' + (raised.length + 1),
          at:
            (recorded.ledger as AutoMoveMemory | undefined)?.sessions[proposal.sessionId]?.proposed?.at ??
            new Date(NOW).toISOString(),
          from: proposal.from,
          trigger: proposal.trigger,
          // A rig that withdraws: the row Asks reports names the key it was raised under (the Warden reads from it how the question was asked).
          ...(options.withdraws === true ? { raiseKey: proposalKey(proposal) ?? '' } : {}),
        });
      if (outcome === 'raised') becauses.set('A' + String(raised.length), because);
      return outcome;
    },
    resume: async (sessionId, message) => {
      await options.resume?.();
      recorded.resumed.push(sessionId);
      recorded.resumeNotes.push(message);
    },
    ...(options.noSay === true
      ? {}
      : {
          movedSince: async () => options.movedSince?.() ?? 'quiet',
          ...(options.launchKeyOf === undefined ? {} : { launchKeyOf: async () => options.launchKeyOf?.() }),
          say: async (sessionId: string, message: string, sendId: string) => {
            recorded.said.push({ sessionId, message, sendId });
            if (options.sayRefused !== undefined) throw new Error(options.sayRefused);
            return options.sayFate ?? 'sent';
          },
        }),
    loginBroken: {
      raise: async (login, wrapper, untilMs, ferret, more, _again, waits) => {
        if (options.brokenRaiseFails?.() === true) throw new Error('Asks is away');
        recorded.brokenRaised.push({
          login,
          wrapper,
          untilMs,
          ...(ferret === undefined ? {} : { ferret }),
          ...(more === undefined ? {} : { more }),
          ...(waits === undefined ? {} : { waits }),
        });
      },
      clear: async login => void recorded.brokenCleared.push(login),
    },
    agentOf: async sessionId => {
      agentReads += 1;
      if (options.agentOfThrowsFrom !== undefined && agentReads >= options.agentOfThrowsFrom)
        throw new Error('ferrets did not answer');
      if (options.agentOfMovedFrom !== undefined && agentReads >= options.agentOfMovedFrom) return 'claude-c-wrapper';
      return recorded.agents.get(sessionId);
    },
    ledger: {
      read: async () => (options.readLedger === undefined ? recorded.ledger : options.readLedger()),
      write: async (memory, actions) => {
        if (options.writeRefused?.(memory as AutoMoveMemory) === true) throw new Error('the file is away');
        recorded.ledger = memory;
        recorded.actions.push(...(actions ?? []));
      },
    },
    notifyOwner: async notice => {
      await options.notify?.();
      options.looked?.push(notice.facts.looked);
      // A keyed notice is ONE raise per key, as Asks' keyed raise makes it (even a dismissed one is not raised again).
      if (notice.key !== undefined) {
        if (raisedKeys.has(notice.key)) return;
        raisedKeys.add(notice.key);
      }
      recorded.notices.push({
        sessionId: notice.sessionId,
        title: notice.title,
        subject: notice.subject,
        facts: notice.facts,
        ...(notice.key === undefined ? {} : { key: notice.key }),
      });
    },
    emit: async (sessionId, type, data) => {
      recorded.events.push({ sessionId, type, data });
    },
    journal: { record: type => void recorded.journal.push(type) },
    failed: async (sessionId, detail) => void options.failed?.(sessionId, detail),
    approvals: async (...args) => {
      if (approvals !== undefined) return await approvals(...args);
      const [, from, , askId] = args;
      const no = askId === undefined ? options.rejectedAt?.() : undefined;
      if (no !== undefined)
        return {
          open: 0,
          rejected: true,
          approval: {
            askId: 'A1',
            at: new Date(NOW).toISOString(),
            rejectedAt: new Date(no).toISOString(),
            from,
            trigger: 'rate_limited',
          },
        };
      const yes = askId === undefined ? undefined : answered.get(askId);
      if (yes !== undefined)
        return {
          open: 0,
          rejected: false,
          answeredYes: { askId: yes.askId, raiseKey: proposalKey(yes.proposal) ?? '', at: yes.at },
        };
      const rows =
        options.vanish?.now === true
          ? []
          : raised.filter(row => row.from === from && (askId === undefined || row.askId === askId));
      // Only a rig with the file of waiting Yes reads the first line of the question back (a Yes needs it to know a near limit).
      const said =
        rows[0]?.askId === undefined || options.waits === undefined ? undefined : becauses.get(rows[0].askId);
      return {
        open: rows.length,
        rejected: false,
        ...(rows[0] === undefined ? {} : { approval: said === undefined ? rows[0] : { ...rows[0], because: said } }),
      };
    },
  });
  const ledger = (): AutoMoveMemory => (recorded.ledger ?? EMPTY_AUTO_MOVE_MEMORY) as AutoMoveMemory;
  const sweep = async (
    nowMs = NOW,
    settings: WardenConfig = config(),
    fleet: readonly WardenSessionView[] = [limited('s1', 'rate_limited', recorded.agents.get('s1'))],
  ) => await service.run({ fleet, config: settings, nowMs });
  /** One sweep over a ferret on a limit that resets at `resetAt`. */
  const sweepAt = async (resetAt: number | undefined, nowMs = NOW, settings: WardenConfig = config()) =>
    await sweep(nowMs, settings, [limited('s1', 'rate_limited', recorded.agents.get('s1'), resetAt)]);
  /** The owner approves the proposal the Warden raised last. */
  const approve = async (settings: WardenConfig = config(), nowMs = NOW) => {
    const proposal = recorded.proposed.at(-1);
    if (proposal === undefined) throw new Error('nothing was proposed');
    const { because: _because, reading: _reading, ...asked } = proposal;
    const row = raised.find(entry => entry.from === asked.from);
    const result = await service.approve(asked, settings, nowMs, row?.askId ?? 'A1');
    if ((result === 'moved' || result === 'waiting') && row !== undefined) raised.splice(raised.indexOf(row), 1);
    // The ask is closed with the owner's one Yes: a later look reads it as answered, never as open.
    if (result === 'waiting' && row !== undefined)
      answered.set(row.askId ?? 'A1', {
        askId: row.askId ?? 'A1',
        proposal: options.answeredTo === undefined ? asked : { ...asked, to: options.answeredTo },
        at: new Date(nowMs).toISOString(),
      });
    return result;
  };
  /** The login the move in flight was asked to go to. */
  const nextTarget = () => asked;
  return { service, recorded, ledger, sweep, sweepAt, approve, nextTarget, open: () => raised.length };
}

describe('what the one list of waiting ferrets may promise and show', () => {
  it('should say a ferret is resumed by itself only when it is automatic, resuming is allowed and nothing holds it', async () => {
    const allowed: WardenConfig = { ...config(), mayActAlone: { ...config().mayActAlone, resume: true } };
    const refused: WardenConfig = { ...config(), mayActAlone: { ...config().mayActAlone, resume: false } };
    should(await subject().service.resumesItself('s1', 'auto', allowed)).equal(true);
    // A ferret the owner drives is gone on for by ONE message once the table lets it run (`go-on-at-reset`), under the same two conditions.
    should(await subject().service.resumesItself('s1', 'interactive', allowed)).equal(true);
    should(await subject().service.resumesItself('s1', 'interactive', refused)).equal(false);
    should(await subject({ hold: 'a question' }).service.resumesItself('s1', 'interactive', allowed)).equal(false);
    should(await subject().service.resumesItself('s1', 'auto', refused)).equal(false);
    should(await subject({ hold: 'a question' }).service.resumesItself('s1', 'auto', allowed)).equal(false);
  });

  it('should mask the logins that were looked at, and leave them out when they cannot be masked', async () => {
    const none = async () =>
      facts({
        runtimes: [runtime('claude-a'), runtime('claude-b', { disabled: { source: 'runtime' } })],
        credentials: [credential('claude-a-login'), credential('claude-b-login')],
        tools: [tool('claude', true)],
      });
    const shown: (string | undefined)[] = [];
    await subject({
      facts: none,
      looked: shown,
      mask: async text => text.replaceAll('claude-b', '[masked]'),
    }).sweep();
    should(shown).have.length(1);
    should(shown[0]).containEql('[masked]');
    should(shown[0]).not.containEql('claude-b');

    // The detail is masked, the list of logins is not maskable: it is dropped, never shown raw.
    let calls = 0;
    const dropped: (string | undefined)[] = [];
    await subject({
      facts: none,
      looked: dropped,
      mask: async text => (calls++ === 0 ? text : Promise.reject(new Error('no mask'))),
    }).sweep();
    should(dropped).eql([undefined]);
  });
});

describe('WardenAutoMoveService.run', () => {
  it('should do nothing while moving is off', async () => {
    // Arrange
    const { recorded, sweep } = subject();

    // Act
    const result = await sweep(NOW, config({ enabled: false }));

    // Assert
    should(result.actions).deepEqual([]);
    should(recorded.moves).deepEqual([]);
  });

  it('should PROPOSE the move to the owner and move nothing: the Warden never changes a ferret’s login by itself', async () => {
    // Arrange
    const { recorded, ledger, sweep } = subject();

    // Act
    const result = await sweep();
    const again = await sweep(NOW + MINUTE);

    // Assert
    should(recorded.moves).deepEqual([]);
    should(recorded.proposed).deepEqual([
      {
        sessionId: 's1',
        from: 'claude-a-wrapper',
        to: 'claude-b-wrapper',
        trigger: 'rate_limited',
        episode: SOFT_EPISODE,
        because: 'claude-a-wrapper hit its usage limit',
      },
    ]);
    should(result.actions).deepEqual([
      {
        at: '2026-11-01T12:00:00.000Z',
        sessionId: 's1',
        action: 'failover',
        outcome: 'held',
        by: 'warden',
        actor: 'auto',
        fromAgent: 'claude-a-wrapper',
        detail:
          'Proposed moving it from claude-a-wrapper to claude-b-wrapper because claude-a-wrapper hit its usage limit. It waits for your approval.',
      },
    ]);
    should([...result.moved]).deepEqual([]);
    should(ledger().sessions.s1?.moves).deepEqual([]);
    // Asked once, then explained quietly once; later sweeps add nothing.
    should(again.actions[0]?.detail).match(/^Automatic moves off/);
    should((await sweep(NOW + 2 * MINUTE)).actions).deepEqual([]);
    should(recorded.proposed).have.length(1);
    should(recorded.journal).deepEqual(['fleet.warden_move_proposed']);
  });

  it('should say so, and list the ferret, when the approval cannot be raised', async () => {
    // Arrange
    const listed: string[] = [];
    const { recorded, sweep } = subject({
      propose: () => ({ refused: 'the board is full' }),
      failed: (_session, detail) => void listed.push(detail),
    });

    // Act
    const result = await sweep();

    // Assert
    should(recorded.moves).deepEqual([]);
    should(result.actions.map(action => action.outcome)).deepEqual(['failed']);
    should(result.actions[0]?.detail).containEql('could not be proposed to you: the board is full');
    should(listed).have.length(1);
  });

  it('should make the move when the owner approves it, with the note the ferret is handed and the hourly count', async () => {
    // Arrange
    const { recorded, ledger, sweep, approve } = subject();
    await sweep();

    // Act
    const outcome = await approve();

    // Assert
    should(outcome).equal('moved');
    should(recorded.moves).deepEqual([
      {
        sessionId: 's1',
        agent: 'claude-b-wrapper',
        note: "Ferretry's Warden moved you from claude-a-wrapper to claude-b-wrapper because claude-a-wrapper hit its usage limit.",
      },
    ]);
    should(ledger().sessions.s1?.moves).deepEqual(['2026-11-01T12:00:00.000Z']);
    should(recorded.events.map(event => event.type)).deepEqual(['warden.auto_moved']);
  });

  it('should refuse an approval for a ferret that has since left the login it was proposed from', async () => {
    // Arrange
    const { recorded, sweep, approve } = subject();
    await sweep();
    recorded.agents.set('s1', 'claude-c-wrapper');

    // Act
    const outcome = await approve();

    // Assert
    should(outcome).deepEqual({ refused: 'it is no longer on claude-a-wrapper, so it was not moved' });
    should(recorded.moves).deepEqual([]);
  });

  it('should refuse an approval when the login can no longer take the ferret, and say why', async () => {
    // Arrange: claude-b is switched off by the time the owner answers.
    let off = false;
    const { recorded, sweep, approve } = subject({
      facts: async () =>
        off
          ? facts({
              runtimes: [runtime('claude-a'), runtime('claude-b', { disabled: { source: 'runtime' } })],
              credentials: [credential('claude-a-login'), credential('claude-b-login')],
              tools: [tool('claude', true)],
            })
          : fleetFacts,
    });
    await sweep();
    off = true;

    // Act
    const outcome = await approve();

    // Assert
    should(outcome).have.property('refused');
    should((outcome as { refused: string }).refused).match(/^claude-b-wrapper cannot take it now\. Tried claude-b/);
    should(recorded.moves).deepEqual([]);
  });

  it('should refuse an approval for a ferret something of the owner’s has been opened on since', async () => {
    // Arrange
    let open = false;
    const { recorded, sweep, approve } = subject({ holdNow: () => (open ? 'it has an input card open' : undefined) });
    await sweep();
    open = true;

    // Act
    const outcome = await approve();

    // Assert
    should(outcome).deepEqual({
      refused: 'Not moved yet: it has an input card open. When that is done, press Approve again.',
    });
    should(recorded.moves).deepEqual([]);
  });

  it('should not move a ferret an owner card was opened on while the logins were being read', async () => {
    // Arrange: nothing open when the approval is read; a card by the time the facts are back.
    let open = false;
    const { recorded, sweep, approve } = subject({
      holdNow: () => (open ? 'it has an input card open' : undefined),
      facts: async () => {
        if (recorded.proposed.length > 0) open = true;
        return fleetFacts;
      },
    });
    await sweep();

    // Act
    const outcome = await approve();

    // Assert
    should(recorded.moves).deepEqual([]);
    should((outcome as { refused: string }).refused).containEql('it has an input card open');
  });

  it('should treat a hold read that throws as a hold, and move nothing', async () => {
    // Arrange
    const { recorded, sweep } = subject({
      holdNow: () => {
        throw new Error('accounts exploded');
      },
    });

    // Act
    const result = await sweep();

    // Assert
    should(recorded.moves).deepEqual([]);
    should(result.actions[0]?.detail).containEql('accounts exploded');
  });

  it('should not move a ferret holding an input card, a secret or an owner prompt, and record that once', async () => {
    // Arrange
    const { recorded, sweep } = subject({ hold: 'it has an input card open' });

    // Act
    const first = await sweep();
    const second = await sweep(NOW + MINUTE);

    // Assert
    should(recorded.moves).deepEqual([]);
    should(first.actions.map(action => [action.outcome, action.detail])).deepEqual([
      ['held', 'Not moved although claude-a-wrapper hit its usage limit: it has an input card open.'],
    ]);
    should(second.actions).deepEqual([]);
    should(recorded.notices).deepEqual([]);
  });

  it('should not move one ferret more often than the settings allow in an hour, and tell the owner', async () => {
    // Arrange
    const { recorded, sweep } = subject({ ledger: recordMove(EMPTY_AUTO_MOVE_MEMORY, 's1', NOW - 20 * MINUTE) });

    // Act
    const result = await sweep(NOW, config({ maxMovesPerHour: 1 }));

    // Assert
    should(recorded.moves).deepEqual([]);
    should(result.actions[0]?.outcome).equal('held');
    should(result.actions[0]?.detail).match(/already moved once in the last hour/);
    should(recorded.notices).have.length(1);
  });

  it('should not take the limit its conversation brought along for one of the login it has just reached', async () => {
    const { recorded, sweep } = subject({ ledger: recordMove(EMPTY_AUTO_MOVE_MEMORY, 's1', NOW) });

    const soon = await sweep(NOW + 4 * MINUTE);
    should(recorded.moves).deepEqual([]);
    should(recorded.proposed).deepEqual([]);
    should(soon.actions).deepEqual([]);
    should(recorded.notices).deepEqual([]);

    // Still on a limit when that is over: it is the new login's own, and there are moves left in the hour.
    await sweep(NOW + 6 * MINUTE);
    should(recorded.moves.length + recorded.proposed.length).equal(1);
  });

  it('should act on a new limit of the login it reached once those minutes are over', async () => {
    const until = (minutes: number) => NOW + minutes * MINUTE;
    const three = facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
      credentials: [
        credential('claude-a-login', {
          allowAutoMove: true,
          usage: { fiveHour: { usedPercent: 100, resetsAt: new Date(until(200)).toISOString() }, weekly: {} },
        }),
        credential('claude-b-login', { allowAutoMove: true, usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
        credential('claude-c-login', { allowAutoMove: true, usage: { fiveHour: { usedPercent: 20 }, weekly: {} } }),
      ],
      tools: [tool('claude', true)],
    });
    const { recorded, sweep, sweepAt } = subject({ facts: async () => three });
    await sweepAt(until(200));
    const [first] = recorded.moves;
    should(recorded.moves).have.length(1);

    // Its conversation still ends on the first limit; then it works; then the login it reached is used up too, with a reset of its own.
    await sweepAt(until(200), until(1));
    should(recorded.moves).have.length(1);
    await sweep(until(3), config(), [limited('s1', 'running', recorded.agents.get('s1'))]);
    await sweepAt(until(290), until(6));
    should(recorded.moves).have.length(2);
    should(recorded.moves[1]).not.deepEqual(first);
  });

  it('should tell the owner in one line which logins it tried and why when none can take the ferret', async () => {
    // Arrange
    const spent = facts({
      runtimes: [runtime('claude-a'), runtime('claude-b', { disabled: { source: 'runtime' } })],
      credentials: [credential('claude-a-login'), credential('claude-b-login')],
      tools: [tool('claude', true)],
    });
    const { recorded, sweep } = subject({ facts: async () => spent });

    // Act
    const result = await sweep();

    // Assert
    should(recorded.moves).deepEqual([]);
    should(recorded.notices).have.length(1);
    should(recorded.notices[0]?.subject).equal(
      'Not moved although claude-a-wrapper hit its usage limit: no login could take it. Tried claude-b (claude-b cannot launch: it is disabled.). It stays where it is; resume it yourself when the limit is over.',
    );
    should(result.actions[0]?.outcome).equal('held');
  });

  it('should not stop a ferret’s jobs on its own, and not wait for them: an approved move that finds jobs running is refused', async () => {
    // Arrange
    const { recorded, sweep, approve } = subject({ jobs: () => [job] });
    const asked = await sweep();

    // Act
    const outcome = await approve();

    // Assert: proposing touched nothing; the approved move reads the jobs and stays put.
    should(asked.actions.map(action => action.outcome)).deepEqual(['held']);
    should(recorded.stoppedFor).deepEqual([]);
    should(recorded.moves).deepEqual([]);
    should((outcome as { refused: string }).refused).match(
      /its background jobs are still running \(pid 4242 \(bun\)\)/,
    );
  });

  it('should journal an unreadable job read and carry on to the move: nothing held, nobody told', async () => {
    // Arrange
    const { recorded, sweep, approve } = subject({
      jobs: () => {
        throw new Error('pane gone');
      },
    });
    await sweep();

    // Act
    const outcome = await approve();

    // Assert: the advisory read left a diagnostic, and the move's own gate (the move port) was reached.
    should(recorded.journal).containEql('fleet.warden_auto_move_jobs_unread');
    should(recorded.moves).have.length(1);
    should(recorded.stoppedFor).deepEqual([]);
    should(outcome).not.have.property('refused');
  });

  it('should stop no job for a move the owner approved, whatever the settings and the wiring allow, naming them', async () => {
    for (const stopsJobs of [true, false]) {
      // Arrange
      const { recorded, sweep, approve } = subject({ jobs: () => [job], stopsJobs });
      const settings = config({ forceStopBackground: true });
      await sweep(NOW, settings);

      // Act
      const outcome = await approve(settings);

      // Assert
      should(recorded.stoppedFor).deepEqual([]);
      should(recorded.moves).deepEqual([]);
      should((outcome as { refused: string }).refused).match(
        /its background jobs are still running \(pid 4242 \(bun\)\)\. A move you approve stops no job\. Approve it again once they have ended\./,
      );
    }
  });

  it('should stop nothing and force nothing when force-stop is on but no job is in the way, and stay put on a refusal', async () => {
    // Arrange: the safety check still refuses — a blind spot, or a blocker that is no job of the ferret's.
    const { recorded, sweep, approve } = subject({
      jobs: () => [],
      move: () => {
        throw new Error('the pane could not be inspected');
      },
    });
    const settings = config({ forceStopBackground: true });
    await sweep(NOW, settings);

    // Act
    const outcome = await approve(settings);

    // Assert
    should(recorded.stoppedFor).deepEqual([]);
    should((outcome as { refused: string }).refused).match(/did not take: the pane could not be inspected/);
  });

  it('should refuse an approval, in words, when something throws while it is being made', async () => {
    // Arrange
    let broken = false;
    const { recorded, sweep, approve } = subject({
      facts: async () => {
        if (broken) throw new Error('the logins exploded');
        return fleetFacts;
      },
    });
    await sweep();
    broken = true;

    // Act
    const outcome = await approve();

    // Assert
    should(outcome).deepEqual({ refused: 'not moved: the logins exploded' });
    should(recorded.moves).deepEqual([]);
  });

  it('should say a move that did not take, and tell the owner, and leave the approval open', async () => {
    // Arrange
    const { recorded, sweep, approve } = subject({
      move: () => {
        throw new Error('the safety check refused');
      },
    });
    await sweep();

    // Act
    const outcome = await approve();

    // Assert
    should((outcome as { refused: string }).refused).match(/did not take: the safety check refused/);
    should(recorded.notices).have.length(1);
  });

  it('should forget what a ferret was held for once its limit is over, so a new limit is told afresh', async () => {
    // Arrange
    const { ledger, sweep } = subject({ hold: 'it has an input card open' });
    await sweep();

    // Act
    await sweep(NOW + MINUTE, config(), [limited('s1', 'running')]);
    const reset = ledger();
    const again = await sweep(NOW + 2 * MINUTE);

    // Assert
    should(reset.sessions.s1?.held).be.undefined();
    should(again.actions.map(action => action.outcome)).deepEqual(['held']);
  });

  it('should say so and start over when the stored ledger is not a ledger', async () => {
    // Arrange
    const { recorded, sweep } = subject({ ledger: { sessions: 'garbage' } });

    // Act
    const result = await sweep();

    // Assert
    should(recorded.journal).containEql('fleet.warden_auto_move_ledger_reset');
    should(result.actions.map(action => action.outcome)).deepEqual(['held']);
    should(recorded.proposed).have.length(1);
  });
});

describe('WardenAutoMoveService: one ledger for the sweep and the budget stop', () => {
  it('should let a budget stop that comes during a sweep see the sweep’s proposal, and not ask for the same move twice', async () => {
    // Arrange: the sweep's proposal is in flight when the budget stop asks.
    const { service, recorded, sweep } = subject();

    // Act
    await sweep();
    const relocated = await service.relocate(overBudget, config(), NOW + 1_000);

    // Assert
    should(recorded.proposed).have.length(1);
    should(recorded.moves).deepEqual([]);
    should(relocated.away).be.false();
  });

  it('should count an approved move against a later move of the same ferret within the hour', async () => {
    // Arrange
    const { service, recorded, sweep, approve } = subject();
    await sweep();
    await approve();
    const now = { ...overBudget, agent: 'claude-b-wrapper' };

    // Act
    const result = await service.relocate(now, config({ maxMovesPerHour: 1 }), NOW + 10 * MINUTE);

    // Assert
    should(recorded.moves).have.length(1);
    should(result.away).be.false();
    should(result.action?.detail).match(/already moved once in the last hour/);
  });
});

describe('WardenAutoMoveService.relocate', () => {
  it('should propose moving a ferret whose login passed its hard budget, when that is a trigger', async () => {
    // Arrange
    const { service, recorded } = subject();
    const other = subject();

    // Act
    const result = await service.relocate(overBudget, config(), NOW);
    const notTrigger = await other.service.relocate(overBudget, config({ when: ['rate_limited'] }), NOW);

    // Assert: nothing is moved, so nothing is "away" and the budget stop goes on as it was going to.
    should(result.away).be.false();
    should(result.action?.outcome).equal('held');
    should(recorded.moves).deepEqual([]);
    should(recorded.proposed.map(proposal => [proposal.trigger, proposal.to, proposal.because])).deepEqual([
      ['budget_exceeded', 'claude-b-wrapper', 'claude-a-wrapper passed its hard spend budget on this machine'],
    ]);
    should(notTrigger.away).be.false();
    should(other.recorded.proposed).deepEqual([]);
  });

  it('should propose a budget move without touching the ferret’s jobs: they are dealt with when the owner approves', async () => {
    // Arrange
    const { service, recorded } = subject({ jobs: () => [job] });

    // Act
    const result = await service.relocate(overBudget, config(), NOW);

    // Assert
    should(result.away).be.false();
    should(result.action?.outcome).equal('held');
    should(recorded.stoppedFor).deepEqual([]);
    should(recorded.proposed).have.length(1);
  });
});

describe('WardenAutoMoveService when a port fails', () => {
  it('should record an unexpected failure once, journal it, and not try again this episode', async () => {
    // Arrange
    let looks = 0;
    const { recorded, sweep } = subject({
      facts: async () => {
        looks += 1;
        throw new Error('the fleet catalog could not be read');
      },
    });

    // Act
    const first = await sweep();
    const second = await sweep(NOW + MINUTE);

    // Assert
    should(first.actions.map(action => [action.outcome, action.detail])).deepEqual([
      ['failed', 'Not moved: the fleet catalog could not be read.'],
    ]);
    should(recorded.journal).deepEqual(['fleet.warden_auto_move_failed']);
    should(second.actions).deepEqual([]);
    should(looks).equal(1);
  });
});

describe('WardenAutoMoveService when a provider is down', () => {
  it('C-110 holds the ferret once, lists it once, and proposes it on the sweep after the provider is back', async () => {
    // Arrange
    let down = true;
    const listed: string[] = [];
    const { recorded, sweep } = subject({
      facts: async () => {
        if (down) throw new FactsUnavailableError('the logins could not be read, so no login can be chosen');
        return fleetFacts;
      },
      failed: (_session, detail) => void listed.push(detail),
    });

    // Act
    const first = await sweep();
    const second = await sweep(NOW + MINUTE);
    down = false;
    const third = await sweep(NOW + 2 * MINUTE);

    // Assert: a retryable hold, never the terminal error; recorded and listed once; proposed after recovery.
    should(first.actions.map(action => action.outcome)).deepEqual(['held']);
    should(first.actions[0]?.detail).containEql('the logins could not be read');
    should(first.actions[0]?.detail).containEql('tries again on the next sweep');
    should(second.actions).deepEqual([]);
    should(listed).have.length(1);
    should(recorded.journal).deepEqual(['fleet.warden_auto_move_unavailable', 'fleet.warden_move_proposed']);
    should(third.actions.map(action => action.outcome)).deepEqual(['held']);
    should(recorded.proposed).have.length(1);
    should(recorded.moves).deepEqual([]);
  });

  it('should hold the ferret all the same when the list of waiting ferrets cannot take it', async () => {
    const { sweep } = subject({
      facts: async () => {
        throw new FactsUnavailableError('the logins could not be read, so no login can be chosen');
      },
      failed: () => {
        throw new Error('the list could not be written');
      },
    });
    should((await sweep()).actions.map(action => action.outcome)).deepEqual(['held']);
  });
});

describe('WardenAutoMoveService.failoverTarget', () => {
  const source = { agent: 'claude-a-wrapper', harness: 'claude' as const, model: 'exact-model' };

  it('should answer the wrapper of the login the verdict named when it is ready, with no note', async () => {
    // Arrange
    const { service } = subject();

    // Act
    const target = await service.failoverTarget(source, 'claude-b', config());

    // Assert
    should(target).deepEqual({ agent: 'claude-b-wrapper' });
  });

  it('should answer the best ready login and why, when the named one is below the headroom floor', async () => {
    // Arrange
    const tight = facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
      credentials: [
        credential('claude-a-login'),
        credential('claude-b-login', { usage: { fiveHour: { usedPercent: 90 }, weekly: {} } }),
        credential('claude-c-login'),
      ],
      tools: [tool('claude', true)],
    });
    const { service } = subject({ facts: async () => tight });

    // Act
    const target = await service.failoverTarget(source, 'claude-b', config({ minHeadroomPercent: 20 }));
    const lowered = await service.failoverTarget(source, 'claude-b', config({ minHeadroomPercent: 5 }));

    // Assert
    should(target.agent).equal('claude-c-wrapper');
    should(target.note).match(/^claude-b was turned down \(only 10% is left/);
    should(lowered).deepEqual({ agent: 'claude-b-wrapper' });
  });

  it('should refuse, naming every login tried, when none can take it', async () => {
    // Arrange
    const none = facts({
      runtimes: [runtime('claude-a'), runtime('claude-b')],
      credentials: [
        credential('claude-a-login'),
        credential('claude-b-login', { usage: { fiveHour: { usedPercent: 100 }, weekly: {} } }),
      ],
      tools: [tool('claude', true)],
    });
    const { service } = subject({ facts: async () => none });

    // Act
    const refused = service.failoverTarget(source, 'claude-b', config());

    // Assert
    await refused.then(
      () => should.fail('it was moved', 'it was refused'),
      (error: Error) => should(error.message).match(/^no login could take it\. Tried claude-b/),
    );
  });
});

describe('WardenAutoMoveService.moveCandidates', () => {
  it('should list the ready logins for each ferret, most headroom first and a never-read one last', async () => {
    // Arrange
    const { service } = subject();

    // Act
    const listed = await service.moveCandidates(
      [limited('s1'), limited('s2', 'rate_limited', 'claude-b-wrapper')],
      config(),
    );

    // Assert
    should(listed).deepEqual([
      { sessionId: 's1', currentAgent: 'claude-a-wrapper', candidates: ['claude-b-wrapper', 'claude-c-wrapper'] },
      // a was never read, so it comes after the measured c.
      { sessionId: 's2', currentAgent: 'claude-b-wrapper', candidates: ['claude-c-wrapper', 'claude-a-wrapper'] },
    ]);
  });

  it('should list no candidates when the fleet cannot be read, and skip a ferret with no recorded login', async () => {
    // Arrange
    const broken = subject({
      facts: async () => {
        throw new Error('no facts');
      },
    });
    const nameless = { ...limited('s3'), config: { ...limited('s3').config, agent: undefined } } as WardenSessionView;

    // Act
    const unread = await broken.service.moveCandidates([limited('s1')], config());
    const skipped = await subject().service.moveCandidates([nameless], config());

    // Assert
    should(unread).deepEqual([{ sessionId: 's1', currentAgent: 'claude-a-wrapper', candidates: [] }]);
    should(skipped).deepEqual([]);
  });
});

describe('a move to a login with no fresh reading', () => {
  const stale = (name: string) =>
    credential(`${name}-login`, {
      usage: { at: new Date(NOW - 5 * MINUTE).toISOString(), fiveHour: { usedPercent: 10 }, weekly: {} },
    });
  const staleFleet = facts({
    runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
    credentials: [credential('claude-a-login'), stale('claude-b'), stale('claude-c')],
    tools: [tool('claude', true)],
    now: new Date(NOW).toISOString(),
  });

  it('should only PROPOSE it, saying "no fresh reading", and never move the ferret itself', async () => {
    // Arrange
    const { recorded, sweep } = subject({ facts: async () => staleFleet });

    // Act
    const result = await sweep();

    // Assert
    should(recorded.moves).deepEqual([]);
    should(recorded.proposed.map(entry => [entry.to, entry.reading])).deepEqual([
      ['claude-b-wrapper', 'no fresh reading: unknown (last read 5 min ago)'],
    ]);
    should(result.actions[0]?.detail).match(
      /\(no fresh reading: unknown \(last read 5 min ago\)\)\. It waits for your approval/,
    );
  });

  it('should name the reading when a verdict’s move is proposed, and not when the login was measured', async () => {
    // Arrange
    const { service, recorded } = subject({ facts: async () => staleFleet });
    const verdict = {
      sessionId: 's1',
      source: { agent: 'claude-a-wrapper', harness: 'claude' as const, model: 'exact-model' },
      named: 'claude-b-wrapper',
    };

    // Act
    const target = await service.failover(verdict, config(), NOW);

    // Assert
    should(target).deepEqual({
      agent: 'claude-b-wrapper',
      note: 'claude-b-wrapper has no fresh reading: unknown (last read 5 min ago).',
    });
    should(recorded.proposed.map(entry => entry.reading)).deepEqual([
      'no fresh reading: unknown (last read 5 min ago)',
    ]);
  });

  it('should propose a measured login with room instead of an unread one the verdict named, and say so', async () => {
    // Arrange: b has no fresh reading, c was read now and has room; the verdict names b.
    const mixed = facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
      credentials: [
        credential('claude-a-login'),
        stale('claude-b'),
        credential('claude-c-login', { usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
      ],
      tools: [tool('claude', true)],
      now: new Date(NOW).toISOString(),
    });
    const { service, recorded } = subject({ facts: async () => mixed });

    // Act
    const target = await service.failover(
      {
        sessionId: 's1',
        source: { agent: 'claude-a-wrapper', harness: 'claude' },
        named: 'claude-b-wrapper',
      },
      config(),
      NOW,
    );

    // Assert: the owner is asked about c, with no "no fresh reading" hedge, and the note says why b was passed over.
    should(target.agent).equal('claude-c-wrapper');
    should(target.note).match(
      /^claude-b-wrapper was turned down \(no fresh reading: .*a measured login with room was preferred\)/,
    );
    should(recorded.proposed.map(entry => [entry.to, entry.reading])).deepEqual([['claude-c-wrapper', undefined]]);
    should(recorded.moves).deepEqual([]);
  });

  it('should add the reading to the note of a verdict that named a refused login', async () => {
    // Arrange: the verdict names the login the ferret is on, so the best other login is taken instead.
    const { service } = subject({ facts: async () => staleFleet });

    // Act
    const target = await service.failover(
      {
        sessionId: 's1',
        source: { agent: 'claude-a-wrapper', harness: 'claude' },
        named: 'claude-a-wrapper',
      },
      config(),
      NOW,
    );

    // Assert
    should(target.note).match(
      /^claude-a-wrapper was turned down \(.*\), so it went to claude-b instead\. claude-b-wrapper has no fresh reading/,
    );
  });
});

describe('the words of a proposal raised for a reason that is not an investigation', () => {
  it('should say the same reason when the owner declines as it was raised with', async () => {
    // Arrange: exercise the actual Asks adapter rather than supplying a reason in a fake approval.
    const reason = 'it died 3 times in a row on claude-a-wrapper';
    const { asks } = wardenAsks();
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
    const { service, recorded } = subject({
      approvals: (...args) => agenda.moveApprovals(...args),
      propose: async (proposal, because, reading) => {
        await agenda.proposeMove(proposal, proposalWords(proposal, 's1', because, reading));
        return 'raised' as const;
      },
    });
    await service.failover(
      {
        sessionId: 's1',
        source: { agent: 'claude-a-wrapper', harness: 'claude' },
        named: '',
        because: 'it died 3 times in a row on claude-a-wrapper',
      },
      config(),
      NOW,
    );
    const proposal = recorded.proposed.at(-1);
    if (proposal === undefined) throw new Error('nothing was proposed');
    const { because: raisedWith, reading: _reading, ...asked } = proposal;
    const seen = await agenda.moveApprovals('s1', 'claude-a-wrapper');
    const row = await asks.show(seen.approval?.askId as never);
    should(row?.why).not.containEql('Investigation');

    // Act
    await service.declined(asked);

    // Assert
    should(raisedWith).equal('it died 3 times in a row on claude-a-wrapper');
    should(JSON.stringify(recorded.leads.at(-1)?.cause)).containEql('it died 3 times in a row on claude-a-wrapper');
    should(JSON.stringify(recorded.leads.at(-1)?.cause)).not.containEql('investigation');

    // Approval reporting must use those same words, including when a safety check refuses it.
    recorded.agents.set('s1', 'claude-c-wrapper');
    await service.approve(asked, config(), NOW, seen.approval?.askId ?? '');
    should(JSON.stringify(recorded.leads.at(-1)?.cause)).containEql(reason);
  });

  it('should still report an approval refusal and a decline when the optional reason cannot be read', async () => {
    // Arrange
    const { service, recorded } = subject({
      readLedger: () => {
        throw new Error('unreadable');
      },
    });
    const proposal: MoveProposal = {
      sessionId: 's1',
      from: 'claude-a-wrapper',
      to: 'claude-b-wrapper',
      trigger: 'verdict',
      episode: 'h1',
    };
    recorded.agents.set('s1', 'claude-c-wrapper');

    // Act
    const approved = await service.approve(proposal, config(), NOW, 'A1');
    const declined = await service.declined(proposal);

    // Assert
    should(approved).not.equal('moved');
    should(declined).be.true();
    should(recorded.leads).have.length(2);
  });

  it('should tell the lead alone that the owner said No, and that a question stands: never the owner\u2019s list of ferrets that could not switch', async () => {
    // Arrange: a ferret without a lead is asked
    const { service, recorded } = subject();
    await service.failover(
      { sessionId: 's1', source: { agent: 'claude-a-wrapper', harness: 'claude' }, named: '' },
      config(),
      NOW,
    );
    const asked = recorded.proposed.at(-1) as (typeof recorded.proposed)[number];

    // Act: the owner says No
    await service.declined({ ...asked });

    // Assert: every line to the lead about the question is for the lead alone
    should(recorded.leads.length).be.above(1);
    should(recorded.leads.every(lead => lead.leadOnly === true)).be.true();
  });

  it('should still say investigation for a verdict that gave no reason of its own', async () => {
    // Arrange
    const { service, recorded } = subject();
    await service.failover(
      { sessionId: 's1', source: { agent: 'claude-a-wrapper', harness: 'claude' }, named: '' },
      config(),
      NOW,
    );
    const {
      because: _because,
      reading: _reading,
      ...asked
    } = recorded.proposed.at(-1) as (typeof recorded.proposed)[number];

    // Act
    await service.declined(asked);

    // Assert
    should(JSON.stringify(recorded.leads.at(-1)?.cause)).containEql('investigation');
  });
});

describe('WardenAutoMoveService.failover', () => {
  it('should not propose a verdict’s move for a ferret that was already moved as often as the settings allow in an hour', async () => {
    // Arrange: the owner approved one move a moment ago.
    const { service, recorded, sweep, approve } = subject();
    await sweep();
    await approve();
    recorded.agents.set('s1', 'claude-a-wrapper');
    recorded.proposed.length = 0;

    // Act
    const refusal = await service
      .failover(
        {
          sessionId: 's1',
          source: { agent: 'claude-a-wrapper', harness: 'claude' },
          named: 'claude-b-wrapper',
        },
        config({ maxMovesPerHour: 1 }),
        NOW + 10 * MINUTE,
      )
      .catch((error: Error) => error);

    // Assert
    should((refusal as Error).message).match(/^not moved: it was already moved once in the last hour/);
    should(recorded.proposed).deepEqual([]);
  });

  it('should PROPOSE a verdict’s move to another login instead of running it, and run nothing', async () => {
    // Arrange
    const { service, recorded } = subject();

    // Act
    const target = await service.failover(
      {
        sessionId: 's1',
        source: { agent: 'claude-a-wrapper', harness: 'claude' },
        named: 'claude-b-wrapper',
      },
      config(),
      NOW,
    );

    // Assert
    should(target).deepEqual({ agent: 'claude-b-wrapper' });
    should(recorded.moves).deepEqual([]);
    should(recorded.proposed.map(proposal => [proposal.trigger, proposal.from, proposal.to])).deepEqual([
      ['verdict', 'claude-a-wrapper', 'claude-b-wrapper'],
    ]);
    should((recorded.ledger as AutoMoveMemory).sessions.s1?.proposed).deepEqual({
      askId: 'A1',
      at: new Date(NOW).toISOString(),
      trigger: 'verdict',
      from: 'claude-a-wrapper',
    });
  });

  describe('one approval per ferret and login', () => {
    const verdict = (to: string, from = 'claude-a-wrapper') => ({
      sessionId: 's1',
      source: { agent: from, harness: 'claude' as const },
      named: to,
    });

    it('should raise ONE approval for two verdicts about the same ferret on the same login, and refuse the second in words', async () => {
      // Arrange: the first verdict asked the owner (still open, or turned down: the ledger cannot tell).
      const { service, recorded } = subject();
      await service.failover(verdict('claude-b-wrapper'), config(), NOW);

      // Act: a later verdict, even one that names another login.
      const second = await service
        .failover(verdict('claude-c-wrapper'), config(), NOW + 5 * MINUTE)
        .catch((error: Error) => error);

      // Assert
      should((second as Error).message).equal(
        'not moved: you were already asked about moving it off claude-a-wrapper, so it was not proposed again',
      );
      should(recorded.proposed.map(entry => entry.to)).deepEqual(['claude-b-wrapper']);
      should(recorded.journal.filter(type => type === 'fleet.warden_move_proposed')).have.length(1);
    });

    it('should not raise a second approval for a verdict when a sweep already asked about this ferret on this login', async () => {
      // Arrange: a usage limit asked first.
      const { service, recorded, sweep } = subject();
      await sweep();

      // Act
      const refusal = await service
        .failover(verdict('claude-c-wrapper'), config(), NOW + MINUTE)
        .catch((error: Error) => error);

      // Assert
      should((refusal as Error).message).match(
        /^not moved: you were already asked about moving it off claude-a-wrapper/,
      );
      should(recorded.proposed).have.length(1);
    });

    it('should ask again about a different login the ferret is on later: the question is per login', async () => {
      // Arrange: asked about a; a person moved the ferret to c.
      const { service, recorded } = subject();
      await service.failover(verdict('claude-b-wrapper'), config(), NOW);
      recorded.agents.set('s1', 'claude-c-wrapper');

      // Act
      const target = await service.failover(verdict('claude-b-wrapper', 'claude-c-wrapper'), config(), NOW + MINUTE);

      // Assert
      should(target.agent).equal('claude-b-wrapper');
      should(recorded.proposed.map(entry => [entry.from, entry.to])).deepEqual([
        ['claude-a-wrapper', 'claude-b-wrapper'],
        ['claude-c-wrapper', 'claude-b-wrapper'],
      ]);
    });
  });

  it('should refuse a verdict’s move, saying why, when the approval cannot be raised', async () => {
    // Arrange
    const { service } = subject({ propose: () => ({ refused: 'the board is full' }) });

    // Act
    const refusal = await service
      .failover(
        {
          sessionId: 's1',
          source: { agent: 'claude-a-wrapper', harness: 'claude' },
          named: 'claude-b-wrapper',
        },
        config(),
        NOW,
      )
      .catch((error: Error) => error);

    // Assert
    should((refusal as Error).message).equal('not moved: it could not be proposed to you: the board is full');
  });

  it('should not carry out a verdict’s move on a ferret something of the owner’s is open on, and run nothing', async () => {
    // Arrange
    const { service, recorded } = subject({ hold: 'it has an input card open' });

    // Act
    const refusal = await service
      .failover(
        {
          sessionId: 's1',
          source: { agent: 'claude-a-wrapper', harness: 'claude' },
          named: 'claude-b-wrapper',
        },
        config(),
        NOW,
      )
      .catch((error: Error) => error);

    // Assert
    should((refusal as Error).message).equal('not moved: it has an input card open');
    should(recorded.ledger).be.undefined();
  });

  it('should not carry out a verdict’s move on a ferret that is no longer on the login the verdict was about', async () => {
    // Arrange: a sweep or a person already moved it.
    const { service, recorded } = subject();
    recorded.agents.set('s1', 'claude-c-wrapper');

    // Act
    const refusal = await service
      .failover(
        {
          sessionId: 's1',
          source: { agent: 'claude-a-wrapper', harness: 'claude' },
          named: 'claude-b-wrapper',
        },
        config(),
        NOW,
      )
      .catch((error: Error) => error);

    // Assert
    should((refusal as Error).message).equal('it is no longer on the login the verdict was about, so it was not moved');
  });
});

describe('WardenAutoMoveService: the owner’s targets are a hard list', () => {
  const left = (usedPercent: number) => ({ usage: { fiveHour: { usedPercent }, weekly: {} } });
  /** The ferret's own login, a personal login the owner listed, and a WORK login with far more room. */
  const withWork = (personalUsed: number) =>
    facts({
      // The work login is listed FIRST: nothing but the owner's list keeps the ferret off it.
      runtimes: [runtime('claude-a'), runtime('claude-office'), runtime('personal-a')],
      credentials: [
        credential('claude-a-login'),
        credential('claude-office-login', left(1)),
        credential('personal-a-login', left(personalUsed)),
      ],
      tools: [tool('claude', true)],
    });

  it('should propose the listed login, and only it, though another login has the most headroom', async () => {
    // Arrange
    const unlisted = subject({ facts: async () => withWork(40) });
    const listed = subject({ facts: async () => withWork(40) });

    // Act
    await unlisted.sweep();
    await listed.sweep(NOW, config({ targets: ['personal-a'] }));

    // Assert: with no list the work login wins, which is exactly what the list forbids
    should(unlisted.recorded.proposed.map(proposal => proposal.to)).deepEqual(['claude-office-wrapper']);
    should(listed.recorded.proposed.map(proposal => proposal.to)).deepEqual(['personal-a-wrapper']);
  });

  it('should move onto the login the person said Yes to although it has less room than the floor', async () => {
    // Arrange: asked at a floor of 3 about a login with 5% left; by the time of the Yes the floor is 20.
    const near = subject({ facts: async () => withWork(95) });
    await near.sweep(NOW, config({ targets: ['personal-a'], minHeadroomPercent: 3 }));
    const proposal = near.recorded.proposed.at(-1) as MoveProposal;
    should(proposal.to).equal('personal-a-wrapper');

    // Act: the person's Yes is not held to the room the Warden asks of a login it chooses itself
    const outcome = await near.service.approve(
      proposal,
      config({ targets: ['personal-a'], minHeadroomPercent: 20 }),
      NOW + MINUTE,
      'A1',
    );

    // Assert
    should(outcome).equal('moved');
    should(near.recorded.moves.map(move => move.agent)).deepEqual(['personal-a-wrapper']);
  });

  it('should NOT propose the other login when the listed one has no headroom: it stays, and the owner is told once', async () => {
    // Arrange: personal-a is 95% used, under the 20% floor; claude-office is nearly empty.
    const { recorded, sweep } = subject({ facts: async () => withWork(95) });
    const listed = config({ targets: ['personal-a'], minHeadroomPercent: 20 });

    // Act
    const first = await sweep(NOW, listed);
    const second = await sweep(NOW + MINUTE, listed);

    // Assert
    should(recorded.moves).deepEqual([]);
    // A login under the room the settings ask for is still a login a person may pick: the card lists it with what is left (5%), and none outside the list.
    should(first.actions[0]?.detail).containEql('Proposed moving it from claude-a-wrapper to personal-a-wrapper');
    should(first.actions[0]?.detail).not.containEql('claude-office');
    should(recorded.proposed.map(proposal => proposal.to)).deepEqual(['personal-a-wrapper']);
    should(recorded.logins[0]?.map(login => [login.wrapper, login.room])).deepEqual([
      ['personal-a-wrapper', '5% left'],
    ]);
    // The next look asks nothing more: the question stands.
    should(recorded.proposed).have.length(1);
    should(second.actions[0]?.detail).containEql('stay off because the move approval is still unanswered');
  });

  it('should keep a ferret on a codex work login inside the list too', async () => {
    // Arrange
    const codex = facts({
      runtimes: [
        runtime('codex-a', { harness: 'codex' }),
        runtime('codex-personal', { harness: 'codex' }),
        runtime('codex-loai', { harness: 'codex' }),
      ],
      credentials: [
        credential('codex-a-login', { harness: 'codex' }),
        credential('codex-personal-login', { harness: 'codex', ...left(97) }),
        credential('codex-loai-login', { harness: 'codex', ...left(1) }),
      ],
      tools: [tool('codex', true)],
    });
    const { recorded, sweep } = subject({ facts: async () => codex });
    recorded.agents.set('s1', 'codex-a-wrapper');
    const view = {
      config: { id: 's1', mode: 'auto', agent: 'codex-a-wrapper', harness: 'codex', model: 'exact-model' },
      state: { status: 'rate_limited' },
      hasLiveMonitor: true,
    } as WardenSessionView;

    // Act
    await sweep(NOW, config({ targets: ['codex-personal'] }), [view]);

    // Assert
    should(recorded.moves).deepEqual([]);
  });
});

describe('WardenAutoMoveService: nowhere to go, so wait and resume at the reset', () => {
  /** Every other login is switched off: no headroom anywhere. */
  const spent = facts({
    runtimes: [runtime('claude-a'), runtime('claude-b', { disabled: { source: 'runtime' } })],
    credentials: [credential('claude-a-login'), credential('claude-b-login')],
    tools: [tool('claude', true)],
  });
  const RESET_PAST = NOW - 5 * MINUTE;

  it('should resume the ferret by rule once its limit has reset, recording it as automatic and telling the owner once', async () => {
    // Arrange
    const { recorded, ledger, sweepAt } = subject({ facts: async () => spent });

    // Act
    const result = await sweepAt(RESET_PAST);

    // Assert
    should(recorded.moves).deepEqual([]);
    should(recorded.resumed).deepEqual(['s1']);
    should([...result.resumed]).deepEqual(['s1']);
    should([...result.moved]).deepEqual([]);
    should(result.actions.map(action => [action.action, action.outcome, action.actor, action.by])).deepEqual([
      ['failover', 'held', 'auto', 'warden'],
      ['resume', 'done', 'auto', 'warden'],
    ]);
    should(result.actions[1]?.detail).match(/^Resumed it on its own: the claude-a-wrapper limit reset at /);
    should(recorded.notices).have.length(1);
    should(recorded.notices[0]?.subject).containEql('is being resumed now');
    should(ledger().sessions.s1?.resumed).equal(new Date(RESET_PAST).toISOString());
    should(recorded.journal).containEql('fleet.warden_auto_resumed');
  });

  it('should wait before the reset, say when it will resume in Pacific time, and resume once it has passed', async () => {
    // Arrange: resets 2026-11-03 17:00Z = 9:00 AM PST.
    const reset = Date.parse('2026-11-03T17:00:00.000Z');
    const { recorded, ledger, sweepAt, sweep } = subject({ facts: async () => spent });

    // Act
    const before = await sweepAt(reset);
    const remembered = ledger().sessions.s1?.waiting;
    const during = await sweepAt(reset, reset - MINUTE);
    const after = await sweepAt(reset, reset + MINUTE);
    await sweep(reset + 2 * MINUTE, config(), [limited('s1', 'running')]);

    // Assert
    should(before.actions.map(action => action.action)).deepEqual(['failover']);
    should(before.actions[0]?.detail).match(
      /It stays where it is and resumes on its own at Tue, Nov 3, 9:00\sAM PST\.$/,
    );
    should(recorded.notices).have.length(1);
    // It is remembered as waiting for this reset, so it is found again when Ferrets stops showing the limit …
    should(remembered).equal('2026-11-03T17:00:00.000Z');
    should(during.actions).deepEqual([]);
    should(after.actions.map(action => [action.action, action.outcome])).deepEqual([['resume', 'done']]);
    should(recorded.resumed).deepEqual(['s1']);
    should(recorded.resumeNotes[0]).match(
      /^Ferretry's Warden: the usage limit on claude-a-wrapper has reset \(Nov 3, 9:00\sAM PST\)\. Re-read your last turn, then continue from where you stopped\.$/,
    );
    // … and forgotten once it is off the limit.
    should(ledger().sessions.s1?.held).be.undefined();
    should(waitingFerrets(ledger())).deepEqual([]);
  });

  it('should name the ferrets it is waiting for, so the sweep can look at them after Ferrets drops the limit', async () => {
    // Arrange
    const reset = Date.parse('2026-11-03T17:00:00.000Z');
    const { ledger, sweepAt } = subject({ facts: async () => spent });

    // Act
    await sweepAt(reset);

    // Assert
    should(waitingFerrets(ledger())).deepEqual(['s1']);
  });

  it('should not wait on a later reset under the memory of an earlier one', async () => {
    // Arrange
    const first = Date.parse('2026-11-03T17:00:00.000Z');
    const second = Date.parse('2026-11-03T22:00:00.000Z');
    const { ledger, sweepAt } = subject({ facts: async () => spent });

    // Act
    await sweepAt(first);
    await sweepAt(second, first - MINUTE);

    // Assert
    should(ledger().sessions.s1?.waiting).equal('2026-11-03T22:00:00.000Z');
  });

  it('should resume at most once for one reset, even while the ferret still reads as limited', async () => {
    // Arrange
    const { recorded, sweepAt } = subject({ facts: async () => spent });

    // Act
    await sweepAt(RESET_PAST);
    const again = await sweepAt(RESET_PAST, NOW + MINUTE);

    // Assert
    should(recorded.resumed).deepEqual(['s1']);
    should(again.actions).deepEqual([]);
    should([...again.resumed]).deepEqual([]);
  });

  it('should resume again for a later reset, once the earlier one is over', async () => {
    // Arrange
    const later = NOW + 6 * 60 * MINUTE;
    const { recorded, ledger, sweepAt, sweep } = subject({ facts: async () => spent });

    // Act
    await sweepAt(RESET_PAST);
    await sweep(NOW + MINUTE, config(), [limited('s1', 'running')]);
    const settled = ledger().sessions.s1;
    await sweepAt(later, later + MINUTE);

    // Assert
    should(settled?.resumed).be.undefined();
    should(recorded.resumed).deepEqual(['s1', 's1']);
  });

  describe('a ferret the owner drives, at the reset of its limit', () => {
    /** A person's own terminal, still reading rate_limited, with a limit that resets at `resetAt`. */
    const driven = (resetAt: number, id = 's1', agent = 'claude-a-wrapper'): WardenSessionView =>
      ({
        config: { id, mode: 'interactive', agent, harness: 'claude', model: 'exact-model' },
        state: { status: 'rate_limited', quota: { resetAt } },
        hasLiveMonitor: true,
      }) as WardenSessionView;
    const RESET = NOW + 60 * MINUTE;

    it('should say nothing and type nothing before the reset or inside the minute Claude needs to go on by itself', async () => {
      // Arrange
      const { recorded, ledger, sweep } = subject({ facts: async () => spent });

      // Act
      await sweep(NOW, config(), [driven(RESET)]);
      const atReset = await sweep(RESET, config(), [driven(RESET)]);
      const inside = await sweep(RESET + 30_000, config(), [driven(RESET)]);

      // Assert
      should(recorded.said).deepEqual([]);
      should(recorded.resumed).deepEqual([]);
      should([...atReset.resumed, ...inside.resumed]).deepEqual([]);
      should(ledger().sessions.s1?.resumed).be.undefined();
    });

    it('should send exactly ONE message, never a start, when the limit still stops it a minute after the reset', async () => {
      // Arrange
      const { recorded, ledger, sweep } = subject({ facts: async () => spent });

      // Act
      await sweep(NOW, config(), [driven(RESET)]);
      const after = await sweep(RESET + MINUTE, config(), [driven(RESET)]);

      // Assert
      should(recorded.said).have.length(1);
      should(recorded.said[0]?.sessionId).equal('s1');
      should(recorded.said[0]?.message).match(/^Ferretry's Warden: the usage limit on claude-a-wrapper has reset \(/);
      should(recorded.said[0]?.message).endWith('Continue from where you stopped.');
      should(recorded.resumed).deepEqual([]);
      should([...after.resumed]).deepEqual(['s1']);
      should(after.actions.map(action => [action.action, action.outcome])).deepEqual([['resume', 'done']]);
      should(after.actions[0]?.detail).match(/^Went on for it: the claude-a-wrapper limit reset at /);
      should(ledger().sessions.s1?.resumed).equal(new Date(RESET).toISOString());
    });

    it('should go on only once for one reset, also while it still reads limited and after a restart of the Warden', async () => {
      // Arrange
      const first = subject({ facts: async () => spent });
      await first.sweep(NOW, config(), [driven(RESET)]);
      await first.sweep(RESET + MINUTE, config(), [driven(RESET)]);
      // A second Warden that reads the first one's ledger.
      const second = subject({ facts: async () => spent, ledger: first.recorded.ledger });

      // Act
      await first.sweep(RESET + 2 * MINUTE, config(), [driven(RESET)]);
      await second.sweep(RESET + 3 * MINUTE, config(), [driven(RESET)]);

      // Assert
      should(first.recorded.said).have.length(1);
      should(second.recorded.said).deepEqual([]);
    });

    it('should give the message one id for one reset, so a repeat after a lost ledger write is the same message and not another', async () => {
      // Arrange: the ledger write of the first go-on is lost (the daemon stopped between the send and the write).
      let stale: unknown;
      const { recorded, sweep } = subject({ facts: async () => spent, readLedger: () => stale ?? recorded.ledger });
      await sweep(NOW, config(), [driven(RESET)]);
      stale = structuredClone(recorded.ledger);

      // Act
      await sweep(RESET + MINUTE, config(), [driven(RESET)]);
      await sweep(RESET + 2 * MINUTE, config(), [driven(RESET)]);

      // Assert: asked twice, under the one id of that ferret and that reset, which Mailbox answers as the one message
      should(recorded.said.map(entry => entry.sendId)).deepEqual([
        `s1:go-on:${new Date(RESET).toISOString()}`,
        `s1:go-on:${new Date(RESET).toISOString()}`,
      ]);
    });

    it('should type nothing, count the reset as used and say "Not sent" when Mailbox could only keep the message', async () => {
      // Arrange: a person has text in the box, so the message was queued and then taken back.
      const { recorded, ledger, sweep } = subject({ facts: async () => spent, sayFate: 'withdrawn' });
      await sweep(NOW, config(), [driven(RESET)]);

      // Act
      const first = await sweep(RESET + MINUTE, config(), [driven(RESET)]);
      const later = await sweep(RESET + 5 * MINUTE, config(), [driven(RESET)]);

      // Assert
      should(recorded.said).have.length(1);
      should(first.actions.map(action => [action.action, action.outcome])).deepEqual([['resume', 'held']]);
      should(first.actions[0]?.detail).match(/^Not sent: the claude-a-wrapper limit reset at /);
      should(first.actions[0]?.detail).not.match(/Went on for it/);
      should([...first.resumed, ...later.resumed]).deepEqual([]);
      should(ledger().sessions.s1?.resumed).equal(new Date(RESET).toISOString());
      should(recorded.journal).containEql('fleet.warden_go_on_not_sent');
      should(recorded.journal).not.containEql('fleet.warden_auto_resumed');
    });

    it('should say "Not sent", alert nobody and not try again when Mailbox refuses the message (text standing in the box)', async () => {
      // Arrange
      const { recorded, ledger, sweep } = subject({
        facts: async () => spent,
        sayRefused: 'the message was refused: a draft stands in the composer',
      });
      await sweep(NOW, config(), [driven(RESET)]);

      // Act
      const first = await sweep(RESET + MINUTE, config(), [driven(RESET)]);
      await sweep(RESET + 5 * MINUTE, config(), [driven(RESET)]);

      // Assert
      should(recorded.said).have.length(1);
      should(first.actions.map(action => [action.action, action.outcome])).deepEqual([['resume', 'held']]);
      should(first.actions[0]?.detail).match(
        /^Not sent: the claude-a-wrapper limit reset at .*the message was refused/,
      );
      should(first.actions[0]?.detail).not.match(/did not start/);
      // The lead is not told that a start was refused: it was no start, and the screen is the owner's.
      should(recorded.leads.filter(request => JSON.stringify(request).includes('resume_refused'))).deepEqual([]);
      should(ledger().sessions.s1?.resumed).equal(new Date(RESET).toISOString());
    });

    it('should send nothing, and count the reset as used, when the transcript shows work after the reset (Claude went on, or the owner wrote)', async () => {
      // Arrange: Claude went on and finished between two looks, or while the daemon was down over the reset: the mark still stands.
      const { recorded, ledger, sweep } = subject({ facts: async () => spent, movedSince: () => 'moved' });
      await sweep(NOW, config(), [driven(RESET)]);

      // Act
      const first = await sweep(RESET + MINUTE, config(), [driven(RESET)]);
      await sweep(RESET + 5 * MINUTE, config(), [driven(RESET)]);

      // Assert
      should(recorded.said).deepEqual([]);
      should(recorded.resumed).deepEqual([]);
      should(first.actions).deepEqual([]);
      should(ledger().sessions.s1?.resumed).equal(new Date(RESET).toISOString());
    });

    it('should type nothing, ever, for a limit whose automatic continue the person cancelled, and count the reset as used', async () => {
      // Arrange: the person pressed Esc on "Continuing automatically": the transcript's newest word is the cancel
      const { recorded, ledger, sweep } = subject({ facts: async () => spent, movedSince: () => 'cancelled' });
      await sweep(NOW, config(), [driven(RESET)]);

      // Act
      const first = await sweep(RESET + MINUTE, config(), [driven(RESET)]);
      await sweep(RESET + 5 * MINUTE, config(), [driven(RESET)]);

      // Assert
      should(recorded.said).deepEqual([]);
      should(recorded.resumed).deepEqual([]);
      should(first.actions).deepEqual([]);
      should(ledger().sessions.s1?.resumed).equal(new Date(RESET).toISOString());
    });

    describe("while Claude's own wait to go on by itself still stands (its newest word is the waiting note)", () => {
      it('should give it five minutes: nothing at one and three minutes after the reset, one message at five when no turn came', async () => {
        // Arrange
        const { recorded, sweep } = subject({
          facts: async () => spent,
          movedSince: () => 'waiting',
          launchKeyOf: () => 'launch-1',
        });
        await sweep(NOW, config(), [driven(RESET)]);

        // Act
        await sweep(RESET + MINUTE, config(), [driven(RESET)]);
        await sweep(RESET + 3 * MINUTE, config(), [driven(RESET)]);
        const before = recorded.said.length;
        await sweep(RESET + 5 * MINUTE, config(), [driven(RESET)]);

        // Assert
        should(before).equal(0);
        should(recorded.said).have.length(1);
      });

      it('should type nothing for good when a new turn comes at two minutes (Claude went on by itself)', async () => {
        // Arrange: still waiting at +1, a turn at +2
        let seen: 'waiting' | 'moved' = 'waiting';
        const { recorded, sweep } = subject({
          facts: async () => spent,
          movedSince: () => seen,
          launchKeyOf: () => 'launch-1',
        });
        await sweep(NOW, config(), [driven(RESET)]);
        await sweep(RESET + MINUTE, config(), [driven(RESET)]);

        // Act
        seen = 'moved';
        await sweep(RESET + 2 * MINUTE, config(), [driven(RESET)]);
        seen = 'waiting';
        await sweep(RESET + 6 * MINUTE, config(), [driven(RESET)]);

        // Assert
        should(recorded.said).deepEqual([]);
      });

      it('should wait for a LATER limit too, when the ferret was started again between two limits: the launch kept belongs to its own reset', async () => {
        // Arrange: limited on Monday (launch-1), started again on Tuesday, limited again on Wednesday (launch-2)
        let launch = 'launch-1';
        let seen: 'moved' | 'waiting' = 'moved';
        const { recorded, sweep } = subject({
          facts: async () => spent,
          movedSince: () => seen,
          launchKeyOf: () => launch,
        });
        const NEXT = RESET + 48 * 60 * MINUTE;
        await sweep(NOW, config(), [driven(RESET)]);
        await sweep(RESET + MINUTE, config(), [driven(RESET)]);
        launch = 'launch-2';
        seen = 'waiting';
        await sweep(NEXT - 20 * MINUTE, config(), [driven(NEXT)]);

        // Act
        await sweep(NEXT + MINUTE, config(), [driven(NEXT)]);
        const before = recorded.said.length;
        await sweep(NEXT + 5 * MINUTE, config(), [driven(NEXT)]);

        // Assert: nothing at one minute, one at five
        should(before).equal(0);
        should(recorded.said).have.length(1);
      });

      it('should not wait for a ferret that was started again while it was limited: one message a minute after the reset, as before', async () => {
        // Arrange: seen waiting on one launch, started again before the reset
        let launch = 'launch-1';
        const { recorded, sweep } = subject({
          facts: async () => spent,
          movedSince: () => 'waiting',
          launchKeyOf: () => launch,
        });
        await sweep(NOW, config(), [driven(RESET)]);
        launch = 'launch-2';

        // Act
        await sweep(RESET + MINUTE, config(), [driven(RESET)]);

        // Assert
        should(recorded.said).have.length(1);
      });

      it('should treat a launch it cannot read as the same one: Claude keeps its five minutes, then one message', async () => {
        // Arrange: Ferrets gives no launch key at all (it cannot be read), and Claude's own wait stands
        let launch: string | undefined = 'launch-1';
        const { recorded, sweep } = subject({
          facts: async () => spent,
          movedSince: () => 'waiting',
          launchKeyOf: () => launch,
        });
        await sweep(NOW, config(), [driven(RESET)]);
        launch = undefined;
        const NEXT = RESET + 48 * 60 * MINUTE;
        await sweep(NEXT - 20 * MINUTE, config(), [driven(NEXT)]);

        // Act
        await sweep(NEXT + MINUTE, config(), [driven(NEXT)]);
        const before = recorded.said.length;
        await sweep(NEXT + 5 * MINUTE, config(), [driven(NEXT)]);

        // Assert: a launch not known is taken as the same one (nothing at one minute), and the five minutes end in one message
        should(before).equal(0);
        should(recorded.said).have.length(1);
      });
    });

    it('should send nothing while the end of the transcript cannot be read, and go on at a later look when it can', async () => {
      // Arrange
      let seen: 'quiet' | 'unread' = 'unread';
      const { recorded, sweep } = subject({ facts: async () => spent, movedSince: () => seen });
      await sweep(NOW, config(), [driven(RESET)]);

      // Act
      await sweep(RESET + MINUTE, config(), [driven(RESET)]);
      const unread = recorded.said.length;
      seen = 'quiet';
      await sweep(RESET + 2 * MINUTE, config(), [driven(RESET)]);

      // Assert
      should(unread).equal(0);
      should(recorded.said).have.length(1);
    });

    it('should send nothing when the owner does not let the Warden resume alone', async () => {
      // Arrange
      const noResume: WardenConfig = {
        ...config(),
        mayActAlone: { ...DEFAULT_WARDEN_CONFIG.mayActAlone, resume: false },
      };
      const { recorded, sweep } = subject({ facts: async () => spent });

      // Act
      await sweep(NOW, noResume, [driven(RESET)]);
      await sweep(RESET + 5 * MINUTE, noResume, [driven(RESET)]);

      // Assert
      should(recorded.said).deepEqual([]);
      should(recorded.resumed).deepEqual([]);
    });

    it('should send nothing while something holds the ferret (a question, a person typing)', async () => {
      // Arrange
      const { recorded, sweep } = subject({ facts: async () => spent, hold: 'a question is open' });

      // Act
      await sweep(RESET + 5 * MINUTE, config(), [driven(RESET)]);

      // Assert
      should(recorded.said).deepEqual([]);
      should(recorded.resumed).deepEqual([]);
    });

    it('should send nothing, and start nothing, where the wiring cannot say one message', async () => {
      // Arrange
      const { recorded, sweep } = subject({ facts: async () => spent, noSay: true });

      // Act
      await sweep(RESET + 5 * MINUTE, config(), [driven(RESET)]);

      // Assert
      should(recorded.said).deepEqual([]);
      should(recorded.resumed).deepEqual([]);
    });

    it('should go on for one ferret of a login in a look, and for the next one in the next look', async () => {
      // Arrange
      const { recorded, sweep } = subject({ facts: async () => spent });
      const two = [driven(RESET, 's1'), driven(RESET, 's2')];
      recorded.agents.set('s2', 'claude-a-wrapper');

      // Act
      await sweep(RESET + MINUTE, config(), two);
      await sweep(RESET + 2 * MINUTE, config(), two);

      // Assert
      should(recorded.said.map(entry => entry.sessionId)).deepEqual(['s1', 's2']);
    });

    it('should tell the owner what it will do, not that it resumes the ferret', async () => {
      // Arrange
      const { recorded, sweep } = subject({ facts: async () => spent });

      // Act
      await sweep(NOW, config(), [driven(RESET)]);

      // Assert
      should(recorded.notices).have.length(1);
      should(recorded.notices[0]?.subject).match(
        /It stays where it is; sent one message if still stopped a minute after .*[AP]M PST\.$/,
      );
    });
  });

  it('should leave it alone when the owner does not let the Warden resume alone, and say so', async () => {
    // Arrange
    const noResume: WardenConfig = {
      ...config(),
      mayActAlone: { ...DEFAULT_WARDEN_CONFIG.mayActAlone, resume: false },
    };
    const { recorded, sweepAt } = subject({ facts: async () => spent });

    // Act
    const result = await sweepAt(RESET_PAST, NOW, noResume);

    // Assert
    should(recorded.resumed).deepEqual([]);
    should(result.actions.map(action => action.action)).deepEqual(['failover']);
    should(recorded.notices[0]?.subject).endWith('It stays where it is; resume it yourself when the limit is over.');
  });

  it('should not resume a ferret whose limit shows no reset time, and tell the owner to', async () => {
    // Arrange
    const { recorded, sweepAt } = subject({ facts: async () => spent });

    // Act
    await sweepAt(undefined);

    // Assert
    should(recorded.resumed).deepEqual([]);
    should(recorded.notices[0]?.subject).endWith('resume it yourself when the limit is over.');
  });

  it('should not resume a ferret something of the owner’s is open on', async () => {
    // Arrange
    const { recorded, sweepAt } = subject({ facts: async () => spent, hold: 'it has an input card open' });

    // Act
    const result = await sweepAt(RESET_PAST);

    // Assert
    should(recorded.resumed).deepEqual([]);
    should(result.actions.map(action => action.action)).deepEqual(['failover']);
  });

  it('should not resume a ferret that is no longer on the login whose limit it was', async () => {
    // Arrange: a person moved it while the logins were being read.
    const { recorded, sweepAt } = subject({ facts: async () => spent, agentOfMovedFrom: 2 });

    // Act: the first read (the guard) still sees claude-a; the read before the resume sees claude-c
    await sweepAt(RESET_PAST);

    // Assert
    should(recorded.resumed).deepEqual([]);
  });

  it('should record a resume Ferrets refused once as failed, and not ask again on the next sweep', async () => {
    // Arrange
    const { recorded, sweepAt } = subject({
      facts: async () => spent,
      resume: () => {
        throw new Error('it was stopped on purpose');
      },
    });

    // Act
    const first = await sweepAt(RESET_PAST);
    const second = await sweepAt(RESET_PAST, NOW + MINUTE);

    // Assert
    const failed = first.actions.find(action => action.action === 'resume');
    should(failed?.outcome).equal('failed');
    should(failed?.detail).containEql('it was stopped on purpose');
    should([...first.resumed]).deepEqual([]);
    should(recorded.resumed).deepEqual([]);
    should(second.actions).deepEqual([]);
  });

  it('should journal a ferret it could not read at the reset and carry on', async () => {
    // Arrange: the login reads fine at first (guard), and fail on the read before the resume.
    const { recorded, sweepAt } = subject({ facts: async () => spent, agentOfThrowsFrom: 2 });

    // Act
    const result = await sweepAt(RESET_PAST);

    // Assert
    should(recorded.resumed).deepEqual([]);
    should(recorded.journal).containEql('fleet.warden_auto_move_failed');
    should([...result.resumed]).deepEqual([]);
  });

  it('should resume nothing while moving is switched off', async () => {
    // Arrange
    const { recorded, sweepAt } = subject({ facts: async () => spent });

    // Act
    await sweepAt(RESET_PAST, NOW, config({ enabled: false }));

    // Assert
    should(recorded.resumed).deepEqual([]);
  });

  it('should resume a ferret whose limit has already reset, never move it and never ask about it', async () => {
    // Arrange
    const { recorded, sweepAt } = subject();

    // Act
    const result = await sweepAt(RESET_PAST);

    // Assert: a limit that has already reset is no reason to move or to ask the owner: it carries on where it is.
    should(recorded.moves).deepEqual([]);
    should(recorded.proposed).have.length(0);
    should(recorded.resumed).deepEqual(['s1']);
    should([...result.resumed]).deepEqual(['s1']);
  });
});

describe('WardenAutoMoveService on the real default triggers', () => {
  it('should journal an unreadable fleet once per outage, and again for the next outage', async () => {
    // Arrange: the default `when` has login_ended on, so every sweep opens a wave and reads the facts.
    let down = true;
    const { recorded, sweep } = subject({
      facts: async () => {
        if (down) throw new FactsUnavailableError('the logins could not be read');
        return fleetFacts;
      },
    });
    const settings = config({ when: DEFAULT_WARDEN_CONFIG.autoMove.when });

    // Act
    await sweep(NOW, settings, []);
    await sweep(NOW + MINUTE, settings, []);
    await sweep(NOW + 2 * MINUTE, settings, []);
    const during = [...recorded.journal];
    down = false;
    await sweep(NOW + 3 * MINUTE, settings, []);
    down = true;
    await sweep(NOW + 4 * MINUTE, settings, []);

    // Assert
    should(during).deepEqual(['fleet.warden_auto_move_unavailable']);
    should(recorded.journal).deepEqual(['fleet.warden_auto_move_unavailable', 'fleet.warden_auto_move_unavailable']);
  });

  it('should propose a rate-limited ferret’s move exactly once when login_ended is also a trigger', async () => {
    // Arrange
    const { recorded, sweep } = subject();

    // Act
    const result = await sweep(NOW, config({ when: DEFAULT_WARDEN_CONFIG.autoMove.when }));

    // Assert: one proposal, one journal line, no extra wave lines, no notice.
    should(result.moved.has('s1')).be.false();
    should(recorded.moves).deepEqual([]);
    should(recorded.proposed).have.length(1);
    should(recorded.journal).deepEqual(['fleet.warden_move_proposed']);
    should(recorded.notices).deepEqual([]);
  });
});

describe('WardenAutoMoveService.run between logins the owner allowed', () => {
  /** The three logins of `fleetFacts`, each marked or not. */
  const marks = (...marked: readonly string[]) =>
    facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
      credentials: ['claude-a-login', 'claude-b-login', 'claude-c-login'].map(id =>
        credential(id, {
          ...(marked.includes(id) ? { allowAutoMove: true } : {}),
          // Targets read now (as in fleetFacts): a move by itself needs a fresh reading on the login it goes to.
          ...(id === 'claude-a-login' ? {} : { usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
        }),
      ),
      tools: [tool('claude', true)],
    });

  it('should MOVE the ferret by itself, with no proposal, when both logins are allowed, and say so in Recent actions', async () => {
    // Arrange
    const { recorded, ledger, sweep } = subject({
      facts: async () => marks('claude-a-login', 'claude-b-login'),
    });

    // Act
    const result = await sweep();

    // Assert
    should(recorded.proposed).deepEqual([]);
    should(recorded.moves).deepEqual([
      {
        sessionId: 's1',
        agent: 'claude-b-wrapper',
        note: "Ferretry's Warden moved you from claude-a-wrapper to claude-b-wrapper because claude-a-wrapper hit its usage limit.",
      },
    ]);
    should(result.actions).deepEqual([
      {
        at: '2026-11-01T12:00:00.000Z',
        sessionId: 's1',
        action: 'failover',
        outcome: 'done',
        by: 'warden',
        actor: 'auto',
        agent: 'claude-b-wrapper',
        fromAgent: 'claude-a-wrapper',
        detail:
          'Moved it from claude-a-wrapper to claude-b-wrapper because claude-a-wrapper hit its usage limit. Logins claude-a-login and claude-b-login are both allowed for automatic moves.',
      },
    ]);
    should(ledger().sessions.s1?.moves).deepEqual(['2026-11-01T12:00:00.000Z']);
    should(recorded.events).deepEqual([
      {
        sessionId: 's1',
        type: 'warden.auto_moved',
        data: {
          from: 'claude-a-wrapper',
          to: 'claude-b-wrapper',
          trigger: 'rate_limited',
          fromLogin: 'claude-a-login',
          toLogin: 'claude-b-login',
          bothAllowed: true,
        },
      },
    ]);
    should(recorded.journal).deepEqual(['fleet.warden_auto_moved']);
  });

  for (const [what, marked] of [
    ['the ferret’s own login is allowed and the target is not', ['claude-a-login']],
    ['the target is allowed and the ferret’s own login is not', ['claude-b-login']],
    ['neither login is allowed', []],
    ['only a third login is allowed', ['claude-c-login']],
  ] as const) {
    it(`should PROPOSE the move, as before, when ${what}`, async () => {
      // Arrange
      const { recorded, sweep } = subject({ facts: async () => marks(...marked) });

      // Act
      const result = await sweep();

      // Assert
      should(recorded.moves).deepEqual([]);
      should(recorded.proposed.map(proposal => [proposal.from, proposal.to])).deepEqual([
        ['claude-a-wrapper', 'claude-b-wrapper'],
      ]);
      should(result.actions[0]?.detail).startWith('Proposed moving it from claude-a-wrapper to claude-b-wrapper');
      should(recorded.journal).deepEqual(['fleet.warden_move_proposed']);
    });
  }

  it('should propose when the ferret’s own runtime is not one the facts list: a login that cannot be told is no mark', async () => {
    // Arrange: both logins the facts name are allowed, but the ferret's wrapper is not a runtime there.
    const { recorded, sweep } = subject({
      facts: async () => marks('claude-a-login', 'claude-b-login'),
    });

    // Act
    await sweep(NOW, config(), [limited('s1', 'rate_limited', 'claude-z-wrapper')]);

    // Assert
    should(recorded.moves).deepEqual([]);
  });

  it('should NOT move it, and not propose it either, while something of the owner’s is open on it', async () => {
    // Arrange
    const { recorded, sweep } = subject({
      facts: async () => marks('claude-a-login', 'claude-b-login'),
      hold: 'it has an input card open',
    });

    // Act
    const result = await sweep();

    // Assert
    should(recorded.moves).deepEqual([]);
    should(recorded.proposed).deepEqual([]);
    should(result.actions[0]?.outcome).equal('held');
    should(result.actions[0]?.detail).containEql('it has an input card open');
  });

  it('should say the move did not take, once, and not propose it, when the move is refused', async () => {
    // Arrange
    const { recorded, sweep } = subject({
      facts: async () => marks('claude-a-login', 'claude-b-login'),
      move: () => {
        throw new Error('the pane is not at a prompt');
      },
    });

    // Act
    const result = await sweep();
    const again = await sweep(NOW + MINUTE);

    // Assert
    should(recorded.proposed).deepEqual([]);
    should(result.actions.map(action => action.outcome)).deepEqual(['failed']);
    should(result.actions[0]?.detail).containEql('the move did not take: the pane is not at a prompt');
    should(again.actions).deepEqual([]);
  });

  it('should PROPOSE instead of moving when the owner takes a mark away while the ferret’s jobs are being stopped', async () => {
    // Arrange: both logins are marked when the sweep reads the facts, and one of them is not by the time it would move.
    let reads = 0;
    const { recorded, sweep } = subject({
      facts: async () => marks('claude-a-login', ...(++reads === 1 ? ['claude-b-login'] : [])),
    });

    // Act
    const result = await sweep();

    // Assert
    // The sweep, the move, and the one read the card is drawn from.
    should(reads).equal(3);
    should(recorded.moves).deepEqual([]);
    should(recorded.proposed.map(proposal => [proposal.from, proposal.to])).deepEqual([
      ['claude-a-wrapper', 'claude-b-wrapper'],
    ]);
    should(result.actions[0]?.detail).startWith('Proposed moving it from claude-a-wrapper to claude-b-wrapper');
  });

  it('should keep PROPOSING, and never move it, once the owner was asked, even when both logins are marked later', async () => {
    // Arrange: first asked while the logins are unmarked, then both are marked.
    let allowed = false;
    const { recorded, sweep } = subject({
      facts: async () => (allowed ? marks('claude-a-login', 'claude-b-login') : marks()),
    });
    await sweep();
    allowed = true;

    // Act: the approval is open or was rejected (the same hold): the sweeps after it change nothing.
    const again = await sweep(NOW + MINUTE);
    const third = await sweep(NOW + 2 * MINUTE);

    // Assert
    should(recorded.moves).deepEqual([]);
    should(recorded.proposed).have.length(1);
    should(again.actions[0]?.detail).match(/^Automatic moves off/);
    should(third.actions).deepEqual([]);
  });

  it('should leave the ferret where it is, and propose nothing, when the hourly cap is reached', async () => {
    // Arrange
    const { recorded, sweep } = subject({
      facts: async () => marks('claude-a-login', 'claude-b-login'),
    });
    const capped = config({ maxMovesPerHour: 1 });
    await sweep(NOW, capped);
    recorded.agents.set('s1', 'claude-a-wrapper');

    // Act
    const result = await sweep(NOW + MINUTE, capped);

    // Assert
    should(recorded.moves).have.length(1);
    should(recorded.proposed).deepEqual([]);
    should(result.actions[0]?.detail).containEql('already moved once in the last hour');
  });

  it('should only PROPOSE, never move it by itself, when the allowed target has no fresh reading', async () => {
    // Arrange: both logins are marked, but every target's usage was last read 5 minutes ago.
    const staleMarked = (id: string) =>
      credential(id, {
        allowAutoMove: true,
        usage: { at: new Date(NOW - 5 * MINUTE).toISOString(), fiveHour: { usedPercent: 10 }, weekly: {} },
      });
    const { recorded, sweep } = subject({
      facts: async () =>
        facts({
          runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
          credentials: [
            credential('claude-a-login', { allowAutoMove: true }),
            staleMarked('claude-b-login'),
            staleMarked('claude-c-login'),
          ],
          tools: [tool('claude', true)],
          now: new Date(NOW).toISOString(),
        }),
    });

    // Act
    await sweep();

    // Assert
    should(recorded.moves).deepEqual([]);
    should(recorded.proposed).have.length(1);
    should(recorded.proposed[0]?.reading).match(/no fresh reading/);
  });
});

describe('WardenAutoMoveService: respect the No — an owner who was asked is never moved around', () => {
  /** The three logins of `fleetFacts`, each marked or not. */
  const marks = (...marked: readonly string[]) =>
    facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
      credentials: ['claude-a-login', 'claude-b-login', 'claude-c-login'].map(id =>
        credential(id, {
          ...(marked.includes(id) ? { allowAutoMove: true } : {}),
          // Targets read now (as in fleetFacts): a move by itself needs a fresh reading on the login it goes to.
          ...(id === 'claude-a-login' ? {} : { usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
        }),
      ),
      tools: [tool('claude', true)],
    });
  const both = ['claude-a-login', 'claude-b-login'] as const;
  const alone = facts({
    runtimes: [runtime('claude-a')],
    credentials: [credential('claude-a-login')],
    tools: [tool('claude', true)],
  });

  /** The world the next read sees: what is marked, what is down, who has a hold. */
  interface World {
    marked: readonly string[];
    mode: 'normal' | 'down' | 'alone';
    hold?: string;
  }
  function asked(options: Parameters<typeof subject>[0] = {}) {
    const world: World = { marked: [], mode: 'normal' };
    const built = subject({
      ...options,
      holdNow: () => world.hold,
      facts: async () => {
        if (world.mode === 'down') throw new FactsUnavailableError('the logins could not be read');
        return world.mode === 'alone' ? alone : marks(...world.marked);
      },
    });
    return { ...built, world };
  }
  const proposedOf = (ledger: AutoMoveMemory) => ledger.sessions.s1?.proposed;

  it('should record the proposal in its own field, naming the login it was asked about', async () => {
    // Arrange
    const { sweep, ledger } = asked();

    // Act
    await sweep();

    // Assert
    should(proposedOf(ledger())).deepEqual({
      askId: 'A1',
      at: new Date(NOW).toISOString(),
      trigger: 'rate_limited',
      from: 'claude-a-wrapper',
      atLimit: true,
    });
  });

  const hold: readonly [string, (it: ReturnType<typeof asked>) => unknown, WardenConfig][] = [
    ['no login could take it', it => Object.assign(it.world, { mode: 'alone' }), config()],
    ['the logins could not be read (a provider outage)', it => Object.assign(it.world, { mode: 'down' }), config()],
    ['the owner holds the ferret', it => Object.assign(it.world, { hold: 'the owner is typing' }), config()],
    ['the hourly cap is reached', () => undefined, config({ maxMovesPerHour: 0 })],
  ];
  for (const [name, interfere, settings] of hold) {
    it(`should never move it by itself after the owner was asked, once ${name} and both logins are marked later`, async () => {
      // Arrange: asked while nothing was marked; then a sweep that holds it for another reason overwrites its hold.
      const it_ = asked();
      await it_.sweep();
      interfere(it_);
      await it_.sweep(NOW + MINUTE, settings);
      it_.world.mode = 'normal';
      delete it_.world.hold;
      it_.world.marked = [...both];

      // Act
      const later = await it_.sweep(NOW + 2 * MINUTE);

      // Assert: still a proposal — one approval, nothing moved.
      should(it_.recorded.moves).deepEqual([]);
      should(it_.recorded.proposed).have.length(1);
      should(later.actions).deepEqual([]);
      should(proposedOf(it_.ledger())?.from).equal('claude-a-wrapper');
    });
  }

  it('should never move it by itself after a refused approval left it held for its background jobs', async () => {
    // Arrange: asked; the owner says yes but a job is running, so the approval is refused and the hold becomes jobs.
    const it_ = asked({ jobs: () => [job] });
    await it_.sweep();
    const refused = await it_.approve();
    it_.world.marked = [...both];

    // Act
    await it_.sweep(NOW + 2 * MINUTE);

    // Assert
    should((refused as { refused: string }).refused).match(/background jobs are still running/);
    should(it_.ledger().sessions.s1?.held).equal('rate_limited|claude-a-wrapper|jobs');
    should(it_.recorded.moves).deepEqual([]);
    should(it_.recorded.proposed).have.length(1);
  });

  it('should never move it by itself when the trigger changed from a budget stop to a usage limit', async () => {
    // Arrange: asked because of the budget; the same ferret is then found on a usage limit, with both logins marked.
    const it_ = asked();
    await it_.service.relocate(overBudget, config(), NOW);
    it_.world.marked = [...both];

    // Act
    const later = await it_.sweep(NOW + MINUTE);

    // Assert
    should(it_.recorded.moves).deepEqual([]);
    should(it_.recorded.proposed).have.length(1);
    should(later.actions[0]?.detail).match(/Automatic moves off/);
    should(proposedOf(it_.ledger())?.trigger).equal('budget_exceeded');
  });

  it('should still ask about a DIFFERENT login pair: the No is for the login it was said about', async () => {
    // Arrange: asked about claude-a; the ferret is then found on claude-c (a person moved it), all three marked.
    const it_ = asked();
    await it_.sweep();
    it_.recorded.agents.set('s1', 'claude-c-wrapper');
    it_.world.marked = ['claude-a-login', 'claude-b-login', 'claude-c-login'];

    // Act
    await it_.sweep(NOW + MINUTE, config(), [limited('s1', 'rate_limited', 'claude-c-wrapper')]);

    // Assert: the old No is gone with the old login; the allowed pair moves it by itself.
    should(proposedOf(it_.ledger())).be.undefined();
    should(it_.recorded.moves).have.length(1);
  });

  it('should clear the No once the owner approves and the ferret is moved', async () => {
    // Arrange
    const it_ = asked();
    await it_.sweep();

    // Act
    const outcome = await it_.approve();

    // Assert
    should(outcome).equal('moved');
    should(proposedOf(it_.ledger())).be.undefined();
  });

  it('should retain a No when a limit ends while the ferret remains on that login', async () => {
    // Arrange: asked; the limit resets (no longer a candidate); both logins get marked; a new limit comes.
    const it_ = asked();
    await it_.sweep();
    await it_.sweep(NOW + 5 * MINUTE, config(), [limited('s1', 'running')]);
    it_.world.marked = [...both];

    // Act
    const ended = proposedOf(it_.ledger());
    await it_.sweep(NOW + 30 * MINUTE);

    // Assert
    should(ended?.from).equal('claude-a-wrapper');
    should(it_.recorded.moves).deepEqual([]);
  });

  describe('an investigation’s verdict', () => {
    const verdict = (it_: ReturnType<typeof asked>) =>
      it_.service.failover(
        {
          sessionId: 's1',
          source: { agent: 'claude-a-wrapper', harness: 'claude' },
          named: 'claude-b-wrapper',
        },
        config(),
        NOW,
      );
    const running = (agent: string): WardenSessionView => limited('s1', 'running', agent);

    it('should not move the ferret by itself on a later limit while the approval is open or was turned down', async () => {
      // Arrange: the owner was asked about a verdict; both logins are marked afterwards; the ferret hits its limit.
      const it_ = asked();
      await verdict(it_);
      it_.world.marked = [...both];

      // Act: the same sweeps run whether the approval is still open or the owner said No (nothing else records it).
      const first = await it_.sweep(NOW + MINUTE);
      const second = await it_.sweep(NOW + 2 * MINUTE);

      // Assert: a proposal, never a move, and no second approval.
      should(it_.recorded.moves).deepEqual([]);
      should(it_.recorded.proposed).have.length(1);
      should(first.actions[0]?.detail).match(/Automatic moves off/);
      should(second.actions).deepEqual([]);
    });

    it('should keep the No while the ferret sits on that login without a limit, and drop it once it is on another', async () => {
      // Arrange
      const it_ = asked();
      await verdict(it_);

      // Act
      await it_.sweep(NOW + MINUTE, config(), [running('claude-a-wrapper')]);
      const kept = it_.ledger().sessions.s1?.proposed?.trigger;
      it_.recorded.agents.set('s1', 'claude-c-wrapper');
      await it_.sweep(NOW + 2 * MINUTE, config(), [running('claude-c-wrapper')]);

      // Assert
      should(kept).equal('verdict');
      should(it_.ledger().sessions.s1?.proposed).be.undefined();
    });

    const DAY = 24 * HOUR;

    it('should keep a verdict’s No for a day: a limit 23 hours later is still only proposed, never moved by itself', async () => {
      // Arrange
      const it_ = asked();
      await verdict(it_);
      it_.world.marked = [...both];

      // Act
      const later = await it_.sweep(NOW + 23 * HOUR);

      // Assert
      should(it_.recorded.moves).deepEqual([]);
      should(it_.recorded.proposed).have.length(1);
      should(later.actions[0]?.detail).match(/Automatic moves off/);
      should(proposedOf(it_.ledger())?.trigger).equal('verdict');
    });

    it('should keep an unanswered verdict forever, including budget stops and new verdicts', async () => {
      const it_ = asked();
      await verdict(it_);
      it_.world.marked = [...both];
      await it_.sweep(NOW + 30 * DAY);
      const budget = await it_.service.relocate(overBudget, config(), NOW + 31 * DAY);
      const failure = await verdict(it_).catch((error: Error) => error);
      should(it_.recorded.moves).deepEqual([]);
      should(it_.recorded.proposed).have.length(1);
      should(budget.away).be.false();
      should((failure as Error).message).match(/already asked/);
      should(proposedOf(it_.ledger())?.at).equal(new Date(NOW).toISOString());
    });

    for (const rejected of [false, true])
      it(
        'should recover the exact durable approval before an automatic move or new proposal, rejected=' + rejected,
        async () => {
          const original = new Date(NOW - 3 * DAY).toISOString();
          const it_ = asked({
            approvals: () => ({
              open: rejected ? 0 : 1,
              rejected,
              approval: {
                askId: 'A17',
                at: original,
                from: 'claude-a-wrapper',
                trigger: 'verdict',
                ...(rejected ? { rejected: true as const } : {}),
              },
            }),
          });
          it_.world.marked = [...both];
          const first = await it_.sweep();
          await it_.sweep(NOW + DAY);
          const budget = await it_.service.relocate(overBudget, config(), NOW + DAY);
          const failure = await verdict(it_).catch((error: Error) => error);
          should(it_.recorded.moves).deepEqual([]);
          should(it_.recorded.proposed).deepEqual([]);
          should(budget.away).be.false();
          should((failure as Error).message).match(/already asked/);
          should(proposedOf(it_.ledger())?.askId).equal('A17');
          should(proposedOf(it_.ledger())?.at).equal(original);
          if (rejected) should(first.actions[0]?.detail).match(/automatic moves.*off.*No/i);
        },
      );

    it('should hold both marked automatic moves and new verdicts when Asks is unreadable', async () => {
      const it_ = asked({
        approvals: () => {
          throw new Error('Asks unavailable');
        },
      });
      it_.world.marked = [...both];
      await it_.sweep();
      const budget = await it_.service.relocate(overBudget, config(), NOW + DAY);
      const failure = await verdict(it_).catch((error: Error) => error);
      should(it_.recorded.moves).deepEqual([]);
      should(it_.recorded.proposed).deepEqual([]);
      should(budget.away).be.false();
      should((failure as Error).message).match(/could not be checked/);
    });

    it('should hold an approval count that cannot be resolved to an exact identity', async () => {
      const it_ = asked({ approvals: () => ({ open: 1, rejected: false }) });
      it_.world.marked = [...both];
      const held = await it_.sweep();
      should(held.actions[0]?.detail).match(/could not be checked/);
      should(it_.recorded.moves).deepEqual([]);
      should(it_.recorded.proposed).deepEqual([]);
    });

    it('should hold when a replayed raise leaves an open approval whose identity still cannot be read', async () => {
      // Arrange: a pending raise (key, no ask id) that Asks shows nothing for until the replay raises it.
      const raiseKey = proposalKey({
        sessionId: 's1',
        from: 'claude-a-wrapper',
        to: 'claude-b-wrapper',
        trigger: 'rate_limited',
        episode: EPISODE,
      });
      const pending = {
        at: new Date(NOW - MINUTE).toISOString(),
        from: 'claude-a-wrapper',
        trigger: 'rate_limited' as const,
        ...(raiseKey === undefined ? {} : { raiseKey }),
      };
      const latest: { it?: ReturnType<typeof asked> } = {};
      const it_ = asked({
        ledger: { sessions: { s1: { moves: [], proposed: pending } } },
        approvals: () => ({ open: (latest.it?.recorded.proposed.length ?? 0) > 0 ? 1 : 0, rejected: false }),
      });
      latest.it = it_;
      it_.world.marked = [...both];

      // Act
      const held = await it_.sweep();

      // Assert: the same raise was replayed, then the unreadable identity held the move.
      should(raiseKey).be.a.String();
      should(proposedOf(it_.ledger())?.raiseKey).equal(raiseKey);
      should(it_.recorded.proposed).have.length(1);
      should(held.actions[0]?.detail).match(/could not be checked/);
      should(it_.recorded.moves).deepEqual([]);
      should(it_.recorded.journal).containEql('fleet.warden_move_approvals_unread');
    });

    it('should record a durable owner No once per reset, across flaps and restarts', async () => {
      const old = {
        askId: 'A17',
        at: new Date(NOW - DAY).toISOString(),
        rejectedAt: new Date(NOW - DAY).toISOString(),
        from: 'claude-a-wrapper',
        trigger: 'verdict' as const,
        rejected: true as const,
      };
      const approvals = () => ({ open: 0, rejected: true, approval: old });
      const it_ = asked({ approvals, ledger: { sessions: { s1: { moves: [], proposed: old } } } });
      it_.world.marked = [...both];
      const first = await it_.sweepAt(NOW + HOUR);
      const again = await it_.sweepAt(NOW + HOUR, NOW + MINUTE);
      await it_.sweep(NOW + 2 * MINUTE, config(), [running('claude-a-wrapper')]);
      const flap = await it_.sweepAt(NOW + HOUR, NOW + 3 * MINUTE);
      const reset = await it_.sweepAt(NOW + 2 * HOUR, NOW + 4 * MINUTE);
      should(first.actions).have.length(1);
      should(first.actions[0]?.detail).match(/automatic moves.*off.*No/i);
      should(again.actions).deepEqual([]);
      should(flap.actions).deepEqual([]);
      should(reset.actions).have.length(1);
      should(it_.recorded.notices).deepEqual([]);
      const restarted = asked({ ledger: it_.ledger(), approvals });
      should((await restarted.sweepAt(NOW + 2 * HOUR, NOW + 5 * MINUTE)).actions).deepEqual([]);
    });

    it('should preserve a verdict approval across an observed away-and-back stay', async () => {
      const it_ = asked();
      await verdict(it_);
      it_.recorded.agents.set('s1', 'claude-c-wrapper');
      await it_.sweep(NOW + MINUTE, config(), [running('claude-c-wrapper')]);
      it_.recorded.agents.set('s1', 'claude-a-wrapper');
      it_.world.marked = [...both];
      const later = await it_.sweep(NOW + 2 * MINUTE);
      should(it_.recorded.moves).deepEqual([]);
      should(it_.recorded.proposed).have.length(1);
      should(later.actions[0]?.detail).match(/unanswered/);
    });

    it('should not carry the verdict’s No over a move the Warden made itself, once the ferret is back on that login', async () => {
      // Arrange: asked about a; the owner approves moving to b; a person then moves it back to a.
      const it_ = asked();
      await verdict(it_);
      await it_.approve();
      it_.recorded.agents.set('s1', 'claude-a-wrapper');
      it_.world.marked = [...both];

      // Act: a limit on a, past the hourly cap of the approved move.
      const later = await it_.sweep(NOW + 2 * HOUR);

      // Assert
      should(it_.recorded.moves).have.length(2);
      should(later.actions[0]?.detail).match(/^Moved it from claude-a-wrapper to claude-b-wrapper/);
    });

    it('should move it once the owner says Yes, and forget the No', async () => {
      // Arrange
      const it_ = asked();
      await verdict(it_);

      // Act
      const outcome = await it_.approve();

      // Assert
      should(outcome).equal('moved');
      should(it_.recorded.moves).have.length(1);
      should(it_.ledger().sessions.s1?.proposed).be.undefined();
    });
  });

  it('should forget a No that has nothing else left in the ledger once the ferret is gone', async () => {
    // Arrange
    const it_ = asked();
    await it_.sweep();

    // Act: the ferret is no longer live at all.
    await it_.sweep(NOW + 5 * MINUTE, config(), []);

    // Assert
    should(it_.ledger().sessions.s1).be.undefined();
  });
});

describe('keeping the exact model when moving logins', () => {
  const only = (id: string) => ({ modelSet: { source: 'model-set', models: [{ id, available: true }] } }) as const;
  const modelFacts = (bModels = 'exact-model', cModels = 'exact-model', allow = true) =>
    facts({
      ...fleetFacts,
      runtimes: [runtime('claude-a'), runtime('claude-b', only(bModels)), runtime('claude-c', only(cModels))],
      credentials: fleetFacts.credentials.map(row => ({ ...row, ...(allow ? { allowAutoMove: true as const } : {}) })),
    });
  const modeled = () => limited();
  const run = (it_: ReturnType<typeof subject>) =>
    it_.service.run({ fleet: [modeled()], config: config(), nowMs: NOW });

  it('should offer and move only to logins that list the recorded model', async () => {
    const it_ = subject({ facts: async () => modelFacts('other-model') });
    const candidates = await it_.service.moveCandidates([modeled()], config());
    should(candidates[0]?.candidates).deepEqual(['claude-c-wrapper']);
    const result = await run(it_);
    should(it_.recorded.moves[0]?.agent).equal('claude-c-wrapper');
    should(it_.recorded.keeps).deepEqual([{ model: 'exact-model' }]);
    should([...result.moved]).deepEqual(['s1']);
  });

  describe('a ferret the owner drives, on a limit whose automatic continue the person cancelled', () => {
    const driven = (): WardenSessionView => {
      const view = limited('s1', 'rate_limited', 'claude-a-wrapper', NOW + 60 * 60_000);
      return { ...view, config: { ...view.config, mode: 'interactive' } } as WardenSessionView;
    };
    const runDriven = (it_: ReturnType<typeof subject>) =>
      it_.service.run({ fleet: [driven()], config: config(), nowMs: NOW });

    it('should not be moved by the Warden, and nothing is typed, once a login has room', async () => {
      // Arrange
      const it_ = subject({
        facts: async () => modelFacts('exact-model', 'exact-model'),
        movedSince: () => 'cancelled',
      });

      // Act
      const result = await runDriven(it_);

      // Assert
      should(it_.recorded.moves).be.empty();
      should(it_.recorded.proposed).be.empty();
      should(it_.recorded.said).be.empty();
      should([...result.moved]).deepEqual([]);
    });

    it('should be moved as today when it was not cancelled', async () => {
      // Arrange
      const it_ = subject({ facts: async () => modelFacts('exact-model', 'exact-model'), movedSince: () => 'waiting' });

      // Act
      const result = await runDriven(it_);

      // Assert
      should(it_.recorded.moves).have.length(1);
      should([...result.moved]).deepEqual(['s1']);
    });

    it('should be moved as today when the end of the transcript cannot be read (unreadable is not a cancel)', async () => {
      // Arrange
      const it_ = subject({ facts: async () => modelFacts('exact-model', 'exact-model'), movedSince: () => 'unread' });

      // Act
      await runDriven(it_);

      // Assert
      should(it_.recorded.moves).have.length(1);
    });
  });

  it('should hand Ferrets the live model and effort to keep, selector included', async () => {
    const it_ = subject({
      facts: async () => modelFacts('opus[1m]', 'opus[1m]'),
      launchOf: async () => ({ model: 'opus[1m]', effort: 'high' }),
    });
    const view = limited();
    await it_.service.run({
      fleet: [{ ...view, config: { ...view.config, model: 'opus[1m]' } }],
      config: config(),
      nowMs: NOW,
    });
    should(it_.recorded.keeps).deepEqual([{ model: 'opus[1m]', effort: 'high' }]);
  });

  it('should keep the model for dead-login spreading and budget moves', async () => {
    const known = modelFacts('other-model');
    const ended = subject({
      facts: async () => ({
        ...known,
        credentials: known.credentials.map(row =>
          row.id === 'claude-a-login'
            ? { ...row, ended: { signIn: 1, reason: 'rejected', since: new Date(NOW).toISOString() } }
            : row,
        ),
      }),
    });
    await ended.service.run({ fleet: [modeled()], config: config({ when: ['login_ended'] }), nowMs: NOW });
    should(ended.recorded.moves[0]?.agent).equal('claude-c-wrapper');
    const budget = subject({ facts: async () => known });
    await budget.service.relocate(overBudget, config(), NOW);
    should(budget.recorded.moves[0]?.agent).equal('claude-c-wrapper');
  });

  it('should move nothing and propose nothing when no other login lists the model', async () => {
    const it_ = subject({ facts: async () => modelFacts('other-model', 'other-model') });
    const result = await run(it_);
    should(it_.recorded.moves).be.empty();
    should(it_.recorded.proposed).be.empty();
    should([...result.moved]).deepEqual([]);
  });

  it('should refuse the move at the final gate when the live model is no longer the one it was weighed for', async () => {
    let reads = 0;
    const it_ = subject({
      facts: async () => modelFacts(),
      launchOf: async () => ({ model: ++reads === 1 ? 'exact-model' : 'changed-model' }),
    });
    await run(it_);
    should(it_.recorded.moves).be.empty();
    should(it_.recorded.proposed).be.empty();
  });

  it('should move nothing when the live model cannot be established, or its read fails', async () => {
    for (const launchOf of [
      async () => undefined,
      async () => {
        throw new Error('ferret unreadable');
      },
    ]) {
      const it_ = subject({ facts: async () => modelFacts(), launchOf });
      await run(it_);
      should(it_.recorded.moves).be.empty();
      should((await it_.service.moveCandidates([modeled()], config()))[0]?.candidates).be.empty();
    }
  });

  it('should hold a model that becomes unreadable at the final gate and retry the same episode after recovery', async () => {
    let reads = 0;
    const it_ = subject({
      facts: async () => modelFacts(),
      launchOf: async () => (++reads === 2 ? undefined : { model: 'exact-model' }),
    });

    const held = await run(it_);
    should(it_.recorded.moves).be.empty();
    should(it_.recorded.proposed).be.empty();
    should(
      held.actions.some(action => action.outcome === 'held' && action.detail.includes('could not be established')),
    ).equal(true);

    const recovered = await run(it_);
    should([...recovered.moved]).deepEqual(['s1']);
    should(it_.recorded.keeps).deepEqual([{ model: 'exact-model' }]);
  });

  it('should refuse an approval whose live model is unknown, changed or unreadable, and move on the live one', async () => {
    type Launch = { readonly model: string; readonly effort?: string } | undefined;
    for (const later of [
      async (): Promise<Launch> => undefined,
      async (): Promise<Launch> => ({ model: 'changed-model' }),
      async (): Promise<Launch> => {
        throw new Error('model unavailable');
      },
    ]) {
      let live: () => Promise<Launch> = async () => ({ model: 'exact-model' });
      const it_ = subject({
        facts: async () => modelFacts('exact-model', 'exact-model', false),
        launchOf: async () => await live(),
      });
      await it_.sweep();
      should(it_.recorded.proposed).have.length(1);
      live = later;
      should(await it_.approve()).have.property('refused');
      should(it_.recorded.moves).be.empty();
    }
    const ok = subject({
      facts: async () => modelFacts('exact-model', 'exact-model', false),
      launchOf: async () => ({ model: 'exact-model', effort: 'low' }),
    });
    await ok.sweep();
    should(await ok.approve()).equal('moved');
    should(ok.recorded.keeps).deepEqual([{ model: 'exact-model', effort: 'low' }]);
  });

  it('should check the live model before proposing an investigation move', async () => {
    const it_ = subject({ facts: async () => modelFacts('other-model') });
    await it_.service.failover(
      {
        sessionId: 's1',
        source: { agent: 'claude-a-wrapper', harness: 'claude' },
        named: 'claude-b',
      },
      config(),
      NOW,
    );
    should(it_.recorded.proposed[0]?.to).equal('claude-c-wrapper');
    should(it_.recorded.moves).be.empty();
    const unknown = subject({ facts: async () => modelFacts(), launchOf: async () => undefined });
    await unknown.service
      .failover(
        {
          sessionId: 's1',
          source: { agent: 'claude-a-wrapper', harness: 'claude' },
          named: 'claude-b',
        },
        config(),
        NOW,
      )
      .catch(() => undefined);
    should(unknown.recorded.proposed).be.empty();
  });
});

describe('effort eligibility and recoverable move refusals', () => {
  const catalog = (efforts: readonly string[]) => ({
    catalogId: 'anthropic',
    choices: [{ id: 'exact-model', label: 'Exact', efforts, available: true }],
  });
  const eligible = (allow = true, bEfforts: readonly string[] = ['low']) =>
    facts({
      ...fleetFacts,
      runtimes: [runtime('claude-a'), runtime('claude-b', catalog(bEfforts)), runtime('claude-c', catalog(['high']))],
      credentials: fleetFacts.credentials.map(row => ({ ...row, ...(allow ? { allowAutoMove: true as const } : {}) })),
    });

  it('chooses the second exact-model login when the first plan drops high, including notice candidates and verdicts', async () => {
    const it_ = subject({
      facts: async () => eligible(),
      launchOf: async () => ({ model: 'exact-model', effort: 'high' }),
    });
    should((await it_.service.moveCandidates([limited()], config()))[0]?.candidates).deepEqual(['claude-c-wrapper']);
    await it_.sweep();
    should(it_.recorded.moves[0]?.agent).equal('claude-c-wrapper');
    should(it_.recorded.keeps).deepEqual([{ model: 'exact-model', effort: 'high' }]);
    const verdict = subject({
      facts: async () => eligible(false),
      launchOf: async () => ({ model: 'exact-model', effort: 'high' }),
    });
    await verdict.service.failover(
      { sessionId: 's1', source: { agent: 'claude-a-wrapper', harness: 'claude' }, named: 'claude-b' },
      config(),
      NOW,
    );
    should(verdict.recorded.proposed[0]?.to).equal('claude-c-wrapper');
  });

  it('does not compare effort when none was reported', async () => {
    const it_ = subject({ facts: async () => eligible(), launchOf: async () => ({ model: 'exact-model' }) });
    await it_.sweep();
    should(it_.recorded.moves[0]?.agent).equal('claude-b-wrapper');
  });

  it('drops a caller’s stale effort when the same live launch read reports none', async () => {
    const it_ = subject({ facts: async () => eligible(), launchOf: async () => ({ model: 'exact-model' }) });
    await it_.service.relocate({ ...overBudget, effort: 'high' }, config(), NOW);
    should(it_.recorded.moves[0]?.agent).equal('claude-b-wrapper');
  });

  it('rechecks effort on an old approval and permits the same approval when the plan can keep it again', async () => {
    let effort = 'low';
    const it_ = subject({
      facts: async () => eligible(false),
      launchOf: async () => ({ model: 'exact-model', effort }),
    });
    await it_.sweep();
    should(it_.recorded.proposed[0]?.to).equal('claude-b-wrapper');
    effort = 'high';
    should(await it_.approve()).have.property('refused');
    should(it_.recorded.moves).be.empty();
    effort = 'low';
    should(await it_.approve()).equal('moved');
  });

  it('holds an effort changed at the final gate, then ranks the next look using the new effort', async () => {
    let reads = 0;
    const it_ = subject({
      facts: async () => eligible(),
      launchOf: async () => ({ model: 'exact-model', effort: ++reads === 1 ? 'low' : 'high' }),
    });
    await it_.sweep();
    should(it_.recorded.moves).be.empty();
    await it_.sweep(NOW + 10 * MINUTE);
    should(it_.recorded.moves[0]?.agent).equal('claude-c-wrapper');
  });

  for (const code of ['keep_changed', 'unusable', 'refused']) {
    it('retries typed ' + code + ' after the normal pause and survives a ledger reload', async () => {
      let attempts = 0;
      const it_ = subject({
        facts: async () => eligible(),
        move: () => {
          if (++attempts === 1) throw new MovePreflightRefusal({ code, reason: 'temporarily unreadable or changed' });
        },
      });
      await it_.sweep();
      await it_.sweep(NOW + 1);
      should(attempts).equal(1);
      const restarted = subject({ facts: async () => eligible(), ledger: it_.ledger() });
      await restarted.sweep(NOW + 1);
      should(restarted.recorded.moves).be.empty();
      await restarted.sweep(NOW + 10 * MINUTE);
      should(restarted.recorded.moves).have.length(1);
    });
  }

  it('pauses an approved retry before touching jobs, then retries that same approval', async () => {
    let attempts = 0;
    let read = 0;
    const settings = config({ forceStopBackground: true });
    const it_ = subject({
      facts: async () => eligible(false),
      jobs: () => {
        read += 1;
        return [];
      },
      move: () => {
        if (++attempts === 1)
          throw new MovePreflightRefusal({ code: 'keep_changed', reason: 'pane changed after the gate' });
      },
    });
    await it_.sweep(NOW, settings);
    should(await it_.approve(settings, NOW)).have.property('refused');
    const before = read;
    should(await it_.approve(settings, NOW + 1)).have.property('refused');
    should(attempts).equal(1);
    should(read).equal(before);
    should(await it_.approve(settings, NOW + 10 * MINUTE)).equal('moved');
    should(attempts).equal(2);
  });

  it('keeps the pause of an approved retry over a sweep that finds nothing to move', async () => {
    let attempts = 0;
    const settings = config({ forceStopBackground: true });
    const it_ = subject({
      facts: async () => eligible(false),
      move: () => {
        if (++attempts === 1)
          throw new MovePreflightRefusal({ code: 'unusable', reason: 'its documents cannot be read' });
      },
    });
    await it_.sweep(NOW, settings);
    should(await it_.approve(settings, NOW)).have.property('refused');
    // Still there on the same login, but no longer on its limit: the sweep has nothing to move.
    await it_.sweep(NOW + 1, settings, [limited('s1', 'idle')]);
    should(await it_.approve(settings, NOW + 2)).have.property('refused');
    should(attempts).equal(1);
    should(await it_.approve(settings, NOW + 10 * MINUTE)).equal('moved');
  });

  it('remembers a ferret for its running retry pause alone, and forgets it once the pause is over', () => {
    const after = NOW + MINUTE;
    const memory = { sessions: { s1: { moves: [], retry: { key: 'k', after } } } };
    should(pruneAutoMoveMemory(memory, new Set(['s1']), NOW).sessions).have.property('s1');
    should(pruneAutoMoveMemory(memory, new Set(['s1']), after).sessions).eql({});
    should(pruneAutoMoveMemory(memory, new Set(), NOW).sessions).eql({});
  });

  it('leaves an immutable typed refusal held for the episode', async () => {
    let attempts = 0;
    const it_ = subject({
      facts: async () => eligible(),
      move: () => {
        ++attempts;
        throw new MovePreflightRefusal({ code: 'harness_mismatch', reason: 'different harness' });
      },
    });
    await it_.sweep();
    await it_.sweep(NOW + 10 * MINUTE);
    should(attempts).equal(1);
  });

  it('tells a standing unreadable launch once after three looks, clears on recovery and counts a new outage', async () => {
    let readable = false;
    const it_ = subject({
      facts: async () => eligible(false),
      launchOf: async () => (readable ? { model: 'exact-model' } : undefined),
    });
    await it_.sweep();
    await it_.sweep(NOW + MINUTE);
    should(it_.recorded.leads).be.empty();
    await it_.sweep(NOW + 2 * MINUTE);
    await it_.sweep(NOW + 3 * MINUTE);
    should(it_.recorded.leads).have.length(1);
    should(it_.recorded.leads[0]?.ownerFallback).not.equal(false);
    readable = true;
    // Hold the owner surface so recovery clears the read hold without proposing a move.
    const recovered = subject({
      facts: async () => eligible(false),
      ledger: it_.ledger(),
      hold: 'owner input',
      launchOf: async () => ({ model: 'exact-model' }),
    });
    await recovered.sweep(NOW + 4 * MINUTE);
    should(recovered.ledger().sessions.s1?.launchReadHold).be.undefined();
    const again = subject({
      facts: async () => eligible(false),
      ledger: recovered.ledger(),
      launchOf: async () => undefined,
    });
    await again.sweep(NOW + 5 * MINUTE);
    await again.sweep(NOW + 6 * MINUTE);
    await again.sweep(NOW + 7 * MINUTE);
    should(again.recorded.leads).have.length(1);
    should(again.recorded.leads[0]?.causeKey).not.equal(it_.recorded.leads[0]?.causeKey);
  });
});

describe('a move that fails is tried on another login (limits, case 5)', () => {
  /** Three logins of one harness; the marked ones may be moved between without asking. */
  const three = (marked: readonly string[] = ['claude-a-login', 'claude-b-login', 'claude-c-login']) =>
    facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
      credentials: ['claude-a-login', 'claude-b-login', 'claude-c-login'].map((id, index) =>
        credential(id, {
          ...(marked.includes(id) ? { allowAutoMove: true } : {}),
          usage: { fiveHour: { usedPercent: 10 * index }, weekly: {} },
        }),
      ),
      tools: [tool('claude', true)],
    });

  /** A mover whose moves onto the named logins throw. */
  const failingOn = (broken: Set<string>, options: Parameters<typeof subject>[0] = {}) => {
    const attempted: string[] = [];
    const listed: string[] = [];
    let target = '';
    const it_ = subject({
      facts: async () => three(),
      // The machine list holds one line a ferret (its latest): the same line again is no change.
      failed: (_session, detail) => void listed.splice(0, listed.length, detail),
      propose: proposal => {
        target = proposal.to;
        return 'raised';
      },
      ...options,
      move: () => {
        const to = it_.nextTarget();
        attempted.push(to);
        if (broken.has(to)) throw new MovePreflightRefusal({ code: 'failed', reason: 'the relaunch failed' });
      },
    });
    return Object.assign(it_, { attempted, listed, proposedTo: () => target });
  };

  it('moves to the next login after the pause, and tells the owner nothing', async () => {
    const it_ = failingOn(new Set(['claude-b-wrapper']));
    const first = await it_.sweep();
    await it_.sweep(NOW + MINUTE);
    should(it_.attempted).deepEqual(['claude-b-wrapper']);
    should(first.actions[0]?.detail).containEql('The Warden will try another login.');

    await it_.sweep(NOW + 20 * MINUTE);

    should(it_.attempted).deepEqual(['claude-b-wrapper', 'claude-c-wrapper']);
    should(it_.recorded.agents.get('s1')).equal('claude-c-wrapper');
    should(it_.recorded.notices).be.empty();
    should(it_.listed).be.empty();
    should(it_.ledger().sessions.s1?.failedMoves).be.undefined();
  });

  it('tells the owner once when every login has failed, and keeps trying them in turn, ever more slowly', async () => {
    const it_ = failingOn(new Set(['claude-b-wrapper', 'claude-c-wrapper']));
    await it_.sweep();
    await it_.sweep(NOW + 20 * MINUTE);
    should(it_.recorded.notices).have.length(1);
    should(it_.listed).be.empty(); // a ferret is put on the one list through its notice (notifyOwner), not a second way

    for (let hour = 1; hour <= 6; hour++) await it_.sweep(NOW + 20 * MINUTE + hour * 2 * HOUR);

    should(it_.attempted.slice(0, 4)).deepEqual([
      'claude-b-wrapper',
      'claude-c-wrapper',
      'claude-b-wrapper',
      'claude-c-wrapper',
    ]);
    should(it_.recorded.notices).have.length(1);
    should(it_.listed).be.empty();
  });

  it('doubles the pause after each failure, up to an hour', async () => {
    const it_ = failingOn(new Set(['claude-b-wrapper', 'claude-c-wrapper']));
    const interval = sweepIntervalMs(config());
    const pauses: number[] = [];
    let at = NOW;
    for (let attempt = 0; attempt < 6; attempt++) {
      await it_.sweep(at);
      const after = it_.ledger().sessions.s1?.retry?.after ?? 0;
      pauses.push(after - at);
      at = after;
    }
    const hour = Math.max(interval, HOUR);
    should(pauses).deepEqual([0, 1, 2, 3, 4, 5].map(n => Math.max(interval, Math.min(hour, interval * 2 ** n))));
  });

  it('keeps the failed logins across a restart', async () => {
    const before = failingOn(new Set(['claude-b-wrapper']));
    await before.sweep();

    const after = failingOn(new Set(), { ledger: before.ledger() });
    await after.sweep(NOW + 20 * MINUTE);

    should(after.attempted).deepEqual(['claude-c-wrapper']);
  });

  it('forgets the failed logins once the ferret is off its limit', async () => {
    const it_ = failingOn(new Set(['claude-b-wrapper']));
    await it_.sweep();

    await it_.sweep(NOW + 20 * MINUTE, config(), [limited('s1', 'running')]);

    should(it_.ledger().sessions.s1?.failedMoves).be.undefined();
  });

  it('only PROPOSES the next login when it is not marked allowed', async () => {
    const it_ = failingOn(new Set(['claude-b-wrapper']), {
      facts: async () => three(['claude-a-login', 'claude-b-login']),
    });
    await it_.sweep();

    await it_.sweep(NOW + 20 * MINUTE);

    should(it_.attempted).deepEqual(['claude-b-wrapper']);
    should(it_.proposedTo()).equal('claude-c-wrapper');
    should(it_.recorded.agents.get('s1')).equal('claude-a-wrapper');
  });

  it('retries the same login when the refusal is about the ferret, not the login', async () => {
    let attempts = 0;
    const it_ = subject({
      facts: async () => three(),
      move: () => {
        ++attempts;
        throw new MovePreflightRefusal({ code: 'refused', reason: 'a command is still running' });
      },
    });
    await it_.sweep();
    await it_.sweep(NOW + 20 * MINUTE);

    should(attempts).equal(2);
    should(it_.ledger().sessions.s1?.failedMoves).be.undefined();
    should(it_.recorded.events).be.empty();
  });

  it('never takes a move the owner approved to another login, and does not hold their other Yes back', async () => {
    // Arrange: asked first (nothing marked), and the approved move fails.
    const it_ = failingOn(new Set(['claude-b-wrapper']), { facts: async () => three([]) });
    await it_.sweep();

    const outcome = await it_.approve();

    should((outcome as { refused: string }).refused).match(/did not take/);
    should(it_.attempted).deepEqual(['claude-b-wrapper']);
    should(it_.ledger().sessions.s1?.failedMoves).be.undefined();
  });

  it('lets the owner approve ANOTHER login within the pause of an approved move that failed to a rotating refusal', async () => {
    // Arrange: asked first (nothing marked); the approved move to B is refused as unavailable.
    const attempted: string[] = [];
    const it_ = subject({
      facts: async () => three([]),
      move: () => {
        const to = it_.nextTarget();
        attempted.push(to);
        if (to === 'claude-b-wrapper') throw new MovePreflightRefusal({ code: 'unavailable', reason: 'not now' });
      },
    });
    await it_.sweep();
    const first = await it_.approve();
    should(first).have.property('refused');
    should(it_.ledger().sessions.s1?.failedMoves).be.undefined();

    // Act: a valid Yes to C, inside the pause.
    const proposal = it_.recorded.proposed.at(-1);
    const { because: _because, reading: _reading, ...asked } = proposal as NonNullable<typeof proposal>;
    const second = await it_.service.approve({ ...asked, to: 'claude-c-wrapper' }, config(), NOW + 1, 'A1');

    // Assert
    should(second).equal('moved');
    should(attempted).deepEqual(['claude-b-wrapper', 'claude-c-wrapper']);
  });

  it('still pauses the SAME approved login after its rotating refusal', async () => {
    let attempts = 0;
    const it_ = subject({
      facts: async () => three([]),
      move: () => {
        if (++attempts === 1) throw new MovePreflightRefusal({ code: 'unavailable', reason: 'not now' });
      },
    });
    await it_.sweep();
    should(await it_.approve()).have.property('refused');
    should(await it_.approve(config(), NOW + 1)).have.property('refused');
    should(attempts).equal(1);
    should(await it_.approve(config(), NOW + 10 * MINUTE)).equal('moved');
  });

  it('tells the owner nothing, and keeps rotating, when the logins cannot be read after a failed try', async () => {
    let unreadable = false;
    const attempted: string[] = [];
    const it_ = subject({
      facts: async () => {
        if (unreadable) throw new Error('logins did not answer');
        return three();
      },
      move: () => {
        const to = it_.nextTarget();
        attempted.push(to);
        if (to === 'claude-b-wrapper') {
          unreadable = true;
          throw new MovePreflightRefusal({ code: 'failed', reason: 'the relaunch failed' });
        }
      },
    });
    await it_.sweep();
    should(it_.recorded.notices).be.empty();
    should(it_.recorded.leads).be.empty();
    unreadable = false;

    await it_.sweep(NOW + 20 * MINUTE);

    should(attempted).deepEqual(['claude-b-wrapper', 'claude-c-wrapper']);
    should(it_.recorded.notices).be.empty();
    should(it_.recorded.leads).be.empty();
  });

  it('tells the owner at most once an episode, even when a later sweep finds no login to take it', async () => {
    let alone = false;
    const lonely = facts({
      runtimes: [runtime('claude-a')],
      credentials: [credential('claude-a-login', { allowAutoMove: true })],
      tools: [tool('claude', true)],
    });
    const it_ = failingOn(new Set(['claude-b-wrapper', 'claude-c-wrapper']), {
      facts: async () => (alone ? lonely : three()),
    });
    await it_.sweep();
    await it_.sweep(NOW + 20 * MINUTE);
    should(it_.recorded.notices).have.length(1);
    alone = true;

    await it_.sweep(NOW + 3 * HOUR);

    should(it_.recorded.notices).have.length(1);
    should(it_.listed).be.empty();
  });

  it('tells the owner once across BOTH failure paths: unreadable logins, then no login, then the last login failing', async () => {
    type Mode = 'three' | 'unreadable' | 'alone';
    let mode: Mode = 'three';
    const lonely = facts({
      runtimes: [runtime('claude-a')],
      credentials: [credential('claude-a-login', { allowAutoMove: true })],
      tools: [tool('claude', true)],
    });
    const attempted: string[] = [];
    const it_ = subject({
      facts: async () => {
        if (mode === 'unreadable') throw new Error('logins did not answer');
        return mode === 'alone' ? lonely : three();
      },
      move: () => {
        const to = it_.nextTarget();
        attempted.push(to);
        if (to === 'claude-b-wrapper') mode = 'unreadable';
        throw new MovePreflightRefusal({ code: 'failed', reason: 'the relaunch failed' });
      },
    });
    await it_.sweep();
    should(it_.recorded.notices).be.empty();
    mode = 'alone';
    await it_.sweep(NOW + 20 * MINUTE);
    should(it_.recorded.notices).have.length(1);
    mode = 'three';

    await it_.sweep(NOW + 3 * HOUR);
    await it_.sweep(NOW + 9 * HOUR);

    should(attempted.length).be.aboveOrEqual(2);
    should(it_.recorded.notices).have.length(1);
  });

  it('reports to the lead once an exhausted episode, though a login later disappears or the daemon restarts', async () => {
    let alone = false;
    const lonely = facts({
      runtimes: [runtime('claude-a')],
      credentials: [credential('claude-a-login', { allowAutoMove: true })],
      tools: [tool('claude', true)],
    });
    const before = failingOn(new Set(['claude-b-wrapper', 'claude-c-wrapper']), {
      facts: async () => (alone ? lonely : three()),
    });
    await before.sweep();
    await before.sweep(NOW + 20 * MINUTE);
    should(before.recorded.leads).have.length(1);

    // A login disappears: no target is ready, in the same limit episode.
    alone = true;
    await before.sweep(NOW + 3 * HOUR);
    should(new Set(before.recorded.leads.map(request => request.causeKey)).size).equal(1);

    // The daemon restarts from the persisted ledger and the logins are back, still failing.
    const after = failingOn(new Set(['claude-b-wrapper', 'claude-c-wrapper']), { ledger: before.ledger() });
    await after.sweep(NOW + 6 * HOUR);
    await after.sweep(NOW + 12 * HOUR);
    should(after.recorded.leads.every(request => request.causeKey === before.recorded.leads[0]?.causeKey)).equal(true);
    // The restart asks for the SAME keyed raise, which Asks answers once: no second notice.
    should(before.recorded.notices[0]?.key).be.a.String();
    should(after.recorded.notices.every(notice => notice.key === before.recorded.notices[0]?.key)).equal(true);
  });

  it('hands the lead the same report every sweep, so an outbox that could not take it (or gave up and recovered) is asked again, and never marks it reported', async () => {
    let outbox: LeadOutcome = 'unsent';
    const two = facts({
      runtimes: [runtime('claude-a'), runtime('claude-b')],
      credentials: ['claude-a-login', 'claude-b-login'].map((id, index) =>
        credential(id, { allowAutoMove: true, usage: { fiveHour: { usedPercent: 10 * index }, weekly: {} } }),
      ),
      tools: [tool('claude', true)],
    });
    const it_ = failingOn(new Set(['claude-b-wrapper']), {
      facts: async () => two,
      leadOutcome: () => outbox,
    });
    await it_.sweep();
    should(it_.recorded.leads).have.length(1);

    outbox = 'pending';
    await it_.sweep(NOW + 20 * MINUTE);
    // The outbox later resolved it without delivery and says 'already' on every replay: the Warden asks again each sweep.
    outbox = 'already';
    await it_.sweep(NOW + 3 * HOUR);
    await it_.sweep(NOW + 9 * HOUR);

    should(it_.recorded.leads).have.length(4);
    should(new Set(it_.recorded.leads.map(request => request.causeKey)).size).equal(1);
    should(it_.ledger().sessions.s1?.failedMoves).not.have.property('reported');
    should(it_.recorded.notices).have.length(1);
    should(it_.listed).be.empty();
  });

  it('compares a failed login with each runtime’s own login, never with a wrapper that happens to be spelled the same', async () => {
    // C's wrapper is spelled exactly like B's login id: ids and wrapper names share one grammar.
    const clash = facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c', { wrapper: 'claude-b-login' })],
      credentials: ['claude-a-login', 'claude-b-login', 'claude-c-login'].map((id, index) =>
        credential(id, { allowAutoMove: true, usage: { fiveHour: { usedPercent: 10 * index }, weekly: {} } }),
      ),
      tools: [tool('claude', true)],
    });
    const it_ = failingOn(new Set(['claude-b-wrapper']), { facts: async () => clash });
    const first = await it_.sweep();
    should(first.actions[0]?.detail).containEql('The Warden will try another login.');
    should(it_.recorded.notices).be.empty();
    should(it_.recorded.leads).be.empty();

    await it_.sweep(NOW + 20 * MINUTE);

    should(it_.attempted).deepEqual(['claude-b-wrapper', 'claude-b-login']);
    should(it_.recorded.notices).be.empty();
  });

  it('keeps an exhausted episode’s first learned reset, so a DIFFERENT later reset is a new episode told afresh', async () => {
    let alone = false;
    const lonely = facts({
      runtimes: [runtime('claude-a')],
      credentials: [credential('claude-a-login', { allowAutoMove: true })],
      tools: [tool('claude', true)],
    });
    const it_ = failingOn(new Set(['claude-b-wrapper', 'claude-c-wrapper']), {
      facts: async () => (alone ? lonely : three()),
    });
    // The limit gave no reset time: both targets fail and the owner hears of it once.
    await it_.sweepAt(undefined);
    await it_.sweepAt(undefined, NOW + 20 * MINUTE);
    should(it_.recorded.notices).have.length(1);
    alone = true;

    // No target is ready while its reset time first becomes known: the episode learns it, and says nothing again.
    await it_.sweepAt(NOW + 5 * HOUR, NOW + 3 * HOUR);
    should(it_.recorded.notices).have.length(1);
    should(it_.ledger().sessions.s1?.failedMoves?.reset).equal(NOW + 5 * HOUR);
    should(new Set(it_.recorded.leads.map(request => request.causeKey)).size).equal(1);

    // A DIFFERENT known reset is a different limit: its own owner notice and its own lead report.
    await it_.sweepAt(NOW + 9 * HOUR, NOW + 6 * HOUR);
    should(it_.recorded.notices).have.length(2);
    should(new Set(it_.recorded.leads.map(request => request.causeKey)).size).equal(2);
    await it_.sweepAt(NOW + 9 * HOUR, NOW + 8 * HOUR);
    should(it_.recorded.notices).have.length(2);
  });

  it('saves the first learned reset even while an owner input card holds the ferret, so a different later reset is told afresh', async () => {
    let alone = false;
    let open = false;
    const lonely = facts({
      runtimes: [runtime('claude-a')],
      credentials: [credential('claude-a-login', { allowAutoMove: true })],
      tools: [tool('claude', true)],
    });
    const it_ = failingOn(new Set(['claude-b-wrapper', 'claude-c-wrapper']), {
      facts: async () => (alone ? lonely : three()),
      holdNow: () => (open ? 'it has an input card open' : undefined),
    });
    // The limit gave no reset time: both targets fail and the owner hears of it once.
    await it_.sweepAt(undefined);
    await it_.sweepAt(undefined, NOW + 20 * MINUTE);
    should(it_.recorded.notices).have.length(1);
    alone = true;

    // Reset A becomes known while the owner's input card holds the ferret: the early return must still save it.
    open = true;
    await it_.sweepAt(NOW + 5 * HOUR, NOW + 3 * HOUR);
    should(it_.ledger().sessions.s1?.failedMoves?.reset).equal(NOW + 5 * HOUR);

    // The hold is released on a DIFFERENT reset B with no target ready: that is a different limit, told afresh.
    open = false;
    await it_.sweepAt(NOW + 9 * HOUR, NOW + 6 * HOUR);
    await it_.sweepAt(NOW + 9 * HOUR, NOW + 7 * HOUR);
    await it_.sweepAt(NOW + 9 * HOUR, NOW + 8 * HOUR);
    should(it_.recorded.notices).have.length(2);
    should(new Set(it_.recorded.leads.map(request => request.causeKey)).size).equal(2);
  });

  it('does not lose the owner notice to an owner input card: the held sweeps say nothing, and the notice comes once no login is left', async () => {
    let open = true;
    const it_ = failingOn(new Set(['claude-b-wrapper', 'claude-c-wrapper']), {
      holdNow: () => (open ? 'it has an input card open' : undefined),
    });
    await it_.sweep();
    await it_.sweep(NOW + 20 * MINUTE);
    should(it_.attempted).be.empty();
    should(it_.recorded.notices.filter(notice => notice.key !== undefined)).be.empty();

    open = false;
    for (let hour = 1; hour <= 4; hour++) await it_.sweep(NOW + hour * HOUR);
    const exhausted = it_.recorded.notices.filter(notice => notice.key !== undefined);
    should(exhausted).have.length(1);
    should(exhausted[0]?.key).startWith('exhausted|rate_limited|claude-a-wrapper|');
  });

  it('reports a failed try to the lead only once no login is left, one report an episode', async () => {
    const it_ = failingOn(new Set(['claude-b-wrapper', 'claude-c-wrapper']));
    await it_.sweep();
    should(it_.recorded.leads).be.empty();

    await it_.sweep(NOW + 20 * MINUTE);
    should(it_.recorded.leads).have.length(1);

    for (let hour = 1; hour <= 4; hour++) await it_.sweep(NOW + 20 * MINUTE + hour * 2 * HOUR);
    should(new Set(it_.recorded.leads.map(request => request.causeKey)).size).equal(1);
  });

  it('hands the lead its exhausted report for the lead ALONE, so the outbox never tells the owner a second time', async () => {
    const it_ = failingOn(new Set(['claude-b-wrapper', 'claude-c-wrapper']));
    await it_.sweep();
    await it_.sweep(NOW + 20 * MINUTE);

    should(it_.recorded.notices).have.length(1);
    should(it_.recorded.leads).have.length(1);
    should(it_.recorded.leads[0]?.leadOnly).equal(true);
    should(it_.recorded.leads[0]?.ownerFallback).equal(false);
  });

  it('gives each of two consecutive resets its own owner notice and lead report, with no healthy sweep between', async () => {
    const it_ = failingOn(new Set(['claude-b-wrapper', 'claude-c-wrapper']));
    const first = NOW + 5 * HOUR;
    const second = NOW + 10 * HOUR;
    await it_.sweepAt(first);
    await it_.sweepAt(first, NOW + 20 * MINUTE);
    should(it_.recorded.notices).have.length(1);
    should(it_.recorded.leads).have.length(1);

    // The limit reset and hit again with a later reset time; the ferret was never seen healthy.
    await it_.sweepAt(second, NOW + 6 * HOUR);
    await it_.sweepAt(second, NOW + 8 * HOUR);

    should(it_.recorded.notices).have.length(2);
    should(it_.recorded.leads).have.length(2);
    should(it_.recorded.leads[1]?.causeKey).not.equal(it_.recorded.leads[0]?.causeKey);
    should(it_.ledger().sessions.s1?.failedMoves?.key).containEql(String(second));
  });

  it('keeps the failed logins when the limit then publishes its reset time (the same episode)', async () => {
    const it_ = failingOn(new Set(['claude-b-wrapper']));
    await it_.sweepAt(undefined);
    should(it_.attempted).deepEqual(['claude-b-wrapper']);

    // The reset time appears for the still-limited ferret: B failed, C is ready, so the next try is C, never B again.
    await it_.sweepAt(NOW + 5 * HOUR, NOW + 20 * MINUTE);

    should(it_.attempted).deepEqual(['claude-b-wrapper', 'claude-c-wrapper']);
  });

  it('keeps the pause too when the reset time appears, and starts a new episode only for a different reset', async () => {
    const it_ = failingOn(new Set(['claude-b-wrapper', 'claude-c-wrapper']));
    await it_.sweepAt(undefined);
    await it_.sweepAt(NOW + 5 * HOUR, NOW + 20 * MINUTE);
    should(it_.ledger().sessions.s1?.failedMoves?.count).equal(2);
    should(it_.recorded.notices).have.length(1);

    // A DIFFERENT known reset is a later limit: its own record.
    await it_.sweepAt(NOW + 10 * HOUR, NOW + 6 * HOUR);
    should(it_.ledger().sessions.s1?.failedMoves?.count).equal(1);
  });

  it('tries a login once, not once per wrapper that reaches it, before another ready login', async () => {
    const shared = facts({
      runtimes: [
        runtime('claude-a'),
        runtime('claude-b'),
        runtime('claude-b2', { credential: { id: 'claude-b-login', store: 'ferretry' } }),
        runtime('claude-c'),
      ],
      credentials: ['claude-a-login', 'claude-b-login', 'claude-c-login'].map((id, index) =>
        credential(id, { allowAutoMove: true, usage: { fiveHour: { usedPercent: 10 * index }, weekly: {} } }),
      ),
      tools: [tool('claude', true)],
    });
    const it_ = failingOn(new Set(['claude-b-wrapper', 'claude-b2-wrapper']), { facts: async () => shared });
    await it_.sweep();
    await it_.sweep(NOW + 20 * MINUTE);

    should(it_.attempted).have.length(2);
    should(it_.attempted[0]).startWith('claude-b');
    should(it_.attempted[1]).equal('claude-c-wrapper');
  });

  it('asks for the owner notice again on the next sweep when Asks refuses it', async () => {
    let refuse = true;
    const it_ = failingOn(new Set(['claude-b-wrapper', 'claude-c-wrapper']), {
      notify: () => {
        if (refuse) throw new Error('the board is full');
      },
    });
    await it_.sweep();
    await it_.sweep(NOW + 20 * MINUTE);
    should(it_.recorded.notices).be.empty();

    refuse = false;
    await it_.sweep(NOW + 3 * HOUR);

    should(it_.recorded.notices).have.length(1);
    await it_.sweep(NOW + 9 * HOUR);
    should(it_.recorded.notices).have.length(1);
  });

  it('writes a reset-less episode into the ledger before the lead is told, so a restart in a later hour reports it under the same key', async () => {
    let seen: AutoMoveMemory | undefined;
    const it_ = failingOn(new Set(['claude-b-wrapper', 'claude-c-wrapper']), {
      leadOutcome: () => {
        seen = it_.ledger();
        return 'pending';
      },
    });
    await it_.sweep();
    await it_.sweep(NOW + 20 * MINUTE);
    const key = it_.recorded.leads[0]?.causeKey;
    should(seen?.sessions.s1?.failedMoves?.key).be.a.String();
    should(key).containEql(seen?.sessions.s1?.failedMoves?.key ?? 'missing');

    // The daemon died after the enqueue and before the ledger kept the report: it restarts from what the ledger had then, an hour later.
    const stale: AutoMoveMemory = {
      ...(seen as AutoMoveMemory),
      sessions: {
        ...(seen as AutoMoveMemory).sessions,
        s1: (() => {
          return { ...(seen as AutoMoveMemory).sessions.s1! };
        })(),
      },
    };
    const after = failingOn(new Set(['claude-b-wrapper', 'claude-c-wrapper']), { ledger: stale });
    await after.sweep(NOW + 2 * HOUR + 20 * MINUTE);
    should(after.recorded.leads.every(request => request.causeKey === key)).equal(true);
  });
});

/** What an older Ferrets leaves: it stops no job, and an approved move stops none anyway. */
describe('autoMove.forceStopBackground changes nothing for an approved move', () => {
  it('should hold for the jobs the same way, stopping nothing, with force-stop on or off', async () => {
    const run = async (forceStopBackground: boolean) => {
      const { recorded, sweep, approve } = subject({ jobs: () => [job], stopsJobs: false });
      const settings = config({ forceStopBackground });
      await sweep(NOW, settings);
      const outcome = await approve(settings);
      return { outcome, moves: recorded.moves, stopped: recorded.stoppedFor };
    };
    const off = await run(false);
    should(off.moves).deepEqual([]);
    should(off.stopped).deepEqual([]);
    should(await run(true)).deepEqual(off);
  });
});

describe('autoMove.waitMinutes: an approved move never waits', () => {
  it('should refuse, move and stop the same whatever wait the file names (one click cannot wait)', async () => {
    // WITH a job that blocks the move (the wiring cannot stop jobs): the move is refused whatever the wait says.
    const run = async (waitMinutes: number) => {
      const { recorded, sweep, approve } = subject({ jobs: () => [job], stopsJobs: false });
      const settings = config({ waitMinutes });
      await sweep(NOW, settings);
      const outcome = await approve(settings);
      return {
        outcome,
        moves: recorded.moves,
        stopped: recorded.stoppedFor,
        events: recorded.events.map(event => event.type),
      };
    };
    const shortest = await run(1);
    should((shortest.outcome as { refused: string }).refused).containEql('its background jobs are still running');
    should(shortest.moves).deepEqual([]);
    should(shortest.stopped).deepEqual([]);
    should(await run(60)).deepEqual(shortest);
  });
});

/**
 * `autoMove.waitMinutes` gives the jobs of a ferret the Warden moves BY ITSELF (between two logins the owner allowed) time to end.
 * An approved move is one answer to one click and cannot wait: it is refused at once, as above.
 */
describe('autoMove.waitMinutes: a move by itself waits for the ferret’s jobs', () => {
  const allowedFacts = facts({
    runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
    credentials: ['claude-a-login', 'claude-b-login', 'claude-c-login'].map(id =>
      credential(id, {
        ...(id === 'claude-c-login' ? {} : { allowAutoMove: true }),
        ...(id === 'claude-a-login' ? {} : { usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
      }),
    ),
    tools: [tool('claude', true)],
  });
  const at = (minutes: number) => NOW + minutes * MINUTE;
  const world = (running: { current: readonly AgentJob[] }) =>
    subject({ facts: async () => allowedFacts, jobs: () => running.current, stopsJobs: false });

  it('should say once that it waits, move and stop nothing, and tell nobody yet', async () => {
    const running = { current: [job] };
    const { recorded, ledger, sweep } = world(running);

    const first = await sweep(NOW, config());

    should(recorded.moves).deepEqual([]);
    should(recorded.stoppedFor).deepEqual([]);
    should(recorded.leads).deepEqual([]);
    should(recorded.proposed).deepEqual([]);
    should(first.actions).have.length(1);
    should(first.actions[0]?.detail).containEql('waits up to 5 minutes').and.containEql('pid 4242 (bun)');
    should(first.actions[0]?.outcome).equal('held');
    should(ledger().sessions.s1?.asked).deepEqual({
      at: '2026-11-01T12:00:00.000Z',
      trigger: 'rate_limited',
      from: 'claude-a-wrapper',
    });
  });

  it('should stay silent inside the wait and tell the lead ONCE, with the jobs, when it has run out', async () => {
    const running = { current: [job] };
    const { recorded, sweep } = world(running);
    await sweep(NOW, config());

    const inside = await sweep(at(4), config());
    should(inside.actions).deepEqual([]);
    should(recorded.leads).deepEqual([]);

    const over = await sweep(at(5), config());
    should(over.actions).have.length(1);
    should(over.actions[0]?.detail)
      .containEql('still running (')
      .and.containEql('after waiting 5 minutes')
      .and.containEql('cannot be stopped one by one');
    should(recorded.leads).have.length(1);
    should(recorded.leads[0]?.cause).containEql({
      why: { code: 'jobs', jobs: 'pid 4242 (bun)', waitedMinutes: 5 },
    });

    // A later sweep tells the lead's outbox the same cause under the same key, which the outbox keeps once.
    await sweep(at(20), config());
    should(new Set(recorded.leads.map(request => request.causeKey)).size).equal(1);
    should(recorded.moves).deepEqual([]);
    should(recorded.stoppedFor).deepEqual([]);
  });

  it('should move it at once, and forget the wait, when the jobs end by themselves', async () => {
    const running = { current: [job] };
    const { recorded, ledger, sweep } = world(running);
    await sweep(NOW, config());

    running.current = [];
    await sweep(at(3), config());

    should(recorded.moves).have.length(1);
    should(recorded.leads).deepEqual([]);
    should(ledger().sessions.s1?.asked).equal(undefined);
  });

  /** A message for a ferret on a full login is tried there first: for a moment its turn runs, and no job is proved to be left behind. */
  const atWork = () => {
    const now = { turn: false, jobs: [job] as readonly AgentJob[] };
    const w = subject({
      facts: async () => allowedFacts,
      jobs: () => (now.turn ? [] : now.jobs),
      stopsJobs: true,
      stop: () => ({ stopped: [job], survivors: [] }),
      move: () => {
        if (now.turn)
          throw new MovePreflightRefusal({
            code: 'refused',
            reason: 'refused: a command the agent runs',
            atWork: true,
          });
      },
    });
    return { ...w, now };
  };

  describe('a move that would be refused whatever runs in the pane', () => {
    const SENTENCE = 'the conversation is too large to copy to the other Claude account. Nothing was changed.';
    const asking = (answer: () => Promise<string | undefined>, refuses = true) =>
      subject({
        facts: async () => allowedFacts,
        jobs: () => [job],
        stopsJobs: true,
        moveRefusal: answer,
        move: () => {
          if (refuses) throw new MovePreflightRefusal({ code: 'unresumable', reason: SENTENCE });
        },
      });

    it('should stop no job for it, and say why in the words of the refusal', async () => {
      const { recorded, ledger, sweep } = asking(async () => SENTENCE);
      await sweep(NOW, config());
      should(recorded.asked).deepEqual([]);

      const over = await sweep(at(5), config());

      should(recorded.asked).deepEqual([['s1', 'claude-b-wrapper', 'exact-model']]);
      should(recorded.stoppedFor).deepEqual([]);
      should(recorded.events).deepEqual([]);
      should(ledger().sessions.s1?.stoppedJobs).be.undefined();
      should(over.actions.at(-1)?.detail).containEql('too large to copy');
      should(recorded.leads.at(-1)?.cause).containEql({
        why: { code: 'move_refused', to: 'claude-b-wrapper', reason: SENTENCE, never: true },
      });
    });

    it('should stop no job when the question breaks: the move, never forced, decides', async () => {
      const { recorded, sweep } = asking(async () => {
        throw new Error('the documents cannot be read');
      });
      await sweep(NOW, config());
      await sweep(at(5), config());
      should(recorded.stoppedFor).deepEqual([]);
      should(recorded.moves).deepEqual([]);
    });

    it('should begin no new wait and say nothing twice on the looks after the refusal, the jobs still running', async () => {
      const { recorded, ledger, sweep } = asking(async () => SENTENCE);
      await sweep(NOW, config());
      await sweep(at(5), config());
      const told = new Set(recorded.leads.map(request => request.causeKey)).size;
      const notices = recorded.notices.length;

      const later = [await sweep(at(6), config()), await sweep(at(12), config())];

      should(later.flatMap(look => look.actions)).deepEqual([]);
      should(recorded.journal.filter(type => type === 'fleet.warden_auto_move_jobs_waiting')).have.length(1);
      should(new Set(recorded.leads.map(request => request.causeKey)).size).equal(told);
      should(recorded.notices).have.length(notices);
      should([recorded.stoppedFor, recorded.moves]).deepEqual([[], []]);
      should(ledger().sessions.s1?.stoppedJobs).be.undefined();
    });

    it('should stop the jobs and move it on a later look, when a question that broke is answered', async () => {
      const now = { broken: true };
      const { recorded, sweep } = subject({
        facts: async () => allowedFacts,
        jobs: () => [job],
        stopsJobs: true,
        moveRefusal: async () => {
          if (now.broken) throw new Error('the documents cannot be read');
          return undefined;
        },
        move: () => {
          if (now.broken) throw new MovePreflightRefusal({ code: 'refused', reason: 'refused: a background job runs' });
        },
      });
      await sweep(NOW, config());
      await sweep(at(5), config());
      should([recorded.stoppedFor, recorded.moves]).deepEqual([[], []]);
      now.broken = false;

      // The pause after a refusal that passes is one look long; the five minutes for the jobs are over and do not begin anew.
      await sweep(at(30), config());

      should(recorded.journal.filter(type => type === 'fleet.warden_auto_move_jobs_waiting')).have.length(1);
      should(recorded.stoppedFor).deepEqual(['s1']);
      should(recorded.moves).have.length(1);
    });

    it('should stop the jobs and move it when nothing stands against the move', async () => {
      const { recorded, sweep } = asking(async () => undefined, false);
      await sweep(NOW, config());
      await sweep(at(5), config());
      should(recorded.stoppedFor).deepEqual(['s1']);
      should(recorded.moves).have.length(1);
    });
  });

  it('should take a move refused while a turn runs for "not now": no line, nobody told, and the wait for the jobs goes on', async () => {
    const { recorded, ledger, sweep, now } = atWork();
    await sweep(NOW, config());
    now.turn = true;

    const during = await sweep(at(4), config());

    should(during.actions).deepEqual([]);
    should([recorded.leads, recorded.notices, recorded.moves, recorded.stoppedFor]).deepEqual([[], [], [], []]);
    should(ledger().sessions.s1?.asked?.at).equal(new Date(NOW).toISOString());
    should(ledger().sessions.s1?.moves).deepEqual([]);

    now.turn = false;
    await sweep(at(5), config());
    should(recorded.stoppedFor).deepEqual(['s1']);
    should(recorded.moves).have.length(1);
  });

  /** The same limit, by its reset, and a ferret found at work and at no limit. */
  const RESET = at(120);
  const full = (reset: number = RESET) => [limited('s1', 'rate_limited', 'claude-a-wrapper', reset)];
  const working = [limited('s1', 'running')];

  it('should go on with the wait when one look finds the ferret at work, and the same limit is back', async () => {
    const { recorded, sweep } = atWork();
    await sweep(NOW, config(), full());

    await sweep(at(3), config(), working);
    await sweep(at(5), config(), full(RESET + 400));

    should(recorded.stoppedFor).deepEqual(['s1']);
    should(recorded.moves).have.length(1);
  });

  it('should take the full minute the screen shows for the reset the transcript names to the second: one limit, one wait', async () => {
    const { recorded, sweep } = atWork();
    await sweep(NOW, config(), full(RESET + 35_000));

    await sweep(at(5), config(), full(RESET));

    should(recorded.stoppedFor).deepEqual(['s1']);
  });

  for (const [name, began, looks, back, first, second] of [
    ['it worked on for a while, though the reset is the same (credit was added)', 0, [2, 4, 6, 12], 13, RESET, RESET],
    ['it was found at work once, a while ago', 0, [2], 13, RESET, RESET],
    ['another limit came right after', 8, [9], 10, RESET, at(300)],
    ['another limit came between two looks, and none saw it at work', 0, [], 13, RESET, at(300)],
    ['nobody knows when the limit ends', 8, [9], 10, undefined, undefined],
  ] as const)
    it(`should give a job its whole five minutes when ${name}`, async () => {
      // A job started after the first limit was over must not be ended by the wait that began under it.
      const { recorded, ledger, sweep } = atWork();
      await sweep(at(began), config(), first === undefined ? [limited('s1')] : full(first));
      for (const look of looks) await sweep(at(look), config(), working);

      const again = await sweep(at(back), config(), second === undefined ? [limited('s1')] : full(second));

      should(recorded.stoppedFor).deepEqual([]);
      should(recorded.moves).deepEqual([]);
      should(again.actions[0]?.detail).containEql('waits up to 5 minutes');
      should(ledger().sessions.s1?.asked?.at).equal(new Date(at(back)).toISOString());
    });

  it('should count the ten minutes anew for a turn long after the one before', async () => {
    const { recorded, sweep, now } = atWork();
    now.turn = true;
    await sweep(NOW, config(), full());

    const late = await sweep(at(60), config(), full());

    should(late.actions).deepEqual([]);
    should(recorded.leads).deepEqual([]);
  });

  it('should speak of it as of any refused move once the turn has run for ten minutes', async () => {
    const { recorded, sweep, now } = atWork();
    now.turn = true;
    await sweep(NOW, config());
    await sweep(at(9), config());
    should(recorded.leads).deepEqual([]);

    const late = await sweep(at(10), config());

    should(late.actions.map(action => action.outcome)).deepEqual(['failed']);
    should(recorded.leads).have.length(1);
  });

  it('should start a new wait for jobs that come back after one ended', async () => {
    const running = { current: [job] };
    const { recorded, ledger, sweep } = world(running);
    // A move that is held for another reason leaves the ferret where it is, so the jobs are looked at again.
    await sweep(NOW, config());
    running.current = [];
    await sweep(at(1), config({ maxMovesPerHour: 1 }));
    should(recorded.moves).have.length(1);
    recorded.agents.set('s1', 'claude-a-wrapper');

    running.current = [{ pid: 77, command: 'make all' }];
    await sweep(at(120), config());

    should(ledger().sessions.s1?.asked?.at).equal(new Date(at(120)).toISOString());
  });

  it('should read waitMinutes again at every sweep', async () => {
    const running = { current: [job] };
    const { recorded, sweep } = world(running);
    await sweep(NOW, config({ waitMinutes: 30 }));

    await sweep(at(10), config({ waitMinutes: 30 }));
    should(recorded.leads).deepEqual([]);

    await sweep(at(11), config({ waitMinutes: 5 }));
    should(recorded.leads).have.length(1);
  });

  it('should say after the wait that warden.yaml keeps the jobs, stopping nothing, when the owner wrote false', async () => {
    const running = { current: [job] };
    const { recorded, sweep } = subject({ facts: async () => allowedFacts, jobs: () => running.current });
    const settings = config({ forceStopBackground: false });

    const waits = await sweep(NOW, settings);
    const over = await sweep(at(5), settings);

    should(waits.actions[0]?.detail).not.containEql('it stops them');
    should(over.actions[0]?.detail).containEql('warden.yaml does not let the Warden stop them');
    should(recorded.stoppedFor).deepEqual([]);
    should(recorded.moves).deepEqual([]);
    should(recorded.leads).have.length(1);
  });

  describe('and then stops them', () => {
    /** A ferret between two marked logins whose job does not end by itself; `stop` really ends it. */
    const stubborn = (
      options: Parameters<typeof subject>[0] = {},
      running = { current: [job] as readonly AgentJob[] },
    ) =>
      subject({
        facts: async () => allowedFacts,
        jobs: () => running.current,
        stop: () => {
          const stopped = running.current;
          running.current = [];
          return { stopped, survivors: [] };
        },
        ...options,
      });

    it('should stop them after 5 minutes and not a moment before, move it unforced, and tell the ferret, its lead and Recent actions', async () => {
      const { recorded, ledger, sweep } = stubborn();
      const first = await sweep(NOW, config());
      should(first.actions[0]?.detail).containEql('If they do not, it stops them and moves it.');
      await sweep(at(4.9), config());
      should(recorded.stoppedFor).deepEqual([]);

      const over = await sweep(at(5), config());

      should(recorded.stoppedFor).deepEqual(['s1']);
      should(recorded.moves).deepEqual([
        {
          sessionId: 's1',
          agent: 'claude-b-wrapper',
          note: moveNote('claude-a-wrapper', 'claude-b-wrapper', 'claude-a-wrapper hit its usage limit', [job]),
        },
      ]);
      should(String(recorded.moves[0]?.note)).containEql(`fy job run --name bun -- '${job.command}'`);
      should(over.actions.at(-1)?.detail)
        .containEql('Moved it from claude-a-wrapper to claude-b-wrapper')
        .and.containEql('Stopped its background jobs first: pid 4242 (bun).');
      should(recorded.leads.map(request => request.cause)).deepEqual([
        {
          kind: 'moved',
          from: 'claude-a-wrapper',
          to: 'claude-b-wrapper',
          because: 'claude-a-wrapper hit its usage limit',
          jobs: 'pid 4242 (bun)',
        },
      ]);
      should(recorded.leads[0]?.leadOnly).be.true();
      should(recorded.events.map(event => event.type)).deepEqual([
        'warden.auto_move_stopped_jobs',
        'warden.auto_moved',
      ]);
      should(ledger().sessions.s1?.stoppedJobs).be.undefined();
    });

    it('should stop none until an hour after the owner was told, wait for them till then, and say from when', async () => {
      const { recorded, sweep } = stubborn({ stopsFrom: async () => at(60) });

      const first = await sweep(NOW, config());
      const held = await sweep(at(5), config());
      await sweep(at(59), config());

      should(first.actions[0]?.detail).not.containEql('it stops them');
      should(held.actions[0]?.detail).match(/The Warden stops such jobs from .+ on\. The Warden will check again\./u);
      should([recorded.stoppedFor, recorded.moves]).deepEqual([[], []]);

      await sweep(at(60), config());

      should(recorded.stoppedFor).deepEqual(['s1']);
      should(recorded.moves).have.length(1);
    });

    it.each([
      ['the owner was not told yet', async () => undefined],
      ['it cannot be known', async () => await Promise.reject(new Error('the logins do not answer'))],
    ])('should stop none while %s', async (_name, stopsFrom) => {
      const { recorded, sweep } = stubborn({ stopsFrom });
      await sweep(NOW, config());

      const over = await sweep(at(500), config());

      should(over.actions[0]?.detail).containEql('only an hour after the notice that says so');
      should([recorded.stoppedFor, recorded.moves]).deepEqual([[], []]);
    });

    it('should give the whole command to the ferret alone, masked, and never to the owner or the lead', async () => {
      const secret: AgentJob = { pid: 77, command: '/usr/bin/feeder --key made-up-word --watch' };
      const { recorded, sweep } = stubborn(
        { mask: async text => text.replaceAll('made-up-word', '****') },
        { current: [secret] },
      );
      const results = [await sweep(NOW, config()), await sweep(at(5), config())];

      should(String(recorded.moves[0]?.note))
        .containEql("--key **** --watch' (a secret in it is not shown")
        .and.not.containEql('made-up-word');
      const others = JSON.stringify([results, recorded.leads, recorded.notices, recorded.events]);
      should(others).containEql('pid 77 (feeder)').and.not.containEql('--key');
    });

    it.each([
      ['stopped', true],
      ['not ended by the stop', false],
    ])('should show nobody a value that stands before the program, which no vault knows: %s', async (_name, ends) => {
      const secret: AgentJob = { pid: 78, command: 'cd /w && KEY=made-up-word /usr/bin/feeder --watch' };
      const { recorded, ledger, sweep } = stubborn(ends ? {} : { stop: () => ({ stopped: [], survivors: [secret] }) }, {
        current: [secret],
      });
      const results = [await sweep(NOW, config()), await sweep(at(5), config())];

      const { leads, notices, events, journal, proposed } = recorded;
      const others = JSON.stringify([results, leads, notices, events, journal, proposed, ledger()]);
      should(others).containEql('pid 78 (feeder)').and.not.containEql('made-up-word');
      // The ferret wrote it itself, and starts it again with it.
      if (ends)
        should(String(recorded.moves[0]?.note)).containEql("fy job run --name feeder -- 'cd /w && KEY=made-up-word");
    });

    it('should stop nothing when a check of the move says no: every check comes before the first stop', async () => {
      // The target fills up during the wait: at the last look no login can take the ferret.
      let full = false;
      const { recorded, sweep } = stubborn({
        facts: async () =>
          full
            ? facts({
                runtimes: [runtime('claude-a'), runtime('claude-b')],
                credentials: ['claude-a-login', 'claude-b-login'].map(id =>
                  credential(id, { allowAutoMove: true, usage: { fiveHour: { usedPercent: 100 }, weekly: {} } }),
                ),
                tools: [tool('claude', true)],
              })
            : allowedFacts,
      });
      await sweep(NOW, config());
      full = true;

      await sweep(at(5), config());

      should(recorded.stoppedFor).deepEqual([]);
      should(recorded.moves).deepEqual([]);
    });

    it('should stop nothing under something the owner opened, also when it opens right before the first signal', async () => {
      let open = false;
      const { recorded, sweep } = stubborn({
        holdNow: () => (open ? 'it has an input card open' : undefined),
        beforeStop: () => {
          open = true;
        },
      });
      await sweep(NOW, config());

      const over = await sweep(at(5), config());

      should(recorded.stoppedFor).deepEqual([]);
      should(recorded.moves).deepEqual([]);
      should(JSON.stringify(over.actions)).containEql('it has an input card open');
    });

    it('should leave it where it is, and say so to the owner and the lead, when a job survives', async () => {
      const { recorded, sweep } = stubborn({ stop: () => ({ stopped: [], survivors: [job] }) });
      await sweep(NOW, config());

      const over = await sweep(at(5), config());

      should(recorded.moves).deepEqual([]);
      should(over.actions[0]?.detail).match(/still running after the Warden stopped them: pid 4242/u);
      should(recorded.notices).have.length(1);
    });

    it('should owe the ferret the job that ended while another survives: it stays, and hears of that one when it goes on', async () => {
      const other: AgentJob = { pid: 4343, command: '/usr/bin/feeder --watch' };
      const running = { current: [job, other] as readonly AgentJob[] };
      const { recorded, ledger, sweepAt } = stubborn(
        {
          stop: () => {
            running.current = [other];
            return { stopped: [job], survivors: [other] };
          },
        },
        running,
      );
      await sweepAt(at(60));

      const half = await sweepAt(at(60), at(5));

      should(recorded.moves).deepEqual([]);
      should(half.actions[0]?.detail).match(/still running after the Warden stopped them: pid 4343/u);
      should(ledger().sessions.s1?.stoppedJobs).deepEqual([{ pid: 4242, command: job.command }]);

      await sweepAt(at(60), at(61));

      should(recorded.resumeNotes).have.length(1);
      should(recorded.resumeNotes[0]).containEql(job.command).and.not.containEql(other.command);
      should(ledger().sessions.s1?.stoppedJobs).be.undefined();
    });

    it('should hold for the jobs, and look again later, when they could not be stopped at all', async () => {
      const { recorded, ledger, sweep } = stubborn({
        stop: () => {
          throw new Error('its runner cannot end a single process');
        },
      });
      await sweep(NOW, config());

      const over = await sweep(at(5), config());

      should(over.actions[0]?.detail).containEql('could not be stopped: its runner cannot end a single process');
      should(recorded.moves).deepEqual([]);
      should(recorded.notices).deepEqual([]);
      should(ledger().sessions.s1?.stoppedJobs).be.undefined();
    });

    it('should still tell the ferret, with the next move, of jobs it stopped for a move that was then refused', async () => {
      let attempts = 0;
      const { recorded, ledger, sweep } = stubborn({
        move: () => {
          attempts += 1;
          if (attempts === 1)
            throw new MovePreflightRefusal({ code: 'unusable', reason: 'its documents cannot be read' });
        },
      });
      await sweep(NOW, config());
      await sweep(at(5), config());
      should(recorded.moves).deepEqual([]);
      should(ledger().sessions.s1?.stoppedJobs).deepEqual([{ pid: 4242, command: job.command }]);

      await sweep(at(30), config());

      should(recorded.stoppedFor).have.length(1);
      should(String(recorded.moves[0]?.note)).containEql('fy job run --name bun');
      should(ledger().sessions.s1?.stoppedJobs).be.undefined();
    });

    it('should not forget the jobs it owes the ferret when the reset is read as another minute meanwhile', async () => {
      const { recorded, ledger, sweepAt } = stubborn({
        move: () => {
          throw new MovePreflightRefusal({ code: 'unusable', reason: 'its documents cannot be read' });
        },
      });
      await sweepAt(at(60));
      await sweepAt(at(60), at(5));

      await sweepAt(at(61), at(6));
      should(ledger().sessions.s1?.stoppedJobs).have.length(1);
      await sweepAt(at(61), at(62));

      should(recorded.resumeNotes).have.length(1);
      should(recorded.resumeNotes[0]).containEql('fy job run --name bun');
    });

    it('should tell the ferret when it goes on at the reset instead, and only once', async () => {
      const { recorded, ledger, sweepAt } = stubborn({
        move: () => {
          throw new MovePreflightRefusal({ code: 'unusable', reason: 'its documents cannot be read' });
        },
      });
      await sweepAt(at(60));
      await sweepAt(at(60), at(5));
      should(ledger().sessions.s1?.stoppedJobs).have.length(1);

      await sweepAt(at(60), at(61));
      await sweepAt(at(60), at(62));

      should(recorded.resumeNotes).have.length(1);
      should(recorded.resumeNotes[0]).containEql('the move did not happen').and.containEql('fy job run --name bun');
      should(ledger().sessions.s1?.stoppedJobs).be.undefined();
    });
  });

  it('should not wait when its jobs could not be read, and not wait for jobs that are not there', async () => {
    const { recorded, sweep } = subject({
      facts: async () => allowedFacts,
      jobs: () => {
        throw new Error('the pane could not be read');
      },
    });
    await sweep(NOW, config());
    should(recorded.moves).have.length(1);
  });
});

describe('"No other login is set up" is said only when it is true (counted by family)', () => {
  /** What each notice said was looked at: `none` is the sentence "No other login is set up.", `undefined` says nothing. */
  const looked = async (runtimes: ReturnType<typeof runtime>[]): Promise<(string | undefined)[]> => {
    const said: (string | undefined)[] = [];
    await subject({
      facts: async () =>
        facts({
          runtimes,
          credentials: runtimes.map(each => credential(`${each.name}-login`)),
          tools: [tool('claude', true)],
        }),
      looked: said,
    }).sweep();
    return said;
  };

  it('says nothing when a real home calls the program claude-code and two other logins are free', async () => {
    // A real home lists its logins as `claude-code`; the ferret's own record says `claude`: the same family, so two logins ARE set up.
    const said = await looked([
      runtime('claude-a', { harness: 'claude-code' as never }),
      runtime('claude-b', { harness: 'claude-code' as never }),
      runtime('claude-c', { harness: 'claude-code' as never }),
    ]);
    should(said).eql([undefined]);
  });

  it('says it when the ferret’s own login is the only one of its program, even beside another program', async () => {
    should(await looked([runtime('claude-a', { harness: 'claude-code' as never })])).eql(['none']);
    should(await looked([runtime('claude-a'), runtime('codex-a', { harness: 'codex' })])).eql(['none']);
    should(await looked([runtime('claude-a')])).eql(['none']);
  });
});

describe('what one look may move and ask, however many ferrets stand at a limit', () => {
  const IDS = Array.from({ length: 12 }, (_, index) => `f${String(index + 1)}`);
  const marked = (id: string, usedPercent?: number) =>
    credential(`${id}-login`, {
      allowAutoMove: true,
      ...(usedPercent === undefined ? {} : { usage: { fiveHour: { usedPercent }, weekly: {} } }),
    });

  /** Twelve ferrets of one full login, two free logins that both carry the owner's mark and fill as ferrets arrive. */
  function herd(marks: boolean) {
    const holder: { rig?: ReturnType<typeof subject> } = {};
    const onLogin = (wrapper: string) => IDS.filter(id => holder.rig?.recorded.agents.get(id) === wrapper).length;
    const rig = subject({
      // The owner is asked once PER FERRET here (the default rig keys an approval by the login alone, which would hide the herd).
      approvals: sessionId => {
        const row = holder.rig?.recorded.proposed.find(proposal => proposal.sessionId === sessionId);
        const at = holder.rig?.ledger().sessions[sessionId]?.proposed?.at ?? new Date(NOW).toISOString();
        return row === undefined
          ? { open: 0, rejected: false }
          : {
              open: 1,
              rejected: false,
              approval: { askId: `A-${sessionId}`, at, from: row.from, trigger: row.trigger },
            };
      },
      facts: async () =>
        facts({
          runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
          credentials: marks
            ? [
                marked('claude-a'),
                marked('claude-b', 40 + 5 * onLogin('claude-b-wrapper')),
                marked('claude-c', 40 + 5 * onLogin('claude-c-wrapper')),
              ]
            : [
                credential('claude-a-login'),
                credential('claude-b-login', { usage: { fiveHour: { usedPercent: 40 }, weekly: {} } }),
                credential('claude-c-login', { usage: { fiveHour: { usedPercent: 40 }, weekly: {} } }),
              ],
          tools: [tool('claude', true)],
        }),
    });
    holder.rig = rig;
    for (const id of IDS) rig.recorded.agents.set(id, 'claude-a-wrapper');
    const atLimit = (): readonly WardenSessionView[] =>
      IDS.filter(id => rig.recorded.agents.get(id) === 'claude-a-wrapper').map(id =>
        limited(id, 'rate_limited', 'claude-a-wrapper'),
      );
    return { ...rig, atLimit, onLogin };
  }

  it('should move at most three ferrets in one look and send them over BOTH free logins, never all to the roomiest', async () => {
    const { sweep, atLimit, onLogin, recorded } = herd(true);
    await sweep(NOW, config({ maxMovesPerHour: 1 }), atLimit());
    should(recorded.moves).have.length(3);
    should(onLogin('claude-b-wrapper')).be.above(0);
    should(onLogin('claude-c-wrapper')).be.above(0);
  });

  it('should have moved all twelve after four looks, and never more than three in one', async () => {
    const { sweep, atLimit, onLogin, recorded } = herd(true);
    for (let look = 1; look <= 4; look += 1) {
      const before = recorded.moves.length;
      await sweep(NOW, config({ maxMovesPerHour: 1 }), atLimit());
      should(recorded.moves.length - before).be.belowOrEqual(3);
    }
    should(recorded.moves).have.length(12);
    should(onLogin('claude-b-wrapper') + onLogin('claude-c-wrapper')).equal(12);
    should(Math.abs(onLogin('claude-b-wrapper') - onLogin('claude-c-wrapper'))).be.belowOrEqual(4);
  });

  it('should ask the owner ONE question for twelve ferrets of one login that is not marked, then none in later looks', async () => {
    const { sweep, atLimit, recorded } = herd(false);
    await sweep(NOW, config(), atLimit());
    should(recorded.proposed).have.length(1);
    await sweep(NOW, config(), atLimit());
    await sweep(NOW, config(), atLimit());
    should(recorded.proposed).have.length(1);
    should(recorded.moves).have.length(0);
  });

  it('should leave a limit whose reset has already passed to be resumed: it is never moved and never asked about', async () => {
    const { sweep, recorded } = herd(true);
    await sweep(NOW, config(), [limited('f1', 'rate_limited', 'claude-a-wrapper', NOW - HOUR)]);
    should(recorded.moves).have.length(0);
    should(recorded.proposed).have.length(0);
  });
});

describe('a ferret Ferrets will not move to another account (unresumable: nothing changed)', () => {
  it('should hold it where it is, tell the lead once, try no second login and not try again in the window', async () => {
    const tried: string[] = [];
    const holder: { rig?: ReturnType<typeof subject> } = {};
    const marked = (id: string, usedPercent?: number) =>
      credential(`${id}-login`, {
        allowAutoMove: true,
        ...(usedPercent === undefined ? {} : { usage: { fiveHour: { usedPercent }, weekly: {} } }),
      });
    const rig = subject({
      facts: async () =>
        facts({
          runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
          credentials: [marked('claude-a'), marked('claude-b', 20), marked('claude-c', 20)],
          tools: [tool('claude', true)],
        }),
      move: () => {
        tried.push(holder.rig?.nextTarget() ?? '');
        throw new MovePreflightRefusal({
          code: 'unresumable',
          reason:
            'this conversation ran a subagent whose separate transcript cannot be copied to the other Claude account',
        });
      },
    });
    holder.rig = rig;
    await rig.sweep(NOW);
    await rig.sweep(NOW + MINUTE);
    await rig.sweep(NOW + 2 * MINUTE);
    // One try, on one login: the second login is never tried, and the window's later looks try nothing.
    should(tried).have.length(1);
    should(rig.recorded.moves).have.length(0);
    should(rig.recorded.agents.get('s1')).equal('claude-a-wrapper');
    // Said once to the lead, with the refusal's own words.
    should(rig.recorded.leads).have.length(1);
    should(JSON.stringify(rig.recorded.leads[0]?.cause)).containEql('subagent');
  });
});

describe('the ferrets that wait behind one question, and the placed counts a look hands on', () => {
  const IDS = Array.from({ length: 12 }, (_, index) => `f${String(index + 1)}`);

  it('should tell each waiting ferret’s lead ONE line per limit, and ask the owner once', async () => {
    const holder: { rig?: ReturnType<typeof subject> } = {};
    const rig = subject({
      approvals: sessionId => {
        const row = holder.rig?.recorded.proposed.find(proposal => proposal.sessionId === sessionId);
        const at = holder.rig?.ledger().sessions[sessionId]?.proposed?.at ?? new Date(NOW).toISOString();
        return row === undefined
          ? { open: 0, rejected: false }
          : {
              open: 1,
              rejected: false,
              approval: { askId: `A-${sessionId}`, at, from: row.from, trigger: row.trigger },
            };
      },
    });
    holder.rig = rig;
    for (const id of IDS) rig.recorded.agents.set(id, 'claude-a-wrapper');
    const fleet = IDS.map(id => limited(id, 'rate_limited', 'claude-a-wrapper'));
    await rig.sweep(NOW, config(), fleet);
    should(rig.recorded.proposed).have.length(1);
    const keys = () => new Set(rig.recorded.leads.map(lead => lead.causeKey).filter(key => key.includes(':waits:')));
    should(keys().size).equal(11);
    for (const lead of rig.recorded.leads.filter(each => each.causeKey.includes(':waits:')))
      should(JSON.stringify(lead.cause)).containEql('has a question about');
    await rig.sweep(NOW + MINUTE, config(), fleet);
    await rig.sweep(NOW + 2 * MINUTE, config(), fleet);
    should(rig.recorded.proposed).have.length(1);
    // Later looks hand the lead the SAME eleven keys: its own dedupe makes them one line each, never twice.
    should(keys().size).equal(11);
  });

  it('should keep the ferrets sent to a login in mind for ten minutes, so the next look does not pile onto the same one', async () => {
    const holder: { rig?: ReturnType<typeof subject> } = {};
    const marked = (id: string) => credential(`${id}-login`, { allowAutoMove: true });
    const full = (id: string) =>
      credential(`${id}-login`, { allowAutoMove: true, usage: { fiveHour: { usedPercent: 20 }, weekly: {} } });
    const rig = subject({
      facts: async () =>
        facts({
          runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
          credentials: [marked('claude-a'), full('claude-b'), full('claude-c')],
          tools: [tool('claude', true)],
        }),
    });
    holder.rig = rig;
    for (const id of IDS) rig.recorded.agents.set(id, 'claude-a-wrapper');
    const atLimit = () =>
      IDS.filter(id => rig.recorded.agents.get(id) === 'claude-a-wrapper').map(id =>
        limited(id, 'rate_limited', 'claude-a-wrapper'),
      );
    const onLogin = (wrapper: string) => IDS.filter(id => rig.recorded.agents.get(id) === wrapper).length;
    // Two looks a minute apart, and the logins' own numbers do not move yet: six ferrets are split evenly, not four and two.
    await rig.sweep(NOW, config({ maxMovesPerHour: 1 }), atLimit());
    await rig.sweep(NOW + MINUTE, config({ maxMovesPerHour: 1 }), atLimit());
    should(onLogin('claude-b-wrapper')).equal(3);
    should(onLogin('claude-c-wrapper')).equal(3);
  });
});

describe('the fresh number a move to a marked login is judged on', () => {
  const marked = (name: string, at: Date, host = false) =>
    credential(`${name}-login`, {
      allowAutoMove: true,
      ...(host ? { store: 'host' } : {}),
      usage: { at: at.toISOString(), fiveHour: { usedPercent: 10 }, weekly: {} },
    });
  const world = (at: Date) =>
    facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
      credentials: [marked('claude-a', new Date(NOW - 5_000)), marked('claude-b', at), marked('claude-c', at, true)],
      tools: [tool('claude', true)],
      now: new Date(NOW).toISOString(),
    });

  it("should ask Logins ONCE per look for the old number of a marked, own-store login, never the terminal's own, then move on the fresh one", async () => {
    let fresh = false;
    const asked: (readonly string[])[] = [];
    const rig = subject({
      facts: async () => world(fresh ? new Date(NOW - 5_000) : new Date(NOW - 5 * MINUTE)),
      refresh: ids => {
        asked.push(ids);
        fresh = true;
      },
    });
    for (const id of ['f1', 'f2', 'f3']) rig.recorded.agents.set(id, 'claude-a-wrapper');
    await rig.sweep(NOW, config(), [
      limited('f1', 'rate_limited', 'claude-a-wrapper'),
      limited('f2', 'rate_limited', 'claude-a-wrapper'),
      limited('f3', 'rate_limited', 'claude-a-wrapper'),
    ]);
    should(asked).have.length(1);
    should(asked[0]).containEql('claude-b-login');
    should(asked[0]).not.containEql('claude-c-login');
    should(rig.recorded.moves.length).be.above(0);
    should(rig.recorded.journal).containEql('fleet.warden_move_number_read');
  });

  it('should ask at most three times in two hours at a limit when no marked login ever has room, and write three journal lines', async () => {
    const asked: (readonly string[])[] = [];
    const rig = subject({ facts: async () => world(new Date(NOW - 5 * MINUTE)), refresh: ids => void asked.push(ids) });
    rig.recorded.agents.set('f1', 'claude-a-wrapper');
    for (let look = 0; look <= 480; look += 1)
      await rig.sweep(NOW + look * 15_000, config(), [limited('f1', 'rate_limited', 'claude-a-wrapper')]);
    should(asked.length).be.belowOrEqual(3);
    should(asked.length).be.aboveOrEqual(1);
    should(rig.recorded.journal.filter(kind => kind === 'fleet.warden_move_number_read')).have.length(asked.length);
  });

  it('should go on after the bound when a login reads too slowly: no number, nobody kept waiting, and the move goes by itself', async () => {
    const rig = subject({
      facts: async () => world(new Date(NOW - 5 * MINUTE)),
      refresh: async () => await new Promise<void>(() => undefined),
      expireAsk: true,
    });
    rig.recorded.agents.set('f1', 'claude-a-wrapper');
    await rig.sweep(NOW, config(), [limited('f1', 'rate_limited', 'claude-a-wrapper')]);
    should(rig.recorded.proposed).have.length(0);
    should(rig.recorded.moves).have.length(1);
  });

  /** Two marked free logins whose numbers are read at `readAt`, judged at `now`; `used` and `resetsAt` are what they say. */
  const aging = (now: number, readAt: number, used: number, resetsAt?: number) =>
    facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
      credentials: [
        marked('claude-a', new Date(now - 5_000)),
        ...['claude-b', 'claude-c'].map(name =>
          credential(`${name}-login`, {
            allowAutoMove: true,
            usage: {
              at: new Date(readAt).toISOString(),
              fiveHour: {
                usedPercent: used,
                ...(resetsAt === undefined ? {} : { resetsAt: new Date(resetsAt).toISOString() }),
              },
              weekly: {},
            },
          }),
        ),
      ],
      tools: [tool('claude', true)],
      now: new Date(now).toISOString(),
    });

  it('should move eight ferrets between two marked logins with no question although the ask is paused for a minute', async () => {
    let t = NOW;
    let readAt = NOW - 5 * MINUTE;
    const rig = subject({
      facts: async () => aging(t, readAt, 10),
      refresh: () => {
        readAt = t;
      },
    });
    const ids = Array.from({ length: 8 }, (_, index) => `f${String(index + 1)}`);
    for (const id of ids) rig.recorded.agents.set(id, 'claude-a-wrapper');
    for (const seconds of [0, 15, 30, 45, 60, 75]) {
      t = NOW + seconds * 1000;
      const waiting = ids.filter(id => rig.recorded.agents.get(id) === 'claude-a-wrapper');
      await rig.sweep(
        t,
        config(),
        waiting.map(id => limited(id, 'rate_limited', 'claude-a-wrapper')),
      );
    }
    should(rig.recorded.moves).have.length(8);
    should(rig.recorded.proposed).have.length(0);
  });

  it('should keep the refreshed numbers for the whole look, also with the ended-login trigger on: three marked ferrets, an old number = three moves, no question', async () => {
    let t = NOW;
    let readAt = NOW - 5 * MINUTE;
    const rig = subject({
      facts: async () => aging(t, readAt, 10),
      refresh: () => {
        readAt = t;
      },
    });
    for (const id of ['f1', 'f2', 'f3']) rig.recorded.agents.set(id, 'claude-a-wrapper');
    t = NOW;
    await rig.sweep(
      t,
      config({ when: ['rate_limited', 'login_ended'] }),
      ['f1', 'f2', 'f3'].map(id => limited(id, 'rate_limited', 'claude-a-wrapper')),
    );
    should(rig.recorded.moves).have.length(3);
    should(rig.recorded.proposed).have.length(0);
  });

  it('should spread two looks over two equal logins, also with the ended-login trigger on: A then B', async () => {
    const rig = subject({ facts: async () => aging(NOW, NOW - 5_000, 10) });
    for (const id of ['f1', 'f2']) rig.recorded.agents.set(id, 'claude-a-wrapper');
    const both = config({ when: ['rate_limited', 'login_ended'] });
    await rig.sweep(NOW, both, [limited('f1', 'rate_limited', 'claude-a-wrapper')]);
    await rig.sweep(NOW + 15_000, both, [limited('f2', 'rate_limited', 'claude-a-wrapper')]);
    const targets = rig.recorded.moves.map(move => String((move as { agent?: unknown }).agent));
    should(rig.recorded.moves).have.length(2);
    should(new Set(targets).size).equal(2);
    should(rig.recorded.proposed).have.length(0);
  });

  it('should move by itself, and ask nobody, when the ask for numbers brings none, also while the ask is paused for the hour', async () => {
    const t = NOW;
    // The ask answers nothing: the numbers stay old. A marked login whose number could not be had counts as usable until it says it is full,
    // so the first ferret goes with no question, and the next one, in the hour the ask is paused, goes too.
    const rig = subject({
      facts: async () => aging(t, NOW - 5 * MINUTE, 10),
      refresh: () => undefined,
      approvals: () => ({ open: 0, rejected: false }),
    });
    for (const id of ['f1', 'f2']) rig.recorded.agents.set(id, 'claude-a-wrapper');
    await rig.sweep(NOW, config(), [limited('f1', 'rate_limited', 'claude-a-wrapper')]);
    should(rig.recorded.proposed).have.length(0);
    should(rig.recorded.moves).have.length(1);
    await rig.sweep(NOW + 70_000, config(), [limited('f2', 'rate_limited', 'claude-a-wrapper')]);
    should(rig.recorded.proposed).have.length(0);
    should(rig.recorded.moves).have.length(2);
  });

  it('should move three ferrets onto the marked login that has a fresh number while the other marked login never answers, with no question', async () => {
    const fresh = new Date(NOW).toISOString();
    const stale = new Date(NOW - 5 * MINUTE).toISOString();
    const world = facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
      credentials: [
        credential('claude-a-login', { allowAutoMove: true }),
        // X: a fresh number and room. Y: its read fails, so its number stays old (and shows MORE room).
        credential('claude-b-login', {
          allowAutoMove: true,
          usage: { at: fresh, fiveHour: { usedPercent: 40 }, weekly: {} },
        }),
        credential('claude-c-login', {
          allowAutoMove: true,
          usage: { at: stale, fiveHour: { usedPercent: 5 }, weekly: {} },
        }),
      ],
      tools: [tool('claude', true)],
      now: fresh,
    });
    const rig = subject({ facts: async () => world, refresh: () => undefined });
    const names = ['f1', 'f2', 'f3'];
    for (const id of names) rig.recorded.agents.set(id, 'claude-a-wrapper');
    await rig.sweep(
      NOW,
      config(),
      names.map(id => limited(id, 'rate_limited', 'claude-a-wrapper')),
    );
    should(rig.recorded.proposed).have.length(0);
    should(rig.recorded.moves).have.length(3);
    should(names.map(id => rig.recorded.agents.get(id))).deepEqual([
      'claude-b-wrapper',
      'claude-b-wrapper',
      'claude-b-wrapper',
    ]);
  });

  it('should tell the lead ONE line at a full login, however the percentages and the ages change from look to look', async () => {
    let t = NOW;
    let used = 97;
    const rig = subject({ facts: async () => aging(t, NOW - 5 * MINUTE, used) });
    rig.recorded.agents.set('f1', 'claude-a-wrapper');
    const percents = [97, 98, 96, 97, 98];
    for (let look = 0; look < percents.length; look += 1) {
      t = NOW + look * 2 * MINUTE;
      used = percents[look] ?? 97;
      await rig.sweep(t, config(), [limited('f1', 'rate_limited', 'claude-a-wrapper')]);
    }
    should(new Set(rig.recorded.leads.map(lead => lead.causeKey))).have.property('size', 1);
    should(rig.recorded.moves).have.length(0);
  });

  it('should carry on with the numbers it had when the facts cannot be read again after the ask', async () => {
    let reads = 0;
    const rig = subject({
      facts: async () => {
        reads += 1;
        if (reads > 1) throw new Error('the facts are gone');
        return aging(NOW, NOW - 5 * MINUTE, 10);
      },
      refresh: () => undefined,
    });
    rig.recorded.agents.set('f1', 'claude-a-wrapper');
    await rig.sweep(NOW, config(), [limited('f1', 'rate_limited', 'claude-a-wrapper')]);
    should(rig.recorded.moves).have.length(0);
  });

  it('should tell a waiting ferret’s lead that the owner said No, when the owner refused a move off its login', async () => {
    const holder: { rig?: ReturnType<typeof subject>; refused: boolean } = { refused: false };
    const rig = subject({
      approvals: sessionId => {
        const row = holder.rig?.recorded.proposed.find(proposal => proposal.sessionId === sessionId);
        if (row === undefined) return { open: 0, rejected: false };
        const at = holder.rig?.ledger().sessions[sessionId]?.proposed?.at ?? new Date(NOW).toISOString();
        const stored = holder.rig?.ledger().sessions[sessionId]?.proposed;
        return {
          open: holder.refused ? 0 : 1,
          rejected: holder.refused,
          approval: {
            ...(stored ?? {}),
            askId: `A-${sessionId}`,
            at,
            from: row.from,
            trigger: row.trigger,
            ...(holder.refused ? { rejected: true as const, rejectedAt: at } : {}),
          },
        };
      },
    });
    holder.rig = rig;
    for (const id of ['f1', 'f2']) rig.recorded.agents.set(id, 'claude-a-wrapper');
    await rig.sweep(NOW, config(), [limited('f1', 'rate_limited', 'claude-a-wrapper')]);
    should(rig.recorded.proposed).have.length(1);
    holder.refused = true;
    // The owner's No is read for the ferret it was asked about, then another ferret of the login waits behind it.
    await rig.sweep(NOW + MINUTE, config(), [limited('f1', 'rate_limited', 'claude-a-wrapper')]);
    await rig.sweep(NOW + 2 * MINUTE, config(), [
      limited('f1', 'rate_limited', 'claude-a-wrapper'),
      limited('f2', 'rate_limited', 'claude-a-wrapper'),
    ]);
    should(JSON.stringify(rig.recorded.leads.map(lead => lead.cause))).containEql('said No to moving a ferret off');
  });

  it('should ask no question in two hours at a limit when the numbers said none has room, and ask at most three times', async () => {
    let t = NOW;
    let readAt = NOW - 5 * MINUTE;
    let asked = 0;
    const rig = subject({
      facts: async () => aging(t, readAt, readAt === NOW - 5 * MINUTE ? 10 : 98),
      refresh: () => {
        asked += 1;
        readAt = t;
      },
    });
    rig.recorded.agents.set('f1', 'claude-a-wrapper');
    for (let look = 0; look <= 480; look += 1) {
      t = NOW + look * 15_000;
      await rig.sweep(t, config(), [limited('f1', 'rate_limited', 'claude-a-wrapper')]);
    }
    should(asked).be.belowOrEqual(3);
    should(rig.recorded.moves).have.length(0);
    should(rig.recorded.proposed).have.length(0);
  });

  it('should take a read nobody made for no try: nothing is written of it, and the next minute asks again and moves', async () => {
    let t = NOW;
    let readAt = NOW - 5 * MINUTE;
    let asked = 0;
    const rig = subject({
      // The kept number says 98 percent used; the maker would say 10.
      facts: async () => aging(t, readAt, readAt === NOW - 5 * MINUTE ? 98 : 10),
      refresh: ids => {
        asked += 1;
        if (asked === 1) return ids;
        readAt = t;
        return [];
      },
    });
    rig.recorded.agents.set('f1', 'claude-a-wrapper');
    await rig.sweep(t, config(), [limited('f1', 'rate_limited', 'claude-a-wrapper')]);
    should(rig.recorded.journal).not.containEql('fleet.warden_move_number_read');
    should(rig.recorded.proposed).have.length(0);
    t = NOW + MINUTE;
    await rig.sweep(t, config(), [limited('f1', 'rate_limited', 'claude-a-wrapper')]);
    should(asked).equal(2);
    should(rig.recorded.moves).have.length(1);
    should(rig.recorded.proposed).have.length(0);
  });

  it('should write no hour for an ask that did not answer in time: the next minute asks again and moves', async () => {
    let t = NOW;
    let readAt = NOW - 5 * MINUTE;
    let asked = 0;
    const rig = subject({
      facts: async () => aging(t, readAt, readAt === NOW - 5 * MINUTE ? 98 : 10),
      expireAsk: () => asked === 1,
      refresh: async () => {
        asked += 1;
        if (asked === 1) await new Promise<void>(() => undefined);
        readAt = t;
      },
    });
    rig.recorded.agents.set('f1', 'claude-a-wrapper');
    await rig.sweep(t, config(), [limited('f1', 'rate_limited', 'claude-a-wrapper')]);
    should(rig.recorded.moves).have.length(0);
    t = NOW + MINUTE;
    await rig.sweep(t, config(), [limited('f1', 'rate_limited', 'claude-a-wrapper')]);
    should(asked).equal(2);
    should(rig.recorded.moves).have.length(1);
    should(rig.recorded.proposed).have.length(0);
  });

  it('should tell the lead once over ten looks when the logins never answer in time, as when they answer that they are full', async () => {
    const told = async (slow: boolean) => {
      let t = NOW;
      const rig = subject({
        facts: async () => aging(t, NOW - 5 * MINUTE, 98),
        ...(slow
          ? { expireAsk: true, refresh: async () => await new Promise<void>(() => undefined) }
          : { refresh: () => undefined }),
      });
      rig.recorded.agents.set('f1', 'claude-a-wrapper');
      for (let look = 0; look < 10; look += 1) {
        t = NOW + look * MINUTE;
        await rig.sweep(t, config(), [limited('f1', 'rate_limited', 'claude-a-wrapper')]);
      }
      // The teller is asked at every look and writes ONE letter for one ferret, kind and cause key (lead-teller.ts).
      return [
        ...new Set(rig.recorded.leads.map(lead => leadReportKey(lead.sessionId, lead.cause.kind, lead.causeKey))),
      ];
    };
    const slow = await told(true);
    should(slow).have.length(1);
    should(slow).deepEqual(await told(false));
  });

  it('should ask again, and move, when the reset of a target has passed although the hour has not', async () => {
    let t = NOW;
    let readAt = NOW - 5 * MINUTE;
    let asked = 0;
    const resetsAt = NOW + 20 * MINUTE;
    const rig = subject({
      // Old, the number looks roomy; read fresh, it is full until the target's window resets, then roomy again.
      facts: async () => aging(t, readAt, readAt === NOW - 5 * MINUTE || t >= resetsAt ? 10 : 98, resetsAt),
      refresh: () => {
        asked += 1;
        readAt = t;
      },
    });
    rig.recorded.agents.set('f1', 'claude-a-wrapper');
    for (const minutes of [0, 5, 21]) {
      t = NOW + minutes * MINUTE;
      await rig.sweep(t, config(), [limited('f1', 'rate_limited', 'claude-a-wrapper')]);
    }
    should(asked).equal(2);
    should(rig.recorded.moves).have.length(1);
    should(rig.recorded.proposed).have.length(0);
  });

  it('should ask nothing when every number is already fresh', async () => {
    const asked: (readonly string[])[] = [];
    const rig = subject({ facts: async () => world(new Date(NOW - 5_000)), refresh: ids => void asked.push(ids) });
    rig.recorded.agents.set('f1', 'claude-a-wrapper');
    await rig.sweep(NOW, config(), [limited('f1', 'rate_limited', 'claude-a-wrapper')]);
    should(asked).deepEqual([]);
  });
});

describe('the No to a question at a full login is kept for the login and its limit, and the terminal’s own sign-in is no target of a question', () => {
  const RESET = NOW + 2 * HOUR;
  const rejectedRow = {
    at: new Date(NOW).toISOString(),
    askId: 'A1',
    from: 'claude-a-wrapper',
    trigger: 'rate_limited' as const,
    rejected: true as const,
    rejectedAt: new Date(NOW + 30_000).toISOString(),
    /** What Asks keeps of the question: the limit it was raised for (the reset in its episode). */
    raiseKey: proposalKey({
      sessionId: 'f1',
      from: 'claude-a-wrapper',
      to: 'claude-b-wrapper',
      trigger: 'rate_limited',
      episode: `r${String(NOW + 2 * HOUR)}`,
    }),
  };
  const says = async (id: string) =>
    id === 'f1' ? { open: 0, rejected: true, approval: rejectedRow } : { open: 0, rejected: false };
  const fleetOf = (...ids: string[]) => ids.map(id => limited(id, 'rate_limited', 'claude-a-wrapper', RESET));
  const marked = (name: string, ageMs: number) =>
    credential(`${name}-login`, {
      allowAutoMove: true,
      usage: { at: new Date(NOW - ageMs).toISOString(), fiveHour: { usedPercent: 10 }, weekly: {} },
    });
  const pair = (ageMs: number) =>
    facts({
      runtimes: [runtime('claude-a'), runtime('claude-b')],
      credentials: [marked('claude-a', 5_000), marked('claude-b', ageMs)],
      tools: [tool('claude', true)],
      now: new Date(NOW).toISOString(),
    });

  it('should say on a ferret\u2019s own Activity, once, why it stands behind the owner\u2019s No, though it has no lead', async () => {
    // Arrange: f1 is asked; the owner says No; f1 stops before a look read it
    const first = subject();
    for (const id of ['f1', 'f2']) first.recorded.agents.set(id, 'claude-a-wrapper');
    await first.sweep(NOW, config(), fleetOf('f1', 'f2'));
    const gone = subject({ ledger: first.recorded.ledger, approvals: says });
    for (const id of ['f2', 'f3']) gone.recorded.agents.set(id, 'claude-a-wrapper');

    // Act
    const look = await gone.sweep(NOW + MINUTE, config(), fleetOf('f2', 'f3'));
    const again = await gone.sweep(NOW + 2 * MINUTE, config(), fleetOf('f2', 'f3'));

    // Assert: one line each on f2 and f3 (they have no lead), none the second time
    const lines = (result: typeof look, id: string) => result.actions.filter(action => action.sessionId === id);
    should(lines(look, 'f2')).have.length(1);
    should(lines(look, 'f2')[0]?.detail).match(/Waits where it is.*said No/);
    should(lines(look, 'f3')).have.length(1);
    should(lines(again, 'f2')).deepEqual([]);
  });

  it('should put no ferret on the owner\u2019s list of ferrets that could not switch, once the owner said No and two more ferrets run into it', async () => {
    // Arrange: f1 is asked (a ferret without a lead), the owner says No, the look reads it; f2 and f3 then run into the same limit
    const first = subject();
    first.recorded.agents.set('f1', 'claude-a-wrapper');
    await first.sweep(NOW, config(), fleetOf('f1'));
    const said = subject({ ledger: first.recorded.ledger, approvals: says });
    said.recorded.agents.set('f1', 'claude-a-wrapper');
    await said.sweep(NOW + MINUTE, config(), fleetOf('f1'));

    // Act
    const more = subject({ ledger: said.recorded.ledger, approvals: says });
    for (const id of ['f1', 'f2', 'f3']) more.recorded.agents.set(id, 'claude-a-wrapper');
    await more.sweep(NOW + 2 * MINUTE, config(), fleetOf('f1', 'f2', 'f3'));
    await more.sweep(NOW + 3 * MINUTE, config(), fleetOf('f1', 'f2', 'f3'));

    // Assert: nobody is asked, nothing moves, and the owner's list holds none of them
    should(more.recorded.proposed).deepEqual([]);
    should(more.recorded.moves).deepEqual([]);
    should(more.recorded.notices).deepEqual([]);
  });

  it('should keep the No when the ferret it was asked about stops BEFORE the first look has read it', async () => {
    // Arrange: f1 is asked; the owner says No; f1 stops, and the very next look finds only f2 and f3 at the same limit
    const first = subject();
    for (const id of ['f1', 'f2']) first.recorded.agents.set(id, 'claude-a-wrapper');
    await first.sweep(NOW, config(), fleetOf('f1', 'f2'));

    // Act: no look has seen the No while f1 stood there
    const gone = subject({ ledger: first.recorded.ledger, approvals: says });
    for (const id of ['f2', 'f3']) gone.recorded.agents.set(id, 'claude-a-wrapper');
    await gone.sweep(NOW + MINUTE, config(), fleetOf('f2', 'f3'));

    // Assert: nobody is asked about the SAME limit again
    should(first.recorded.proposed.map(each => each.sessionId)).deepEqual(['f1']);
    should(gone.recorded.proposed).deepEqual([]);
    should(gone.recorded.moves).deepEqual([]);
  });

  it('should ask nothing again for the login and its limit after the ferret it was asked about is gone', async () => {
    // Arrange: f1 is asked, the owner says No
    const first = subject();
    for (const id of ['f1', 'f2']) first.recorded.agents.set(id, 'claude-a-wrapper');
    await first.sweep(NOW, config(), fleetOf('f1', 'f2'));
    const said = subject({ ledger: first.recorded.ledger, approvals: says });
    for (const id of ['f1', 'f2']) said.recorded.agents.set(id, 'claude-a-wrapper');
    await said.sweep(NOW + MINUTE, config(), fleetOf('f1', 'f2'));

    // Act: f1 has stopped; f2 and f3 still stand at the same limit
    const gone = subject({ ledger: said.recorded.ledger, approvals: async () => ({ open: 0, rejected: false }) });
    for (const id of ['f2', 'f3']) gone.recorded.agents.set(id, 'claude-a-wrapper');
    await gone.sweep(NOW + 2 * MINUTE, config(), fleetOf('f2', 'f3'));

    // Assert
    should(first.recorded.proposed).have.length(1);
    should(gone.recorded.proposed).deepEqual([]);
    should(gone.recorded.moves).deepEqual([]);
  });

  it('should move nothing between two marked logins after a No, though a number that is there would now allow it', async () => {
    // Arrange: the target's number is old, so the pair is a question; the owner says No
    const old = subject({ facts: async () => pair(5 * MINUTE) });
    for (const id of ['f1', 'f2']) old.recorded.agents.set(id, 'claude-a-wrapper');
    await old.sweep(NOW, config(), fleetOf('f1', 'f2'));
    const said = subject({ facts: async () => pair(5 * MINUTE), ledger: old.recorded.ledger, approvals: says });
    for (const id of ['f1', 'f2']) said.recorded.agents.set(id, 'claude-a-wrapper');
    await said.sweep(NOW + MINUTE, config(), fleetOf('f1', 'f2'));

    // Act: a minute later the number is there
    const fresh = subject({
      facts: async () => pair(5_000),
      ledger: said.recorded.ledger,
      approvals: async () => ({ open: 0, rejected: false }),
    });
    for (const id of ['f1', 'f2']) fresh.recorded.agents.set(id, 'claude-a-wrapper');
    await fresh.sweep(NOW + 2 * MINUTE, config(), fleetOf('f1', 'f2'));

    // Assert
    should(old.recorded.proposed).have.length(1);
    should(fresh.recorded.moves).deepEqual([]);
    should(fresh.recorded.proposed).deepEqual([]);
  });

  it('should ask a new question for a LATER limit of the same login after a No', async () => {
    // Arrange
    const first = subject();
    first.recorded.agents.set('f1', 'claude-a-wrapper');
    await first.sweep(NOW, config(), fleetOf('f1'));
    const said = subject({ ledger: first.recorded.ledger, approvals: says });
    said.recorded.agents.set('f1', 'claude-a-wrapper');
    await said.sweep(NOW + MINUTE, config(), fleetOf('f1'));

    // Act: the limit reset and a new one began (another reset time)
    const later = subject({ ledger: said.recorded.ledger, approvals: async () => ({ open: 0, rejected: false }) });
    later.recorded.agents.set('f2', 'claude-a-wrapper');
    await later.sweep(NOW + 3 * HOUR, config(), [limited('f2', 'rate_limited', 'claude-a-wrapper', NOW + 8 * HOUR)]);

    // Assert
    should(later.recorded.proposed.map(each => each.episode)).containEql(`r${String(NOW + 8 * HOUR)}-soft`);
  });

  it('should NOT hold a later limit of the same login behind a No that was given for an earlier one, while the ferret that was asked still stands there', async () => {
    // Arrange: f1 is asked at the limit that resets at RESET and the owner says No
    const first = subject();
    first.recorded.agents.set('f1', 'claude-a-wrapper');
    await first.sweep(NOW, config(), fleetOf('f1'));
    const said = subject({ ledger: first.recorded.ledger, approvals: says });
    said.recorded.agents.set('f1', 'claude-a-wrapper');
    await said.sweep(NOW + MINUTE, config(), fleetOf('f1'));

    // Act: days later the login is full again (another reset); f1 still sits on it, and so does f2
    const later = subject({ ledger: said.recorded.ledger, approvals: says });
    for (const id of ['f1', 'f2']) later.recorded.agents.set(id, 'claude-a-wrapper');
    const again = [NOW + 8 * HOUR].flatMap(reset =>
      ['f1', 'f2'].map(id => limited(id, 'rate_limited', 'claude-a-wrapper', reset)),
    );
    await later.sweep(NOW + 3 * HOUR, config(), again);

    // Assert: f2 is asked about the new limit; no No was written for it
    should(later.recorded.proposed.map(each => `${each.sessionId}:${each.episode}`)).containEql(
      `f2:r${String(NOW + 8 * HOUR)}-soft`,
    );
    should(Object.keys((later.recorded.ledger as AutoMoveMemory).loginNo ?? {})).not.containEql(
      `claude-a-wrapper|r${String(NOW + 8 * HOUR)}`,
    );
  });

  it('should write no No for the login when the row the No came from names no limit', async () => {
    // Arrange: Asks reports a No without a raise key; the first look asked f1 and f2 shares its login
    const first = subject();
    for (const id of ['f1', 'f2']) first.recorded.agents.set(id, 'claude-a-wrapper');
    await first.sweep(NOW, config(), fleetOf('f1', 'f2'));
    const { raiseKey: _none, ...keyless } = rejectedRow;
    const said = subject({
      ledger: first.recorded.ledger,
      approvals: async (id: string) =>
        id === 'f1' ? { open: 0, rejected: true, approval: keyless } : { open: 0, rejected: false },
    });
    for (const id of ['f1', 'f2']) said.recorded.agents.set(id, 'claude-a-wrapper');

    // Act
    await said.sweep(NOW + MINUTE, config(), fleetOf('f1', 'f2'));

    // Assert
    should((said.recorded.ledger as AutoMoveMemory).loginNo).be.undefined();
  });

  it('should go on when Asks cannot be read at a look, and ask nothing it did not ask before', async () => {
    // Arrange
    const first = subject();
    first.recorded.agents.set('f1', 'claude-a-wrapper');
    await first.sweep(NOW, config(), fleetOf('f1'));

    // Act
    const unread = subject({
      ledger: first.recorded.ledger,
      approvals: async () => {
        throw new Error('asks unreadable');
      },
    });
    unread.recorded.agents.set('f1', 'claude-a-wrapper');
    await unread.sweep(NOW + MINUTE, config(), fleetOf('f1'));

    // Assert
    should((unread.recorded.ledger as AutoMoveMemory | undefined)?.loginNo).be.undefined();
    should(unread.recorded.moves).deepEqual([]);
  });

  it('should leave the terminal’s own sign-in out of the question: no question, ONE line to the lead that no login could take it', async () => {
    // Arrange: the only other login is the terminal's own
    const hostOnly = facts({
      runtimes: [runtime('claude-a'), runtime('claude-h')],
      credentials: [
        credential('claude-a-login'),
        credential('claude-h-login', { store: 'host', usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
      ],
      tools: [tool('claude', true)],
    });
    const r = subject({ facts: async () => hostOnly });
    r.recorded.agents.set('f1', 'claude-a-wrapper');

    // Act
    await r.sweep(NOW, config(), fleetOf('f1'));
    await r.sweep(NOW + MINUTE, config(), fleetOf('f1'));

    // Assert
    should(r.recorded.proposed).deepEqual([]);
    should(r.recorded.moves).deepEqual([]);
    should(new Set(r.recorded.leads.map(lead => lead.causeKey)).size).equal(1);
    should(JSON.stringify(r.recorded.leads[0]?.cause)).containEql('no_login');
  });

  it('should go to a marked login by itself the moment it has room, though the terminal’s own sign-in is also there', async () => {
    // Arrange: the terminal's own sign-in and a marked login with a fresh number; the ferret's own login is marked too
    const both = facts({
      now: new Date(NOW).toISOString(),
      runtimes: [runtime('claude-a'), runtime('claude-h'), runtime('claude-b')],
      credentials: [
        credential('claude-a-login', { allowAutoMove: true }),
        credential('claude-h-login', {
          store: 'host',
          allowAutoMove: true,
          usage: { fiveHour: { usedPercent: 5 }, weekly: {} },
        }),
        credential('claude-b-login', { allowAutoMove: true, usage: { fiveHour: { usedPercent: 40 }, weekly: {} } }),
      ],
      tools: [tool('claude', true)],
    });
    const r = subject({ facts: async () => both });
    r.recorded.agents.set('f1', 'claude-a-wrapper');

    // Act
    await r.sweep(NOW, config(), fleetOf('f1'));

    // Assert: never the terminal's, however much room it shows
    should(r.recorded.proposed).deepEqual([]);
    should(r.recorded.moves.map(move => move.agent)).deepEqual(['claude-b-wrapper']);
  });

  it('should go by itself to an allowed login nobody has read yet, and ask nothing about a login the owner took out, whatever its number', async () => {
    // Arrange: the ferret's login is marked; one login is taken out (no mark) with a good number; the other is marked and was never read
    const both = facts({
      now: new Date(NOW).toISOString(),
      runtimes: [runtime('claude-a'), runtime('claude-out'), runtime('claude-b')],
      credentials: [
        credential('claude-a-login', { allowAutoMove: true }),
        credential('claude-out-login', { usage: { fiveHour: { usedPercent: 5 }, weekly: {} } }),
        credential('claude-b-login', { allowAutoMove: true, usage: { fiveHour: {}, weekly: {} } }),
      ],
      tools: [tool('claude', true)],
    });
    const r = subject({ facts: async () => both, refresh: () => undefined });
    r.recorded.agents.set('f1', 'claude-a-wrapper');

    // Act
    await r.sweep(NOW, config(), fleetOf('f1'));

    // Assert: it goes to the allowed login by itself and nobody is asked
    should(r.recorded.proposed).deepEqual([]);
    should(r.recorded.moves.map(move => move.agent)).deepEqual(['claude-b-wrapper']);
  });
});

describe('WardenAutoMoveService: the move is counted BEFORE it is made', () => {
  const countOf = (r: ReturnType<typeof subject>) => r.ledger().sessions.s1?.moves ?? [];

  it('should have the count on disk when the move starts, so a program that dies in that instant loses nothing', async () => {
    // Arrange: the count as the store holds it WHILE the move is being made
    let during: readonly string[] = [];
    const r: ReturnType<typeof subject> = subject({
      move: () => {
        during = countOf(r);
      },
    });
    await r.sweep();

    // Act
    await r.approve();

    // Assert
    should(during).deepEqual(['2026-11-01T12:00:00.000Z']);
    should(countOf(r)).deepEqual(['2026-11-01T12:00:00.000Z']);
  });

  it('should take the count out again when Ferrets answers with its own refusal, a failed relaunch included', async () => {
    for (const code of ['keep_changed', 'failed']) {
      // Arrange
      const r = subject({
        move: () => {
          throw new MovePreflightRefusal({ code, reason: 'it was not moved' });
        },
      });
      await r.sweep();

      // Act
      const outcome = await r.approve();

      // Assert
      should(outcome).have.property('refused');
      should(countOf(r)).deepEqual([]);
    }
  });

  it('should take the count out again when the internet was down at the call: nothing was stopped, started or sent', async () => {
    // Arrange
    const r = subject({
      move: () => {
        throw new OfflineRefusedError();
      },
    });
    await r.sweep();

    // Act
    await r.approve();

    // Assert
    should(countOf(r)).deepEqual([]);
  });

  it('should keep the count when the end is not known (a time-out or any error that is not Ferrets own answer)', async () => {
    for (const thrown of [new Error('the call timed out'), new TypeError('unexpected')]) {
      // Arrange
      const r = subject({
        move: () => {
          throw thrown;
        },
      });
      await r.sweep();

      // Act
      await r.approve();

      // Assert: counted, because something may have moved
      should(countOf(r)).deepEqual(['2026-11-01T12:00:00.000Z']);
    }
  });

  it('should take out exactly this one count from the ledger as it stands NOW, never write back a copy from before', async () => {
    // Arrange: while the move runs, another ferret's move is counted in the same ledger
    const r: ReturnType<typeof subject> = subject({
      move: () => {
        r.recorded.ledger = recordMove(r.ledger(), 's2', NOW);
        throw new MovePreflightRefusal({ code: 'unavailable', reason: 'not now' });
      },
    });
    await r.sweep();

    // Act
    await r.approve();

    // Assert: s1's own count is gone, s2's stays
    should(countOf(r)).deepEqual([]);
    should(r.ledger().sessions.s2?.moves).deepEqual(['2026-11-01T12:00:00.000Z']);
  });

  it('should leave the ledger alone when the count to take out is no longer there', async () => {
    // Arrange: the count vanished (a pruned or reset ledger) before the refusal came
    const r: ReturnType<typeof subject> = subject({
      move: () => {
        r.recorded.ledger = EMPTY_AUTO_MOVE_MEMORY;
        throw new MovePreflightRefusal({ code: 'unavailable', reason: 'not now' });
      },
    });
    await r.sweep();

    // Act
    await r.approve();

    // Assert
    should(countOf(r)).deepEqual([]);
  });
});

describe('the question at a full login says how many other ferrets wait behind it', () => {
  it('should tell the owner how many OTHER ferrets stand on the login, and say nothing for a ferret alone', () => {
    const proposal: MoveProposal = {
      sessionId: 's1',
      from: 'claude-a-wrapper',
      to: 'claude-b-wrapper',
      trigger: 'rate_limited',
      episode: 'r1',
    };
    const lineOf = (standing?: number) =>
      proposalWords(proposal, 'wren', 'it hit its limit', undefined, standing).details?.find(line =>
        line.includes('wait behind'),
      );

    should(lineOf(2)).equal('2 other ferrets stand on claude-a-wrapper too and wait behind this question.');
    should(lineOf(1)).equal('1 other ferret stands on claude-a-wrapper too and wait behind this question.');
    should(lineOf(0)).be.undefined();
    should(lineOf(undefined)).be.undefined();
  });

  it('should ask the one question with the number of the others, counted from the ferrets this look found at a limit', async () => {
    // Arrange: three ferrets at a limit on one login
    const r = subject();
    r.recorded.agents.set('s2', 'claude-a-wrapper');
    r.recorded.agents.set('s3', 'claude-a-wrapper');
    const fleet = [
      limited('s1', 'rate_limited', 'claude-a-wrapper'),
      limited('s2', 'rate_limited', 'claude-a-wrapper'),
      limited('s3', 'rate_limited', 'claude-a-wrapper'),
    ];

    // Act
    await r.sweep(NOW, config(), fleet);

    // Assert: ONE question, about the first, with the other two counted; and nothing stays counted for a later call outside a look
    should(r.recorded.proposed).have.length(1);
    should(r.recorded.standings).deepEqual([2]);
  });

  it('should ask with no others when the ferret stands alone at its limit', async () => {
    const r = subject();
    await r.sweep();
    should(r.recorded.standings).deepEqual([0]);
  });
});

/**
 * The owner's Yes that meets a running background job: it is taken, written to its own file BEFORE it is answered, and carried out by a
 * later look once the jobs are gone, with no second Yes. Fixed at 60 minutes from the click (never the Warden's own `waitMinutes`).
 */
describe('WardenAutoMoveService: the owner’s Yes that waits for background jobs', () => {
  const FROM = 'claude-a-wrapper';
  const TO = 'claude-b-wrapper';
  /** One ferret at its limit, a Yes at `NOW` that met a job (the wiring cannot stop jobs); the test ends the job by `end()`. */
  async function yesWithAJob(options: Parameters<typeof subject>[0] = {}, resetAt?: number) {
    let running: readonly AgentJob[] = [job];
    const r = subject({ waits: true, jobs: () => running, stopsJobs: false, ...options });
    await r.sweepAt(resetAt);
    const outcome = await r.approve();
    return {
      r,
      outcome,
      end: () => {
        running = [];
      },
      start: () => {
        running = [job];
      },
    };
  }

  it('should take the Yes, write the entry first and say in one sentence when it moves, and move nothing yet', async () => {
    // Arrange / Act
    const { r, outcome } = await yesWithAJob();

    // Assert
    should(outcome).equal('waiting');
    should(r.recorded.moves).deepEqual([]);
    should(r.recorded.waits.waits.s1).containEql({ at: NOW, askId: 'A1', from: FROM, to: TO, trigger: 'rate_limited' });
    should(r.recorded.waits.waits.s1?.episode).equal(EPISODE);
    should(r.recorded.actions.at(-1)?.detail).containEql(
      `It moves to ${TO} as soon as its background jobs end (at most 60 minutes)`,
    );
    should(r.recorded.actions.at(-1)?.detail).containEql('4242');
  });

  it('should refuse the click, and write no entry, when the entry cannot be written', async () => {
    // Arrange / Act
    const { r, outcome } = await yesWithAJob({ waits: { writesFail: true } });

    // Assert: the Yes is refused as ever, so its ask stays open
    should(outcome).have.property('refused');
    should(r.recorded.waits.waits).deepEqual({});
    should(r.recorded.moves).deepEqual([]);
  });

  it('should keep refusing the click at once when the file of waiting Yes is not wired', async () => {
    // Arrange / Act
    const { r, outcome } = await yesWithAJob({ waits: undefined });

    // Assert
    should((outcome as { refused: string }).refused).containEql('its background jobs are still running');
    should(r.recorded.waits.waits).deepEqual({});
  });

  it('should refuse a second click while the first still waits, and write one entry only', async () => {
    // Arrange
    const { r } = await yesWithAJob();

    // Act
    const again = await r.service.approve(
      { sessionId: 's1', from: FROM, to: TO, trigger: 'rate_limited', episode: EPISODE },
      config(),
      NOW + MINUTE,
      'A1',
    );

    // Assert: refused, and the first entry is as it was
    should(again).have.property('refused');
    should(Object.keys(r.recorded.waits.waits)).deepEqual(['s1']);
    should(r.recorded.waits.waits.s1?.at).equal(NOW);
  });

  it('should move it once when its jobs are gone, though its ask is CLOSED, and never twice', async () => {
    // Arrange
    const { r, end } = await yesWithAJob();
    end();

    // Act
    const first = await r.sweep(NOW + 5 * MINUTE);
    const second = await r.sweep(NOW + 6 * MINUTE);

    // Assert
    should(first.moved.has('s1')).be.true();
    should(r.recorded.moves).have.length(1);
    should(r.recorded.moves[0]).containEql({ sessionId: 's1', agent: TO });
    should(r.recorded.waits.waits).deepEqual({});
    should(second.moved.has('s1')).be.false();
    should(r.recorded.moves).have.length(1);
  });

  it('should keep waiting without a word while a job runs, however late a job starts, and the 60 minutes do not restart', async () => {
    // Arrange
    const { r, end, start } = await yesWithAJob();
    const rows = r.recorded.actions.length;
    const told = [r.recorded.leads.length, r.recorded.notices.length];

    // Act
    await r.sweep(NOW + 10 * MINUTE);
    end();
    start();
    await r.sweep(NOW + 30 * MINUTE);

    // Assert: still the same entry, no new question, no row, no word to the lead or the owner
    should(r.recorded.waits.waits.s1?.at).equal(NOW);
    should(r.recorded.moves).deepEqual([]);
    should(r.recorded.proposed).have.length(1);
    should(r.recorded.actions).have.length(rows);
    should([r.recorded.leads.length, r.recorded.notices.length]).deepEqual(told);
  });

  it('should wait 60 minutes from the click, whatever waitMinutes says, and then move when the jobs end', async () => {
    // Arrange: the Warden’s own patience is one minute
    const settings = config({ waitMinutes: 1 });
    const { r, end } = await yesWithAJob();
    await r.sweep(NOW + 59 * MINUTE, settings);
    end();

    // Act
    await r.sweep(NOW + 59 * MINUTE + 30_000, settings);

    // Assert
    should(r.recorded.moves).have.length(1);
  });

  it('should leave a waiting ferret alone for the ordinary sweep: no move, no question, no "no login has room"', async () => {
    // Arrange: a ferret that a sweep would otherwise ask about again, with every other login gone since the Yes
    let alone = false;
    const onlyA = facts({
      runtimes: [runtime('claude-a')],
      credentials: [credential('claude-a-login')],
      tools: [tool('claude', true)],
    });
    const { r } = await yesWithAJob({ facts: async () => (alone ? onlyA : fleetFacts) });
    alone = true;
    const told = [r.recorded.leads.length, r.recorded.notices.length];

    // Act
    await r.sweep(NOW + 2 * MINUTE);

    // Assert
    should(r.recorded.proposed).have.length(1);
    should(r.recorded.moves).deepEqual([]);
    should([r.recorded.leads.length, r.recorded.notices.length]).deepEqual(told);
  });

  it('should leave a waiting ferret alone for the inbox fix (relocate), and for a verdict’s move (failover)', async () => {
    // Arrange
    const { r } = await yesWithAJob();
    const proposals = r.recorded.proposed.length;

    // Act
    const relocated = await r.service.relocate(overBudget, config(), NOW + MINUTE);
    const failed = await r.service
      .failover({ sessionId: 's1', source: { agent: FROM, harness: 'claude' }, named: '' }, config(), NOW + MINUTE)
      .then(
        () => 'moved',
        (error: Error) => error.message,
      );

    // Assert
    should(relocated).deepEqual({ away: false });
    should(failed).containEql('you already said Yes');
    should(r.recorded.proposed).have.length(proposals);
    should(r.recorded.moves).deepEqual([]);
  });

  it('should leave a waiting ferret alone for the near-limit road, and move it once when its jobs are gone', async () => {
    // Arrange: the ferret is not at its limit, its login is at 96 percent; a question was asked while no job ran, a job started, the owner said Yes
    let running: readonly AgentJob[] = [];
    const nearFacts = facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
      credentials: [
        credential('claude-a-login', {
          usage: { fiveHour: { usedPercent: 96, resetsAt: new Date(NOW + 3 * HOUR).toISOString() }, weekly: {} },
        }),
        credential('claude-b-login', { usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
        credential('claude-c-login', { usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
      ],
      tools: [tool('claude', true)],
    });
    const quiet = [
      {
        config: { id: 's1', mode: 'auto', agent: FROM, harness: 'claude', model: 'exact-model' },
        state: { status: 'running', turnState: 'your-turn' },
        hasLiveMonitor: true,
      } as WardenSessionView,
    ];
    const r = subject({ waits: true, jobs: () => running, stopsJobs: false, facts: async () => nearFacts });
    await r.sweep(NOW, config(), quiet);
    running = [job];
    should(await r.approve()).equal('waiting');

    // Act
    await r.sweep(NOW + 2 * MINUTE, config(), quiet);
    running = [];
    await r.sweep(NOW + 4 * MINUTE, config(), quiet);
    await r.sweep(NOW + 5 * MINUTE, config(), quiet);

    // Assert: one question, one move
    should(r.recorded.proposed).have.length(1);
    should(r.recorded.moves).have.length(1);
  });

  it('should move nothing while the Warden is switched off, end the Yes by its time all the same, and move first thing when it is on again', async () => {
    // Arrange
    const off = { ...config(), enabled: false };
    const { r, end } = await yesWithAJob();
    end();

    // Act
    await r.sweep(NOW + 3 * MINUTE, off);
    const stillThere = r.recorded.waits.waits.s1;
    await r.sweep(NOW + 4 * MINUTE, config());

    // Assert
    should(stillThere?.at).equal(NOW);
    should(r.recorded.moves).have.length(1);
    const late = await yesWithAJob();
    await late.r.sweep(NOW + 61 * MINUTE, off);
    should(late.r.recorded.waits.waits).deepEqual({});
    should(late.r.recorded.moves).deepEqual([]);
  });

  it('should leave a waiting ferret alone when its login ended, and take the Yes for the whole login at the click', async () => {
    // Arrange: the login of the ferret ended; the owner said Yes to the one question for the login, and its ferret waits for a job
    const ended = config({ when: ['login_ended'] });
    const endedFacts = facts({
      runtimes: [runtime('claude-a'), runtime('claude-b')],
      credentials: [
        credential('claude-a-login', {
          ended: { signIn: 1, reason: 'time_limit', since: new Date(NOW - HOUR).toISOString() } as never,
        }),
        credential('claude-b-login', { usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
      ],
      tools: [tool('claude', true)],
    });
    const quiet = [limited('s1', 'running', FROM)];
    const r = subject({ waits: true, jobs: () => [job], stopsJobs: false, facts: async () => endedFacts });
    await r.sweep(NOW, ended, quiet);
    const proposals = r.recorded.proposed.length;
    should(await r.approve(ended)).equal('waiting');

    // Act
    await r.sweep(NOW + 3 * MINUTE, ended, quiet);

    // Assert: the Yes is kept for the login, no new question, no move while its Yes waits
    should(proposals).equal(1);
    should(r.recorded.proposed).have.length(1);
    should(r.recorded.moves).deepEqual([]);
    should(Object.keys(r.ledger().loginYes ?? {})).deepEqual(['claude-a-wrapper|e1']);
  });

  it('should key the Yes of a login without the counter of a later question', () => {
    should(loginYesKey('claude-a-wrapper', 'e3-s5-w2')).equal('claude-a-wrapper|e3');
    should(loginYesKey('claude-a-wrapper', 'e3-w1')).equal('claude-a-wrapper|e3');
    should(loginYesKey('claude-a-wrapper', 'e3-s5')).equal('claude-a-wrapper|e3');
  });

  it('should forget a Yes that ran out for a ferret that is gone, and keep the one of a ferret that is here', async () => {
    // Arrange
    const ranOut = { episode: 'h1', at: NOW - HOUR, count: 1 };
    const r = subject({ waits: { start: { format: 1, waits: {}, ranOut: { s1: ranOut, s9: ranOut } } } });

    // Act
    await r.sweep(NOW);

    // Assert
    should(Object.keys(r.recorded.waits.ranOut)).deepEqual(['s1']);
  });

  it('should say an earlier Yes ran out for a day, whatever the episode, and the key only counts a Yes of the same one', async () => {
    // Arrange: one Yes ran out an hour ago for another episode, one more than a day ago
    const recent = subject({
      waits: {
        start: {
          format: 1,
          waits: {},
          ranOut: { s1: { episode: 'old', at: NOW - HOUR, count: 3, jobs: 'pid 7 (bun)' } },
        },
      },
    });
    const old = subject({
      waits: { start: { format: 1, waits: {}, ranOut: { s1: { episode: 'old', at: NOW - 25 * HOUR, count: 3 } } } },
    });

    // Act
    await recent.sweep(NOW);
    await old.sweep(NOW);

    // Assert
    should(recent.recorded.proposed[0]?.episode).equal(SOFT_EPISODE);
    should(recent.recorded.ranOut[0]).containEql(
      'ran out after 60 minutes: its background jobs still ran (pid 7 (bun))',
    );
    should(old.recorded.ranOut[0]).be.undefined();
  });

  it('should end the Yes after 60 minutes with ONE row, and raise a NEW question that says why, in the same look', async () => {
    // Arrange: a limit that shows its reset, so the episode stays the same for hours
    const reset = NOW + 5 * HOUR;
    const { r } = await yesWithAJob({}, reset);
    const episode = r.recorded.proposed[0]?.episode;

    // Act
    await r.sweepAt(reset, NOW + 60 * MINUTE);
    await r.sweepAt(reset, NOW + 61 * MINUTE);

    // Assert: the entry is gone, one row says it ran out, nothing was moved
    should(r.recorded.waits.waits).deepEqual({});
    should(r.recorded.moves).deepEqual([]);
    const ended = r.recorded.actions.filter(action => action.detail?.includes('ran out after 60 minutes'));
    should(ended).have.length(1);
    // The question comes again under a key of its own, with the reason first, and once
    should(r.recorded.proposed).have.length(2);
    should(r.recorded.proposed[1]?.episode).equal(`${String(episode)}-w1`);
    should(r.recorded.ranOut[1]).containEql('Your earlier Yes ran out after 60 minutes');
    should(r.recorded.ranOut[1]).containEql('4242');
    should(proposalKey(r.recorded.proposed[1] as MoveProposal)).not.equal(
      proposalKey(r.recorded.proposed[0] as MoveProposal),
    );
  });

  it('should count the next Yes that runs out under a key of its own again', async () => {
    // Arrange: a first Yes ran out and was asked about again; the owner said Yes to that one too
    const reset = NOW + 5 * HOUR;
    const { r } = await yesWithAJob({}, reset);
    const episode = r.recorded.proposed[0]?.episode;
    await r.sweepAt(reset, NOW + 60 * MINUTE);
    await r.approve(config(), NOW + 62 * MINUTE);

    // Act
    await r.sweepAt(reset, NOW + 123 * MINUTE);

    // Assert
    should(r.recorded.proposed.map(each => each.episode)).deepEqual([
      String(episode),
      `${String(episode)}-w1`,
      `${String(episode)}-w2`,
    ]);
  });

  it('should ask nothing afterwards when the limit is over, the ferret is gone, a person moved it or a No came since', async () => {
    const endings: [string, (r: ReturnType<typeof subject>) => void, string, WardenSessionView[]][] = [
      ['the ferret is gone', () => undefined, 'the ferret is gone', []],
      [
        'a person moved it',
        r => r.recorded.agents.set('s1', 'claude-c-wrapper'),
        'a person moved it',
        [limited('s1', 'running', 'claude-c-wrapper')],
      ],
    ];
    for (const [name, change, said, fleet] of endings) {
      // Arrange
      const { r } = await yesWithAJob();
      change(r);

      // Act
      await r.sweep(NOW + 5 * MINUTE, config(), fleet);
      await r.sweep(NOW + 6 * MINUTE, config(), fleet);

      // Assert
      should(r.recorded.waits.waits).deepEqual({});
      should(r.recorded.actions.some(action => action.detail?.includes(said))).be.true(name);
      should(r.recorded.proposed).have.length(1);
      should(r.recorded.moves).deepEqual([]);
    }
  });

  it('should end the Yes with a row, and ask nothing, when the reset of its limit has passed', async () => {
    // Arrange: the limit showed its reset 30 minutes after the click
    const reset = NOW + 30 * MINUTE;
    const { r } = await yesWithAJob({}, reset);
    const quiet = [limited('s1', 'running', FROM)];

    // Act: before the reset it proves nothing; after it, the limit is over for certain
    await r.sweep(NOW + 20 * MINUTE, config(), quiet);
    const before = r.recorded.waits.waits.s1;
    await r.sweep(NOW + 31 * MINUTE, config(), quiet);

    // Assert
    should(before?.resetsAt).equal(reset);
    should(r.recorded.waits.waits).deepEqual({});
    should(r.recorded.actions.some(action => action.detail?.includes('its limit is over'))).be.true();
    should(r.recorded.proposed).have.length(1);
    should(r.recorded.moves).deepEqual([]);
  });

  it('should look at the reset first: a ferret that still reads rate_limited after it is not moved for nothing, and the Yes ends', async () => {
    // Arrange: the reset is 30 minutes after the click; the jobs are gone
    const reset = NOW + 30 * MINUTE;
    const { r, end } = await yesWithAJob({}, reset);
    end();

    // Act: past the reset the status still says rate_limited
    await r.sweepAt(reset, NOW + 31 * MINUTE);

    // Assert
    should(r.recorded.moves).deepEqual([]);
    should(r.recorded.waits.waits).deepEqual({});
    should(r.recorded.actions.some(action => action.detail?.includes('its limit is over'))).be.true();
  });

  describe('a Yes for a login that ENDED has no 60 minutes: it moves when the jobs end', () => {
    const ended = config({ when: ['login_ended'] });
    const endedFacts = (parts: { back?: boolean; bFull?: boolean } = {}) =>
      facts({
        runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
        credentials: [
          credential(
            'claude-a-login',
            parts.back === true
              ? {}
              : { ended: { signIn: 1, reason: 'time_limit', since: new Date(NOW - HOUR).toISOString() } as never },
          ),
          credential('claude-b-login', {
            usage: { fiveHour: { usedPercent: parts.bFull === true ? 100 : 10 }, weekly: {} },
          }),
          credential('claude-c-login', { usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
        ],
        tools: [tool('claude', true)],
      });
    const quiet = [limited('s1', 'running', FROM)];
    async function endedYes(
      parts: { back?: () => boolean; bFull?: () => boolean; rejectedAt?: () => number | undefined } = {},
    ) {
      let running: readonly AgentJob[] = [job];
      const r = subject({
        waits: true,
        jobs: () => running,
        stopsJobs: false,
        facts: async () => endedFacts({ back: parts.back?.() === true, bFull: parts.bFull?.() === true }),
        ...(parts.rejectedAt === undefined ? {} : { rejectedAt: parts.rejectedAt }),
      });
      await r.sweep(NOW, ended, quiet);
      should(await r.approve(ended)).equal('waiting');
      return {
        r,
        end: () => {
          running = [];
        },
      };
    }

    it('should say at the click and at every look that it moves when the jobs end, and move it once after 61 minutes, with no question', async () => {
      // Arrange
      const { r, end } = await endedYes();
      const clickRow = r.recorded.actions.find(action => action.detail?.includes('Your Yes is taken'))?.detail;

      // Act: the job runs on past the hour, the Yes is still there at every look
      await r.sweep(NOW + 30 * MINUTE, ended, quiet);
      await r.sweep(NOW + 61 * MINUTE, ended, quiet);
      const stillThere = r.recorded.waits.waits.s1?.at;
      const movedBefore = r.recorded.moves.length;
      end();
      await r.sweep(NOW + 62 * MINUTE, ended, quiet);
      await r.sweep(NOW + 63 * MINUTE, ended, quiet);

      // Assert
      should(clickRow).containEql('as soon as its background jobs end');
      should(clickRow).not.containEql('60 minutes');
      should(stillThere).equal(NOW);
      should(movedBefore).equal(0);
      should(r.recorded.actions.some(action => action.detail?.includes('ran out'))).be.false();
      should(r.recorded.actions.some(action => action.detail?.includes('asks you again'))).be.false();
      should(r.recorded.waits.ranOut).deepEqual({});
      should(r.recorded.proposed).have.length(1);
      should(r.recorded.moves).have.length(1);
      should(r.recorded.waits.waits).deepEqual({});
    });

    it('should stay where it is when a No comes after 61 minutes', async () => {
      // Arrange
      let no: number | undefined;
      const { r, end } = await endedYes({ rejectedAt: () => no });
      await r.sweep(NOW + 61 * MINUTE, ended, quiet);
      no = NOW + 62 * MINUTE;
      end();

      // Act
      await r.sweep(NOW + 63 * MINUTE, ended, quiet);

      // Assert
      should(r.recorded.moves).deepEqual([]);
      should(r.recorded.waits.waits).deepEqual({});
    });

    it('should stay where it is when the login is signed in again after 61 minutes', async () => {
      // Arrange
      let back = false;
      const { r, end } = await endedYes({ back: () => back });
      await r.sweep(NOW + 61 * MINUTE, ended, quiet);
      back = true;
      end();

      // Act
      await r.sweep(NOW + 62 * MINUTE, ended, quiet);

      // Assert
      should(r.recorded.moves).deepEqual([]);
      should(r.recorded.waits.waits).deepEqual({});
      should(r.recorded.actions.some(action => action.detail?.includes('works again'))).be.true();
    });

    it('should end at a No for the SAME end given later on the question of another ferret, and go on after an older No', async () => {
      // Arrange: two stories; the No of the login is written (by the ordinary road) before / after the Yes
      const run = async (noAt: number) => {
        const { r, end } = await endedYes();
        const wait = r.recorded.waits.waits.s1 as { from: string; episode: string };
        r.recorded.ledger = {
          ...(r.recorded.ledger as AutoMoveMemory),
          loginNo: { [loginYesKey(wait.from, wait.episode)]: { at: new Date(noAt).toISOString() } },
        };
        end();
        await r.sweep(NOW + 2 * MINUTE, ended, quiet);
        await r.sweep(NOW + 3 * MINUTE, ended, quiet);
        return r;
      };

      // Act
      const later = await run(NOW + MINUTE);
      const older = await run(NOW - MINUTE);

      // Assert: a later No ends it, with one row and no move; an older No does not
      should(later.recorded.moves).deepEqual([]);
      should(later.recorded.waits.waits).deepEqual({});
      should(
        later.recorded.actions.filter(action => action.detail?.includes('you said No for this login')).length,
      ).equal(1);
      should(older.recorded.moves).have.length(1);
      should(older.recorded.actions.some(action => action.detail?.includes('you said No for this login'))).be.false();
    });

    it('should end after the 48 hours of the Yes of the login, with a new question under a key of its own', async () => {
      // Arrange
      const { r } = await endedYes();

      // Act
      await r.sweep(NOW + 49 * HOUR, ended, quiet);

      // Assert
      should(r.recorded.waits.waits).deepEqual({});
      should(r.recorded.waits.ranOut.s1?.over).equal(true);
      should(r.recorded.actions.some(action => action.detail?.includes('over after 48 hours'))).be.true();
      should(r.recorded.moves).deepEqual([]);
    });

    it('should ask ONE question, and move to no other login by itself, when the login of the Yes cannot take it any more', async () => {
      // Arrange
      let bFull = false;
      const { r, end } = await endedYes({ bFull: () => bFull });
      bFull = true;
      end();

      // Act
      await r.sweep(NOW + 3 * MINUTE, ended, quiet);
      await r.sweep(NOW + 4 * MINUTE, ended, quiet);

      // Assert
      should(r.recorded.moves).deepEqual([]);
      should(r.recorded.waits.waits).deepEqual({});
      should(r.recorded.actions.some(action => action.detail?.includes('cannot go on'))).be.true();
      should(r.recorded.proposed).have.length(2);
      should(r.recorded.proposed[1]?.episode.endsWith('-w1')).be.true();
    });
  });

  it('should keep a Yes at a full limit when the ferret reads "running" for a look, and drop the count when the limit comes back', async () => {
    // Arrange
    const { r, end } = await yesWithAJob();

    // Act: one look of "running", then the limit answers again, then the jobs end
    await r.sweep(NOW + 1 * MINUTE, config(), [limited('s1', 'running', FROM)]);
    const marked = r.recorded.waits.waits.s1?.workedSince;
    await r.sweep(NOW + 2 * MINUTE);
    const cleared = r.recorded.waits.waits.s1?.workedSince;
    end();
    await r.sweep(NOW + 3 * MINUTE);

    // Assert
    should(marked).equal(NOW + MINUTE);
    should(cleared).be.undefined();
    should(r.recorded.moves).have.length(1);
    should(r.recorded.proposed).have.length(1);
  });

  it('should end a Yes at a full limit only after five minutes of work, and say it is over', async () => {
    // Arrange
    const { r } = await yesWithAJob();
    const quiet = [limited('s1', 'running', FROM)];

    // Act
    await r.sweep(NOW + 1 * MINUTE, config(), quiet);
    await r.sweep(NOW + 5 * MINUTE, config(), quiet);
    const stillThere = r.recorded.waits.waits.s1 !== undefined;
    await r.sweep(NOW + 7 * MINUTE, config(), quiet);

    // Assert
    should(stillThere).be.true();
    should(r.recorded.waits.waits).deepEqual({});
    should(r.recorded.actions.some(action => action.detail?.includes('its limit is over'))).be.true();
    should(r.recorded.moves).deepEqual([]);
  });

  describe('a Yes for a ferret NEAR its limit', () => {
    const nearFacts = (percent: number | undefined) =>
      facts({
        runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
        credentials: [
          credential(
            'claude-a-login',
            percent === undefined
              ? {}
              : {
                  usage: {
                    fiveHour: { usedPercent: percent, resetsAt: new Date(NOW + 3 * HOUR).toISOString() },
                    weekly: {},
                  },
                },
          ),
          credential('claude-b-login', { usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
          credential('claude-c-login', { usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
        ],
        tools: [tool('claude', true)],
      });
    const view = (turnState: 'your-turn' | 'working') => [
      {
        config: { id: 's1', mode: 'auto', agent: FROM, harness: 'claude', model: 'exact-model' },
        state: { status: 'running', turnState },
        hasLiveMonitor: true,
      } as WardenSessionView,
    ];
    async function nearYes() {
      let running: readonly AgentJob[] = [];
      let percent: number | undefined = 96;
      const r = subject({ waits: true, jobs: () => running, stopsJobs: false, facts: async () => nearFacts(percent) });
      await r.sweep(NOW, config(), view('your-turn'));
      running = [job];
      should(await r.approve()).equal('waiting');
      return {
        r,
        end: () => {
          running = [];
        },
        number: (next: number | undefined) => {
          percent = next;
        },
      };
    }

    it('should not hold a near Yes back for a quiet prompt once the login is FULL (the ferret is at its limit)', async () => {
      // Arrange: the login filled up while the job ran; the ferret is cut and shows no quiet prompt
      const { r, end } = await nearYes();
      end();

      // Act
      await r.sweep(NOW + 2 * MINUTE, config(), [limited('s1', 'rate_limited', FROM)]);

      // Assert
      should(r.recorded.moves).have.length(1);
      should(r.recorded.proposed).have.length(1);
    });

    it('should keep the Yes while the ferret works after its job ended, and move it once at its next quiet prompt, with no second question', async () => {
      // Arrange
      const { r, end } = await nearYes();
      end();

      // Act: Claude starts a turn of its own to read the result, for two looks; then the prompt is quiet
      await r.sweep(NOW + 2 * MINUTE, config(), view('working'));
      await r.sweep(NOW + 3 * MINUTE, config(), view('working'));
      const keptWhileWorking = r.recorded.waits.waits.s1 !== undefined;
      const movedWhileWorking = r.recorded.moves.length;
      await r.sweep(NOW + 4 * MINUTE, config(), view('your-turn'));
      await r.sweep(NOW + 5 * MINUTE, config(), view('your-turn'));

      // Assert
      should(keptWhileWorking).be.true();
      should(movedWhileWorking).equal(0);
      should(r.recorded.moves).have.length(1);
      should(r.recorded.proposed).have.length(1);
    });

    it('should keep waiting while its number is unknown for three looks', async () => {
      // Arrange: the jobs still run, and the login has no reading for a while
      const { r, number } = await nearYes();
      number(undefined);

      // Act
      for (const minute of [1, 2, 3]) await r.sweep(NOW + minute * MINUTE, config(), view('working'));

      // Assert
      should(r.recorded.waits.waits.s1?.at).equal(NOW);
      should(r.recorded.moves).deepEqual([]);
      should(r.recorded.proposed).have.length(1);
    });

    it('should end the Yes, and ask nothing, when a young number says the login is below the threshold', async () => {
      // Arrange
      const { r, number } = await nearYes();
      number(40);

      // Act
      await r.sweep(NOW + 2 * MINUTE, config(), view('working'));

      // Assert
      should(r.recorded.waits.waits).deepEqual({});
      should(r.recorded.actions.some(action => action.detail?.includes('its limit is over'))).be.true();
      should(r.recorded.proposed).have.length(1);
      should(r.recorded.moves).deepEqual([]);
    });
  });

  it('should end the Yes for an ended login that is signed in again, with the words "works again", not after 60 minutes', async () => {
    // Arrange
    const ended = config({ when: ['login_ended'] });
    let signedIn = false;
    const endedFacts = (back: boolean) =>
      facts({
        runtimes: [runtime('claude-a'), runtime('claude-b')],
        credentials: [
          credential(
            'claude-a-login',
            back
              ? {}
              : { ended: { signIn: 1, reason: 'time_limit', since: new Date(NOW - HOUR).toISOString() } as never },
          ),
          credential('claude-b-login', { usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
        ],
        tools: [tool('claude', true)],
      });
    const quiet = [limited('s1', 'running', FROM)];
    const r = subject({ waits: true, jobs: () => [job], stopsJobs: false, facts: async () => endedFacts(signedIn) });
    await r.sweep(NOW, ended, quiet);
    should(await r.approve(ended)).equal('waiting');
    signedIn = true;

    // Act
    await r.sweep(NOW + 2 * MINUTE, ended, quiet);

    // Assert
    should(r.recorded.waits.waits).deepEqual({});
    should(r.recorded.actions.some(action => action.detail?.includes('works again'))).be.true();
  });

  it('should end the Yes, and ask nothing, when a No came after it', async () => {
    // Arrange
    let no: number | undefined;
    const { r } = await yesWithAJob({ rejectedAt: () => no });
    no = NOW + MINUTE;

    // Act
    await r.sweep(NOW + 5 * MINUTE);

    // Assert
    should(r.recorded.waits.waits).deepEqual({});
    should(r.recorded.moves).deepEqual([]);
    should(r.recorded.actions.some(action => action.detail?.includes('you said No after your Yes'))).be.true();
  });

  it('should move nothing and keep waiting when the file of waiting Yes cannot be read, and say it once', async () => {
    // Arrange
    const unread = subject({ waits: { readFails: true } });

    // Act
    await unread.sweep();
    await unread.sweep(NOW + MINUTE);

    // Assert: the ordinary sweep goes on (nothing waits that it knows of); the fault is one line per fault
    should(unread.recorded.journal.filter(line => line === 'fleet.warden_approved_waits_unread')).have.length(1);
  });

  it('should find a move that was being made and look where the ferret is, never make it again blind', async () => {
    // Arrange: a Yes whose move was marked as being made when the daemon went away
    const base = {
      at: NOW,
      askId: 'A1',
      from: FROM,
      to: TO,
      trigger: 'rate_limited' as const,
      episode: EPISODE,
      because: 'it hit its limit',
      making: NOW + MINUTE,
    };
    const done = subject({ waits: { start: { format: 1, waits: { s1: base }, ranOut: {} } } });
    done.recorded.agents.set('s1', 'claude-b-wrapper');
    const stayed = subject({ waits: { start: { format: 1, waits: { s1: base }, ranOut: {} } } });

    // Act: Ferrets has had its five minutes to take the move up again
    await done.sweep(NOW + 10 * MINUTE, config(), [limited('s1', 'running', 'claude-b-wrapper')]);
    await stayed.sweep(NOW + 10 * MINUTE);

    // Assert: on `to` it is done; on `from` the wait ends, tells the owner what they can do, and moves nothing
    should(done.recorded.waits.waits).deepEqual({});
    should(done.recorded.moves).deepEqual([]);
    should(stayed.recorded.waits.waits).deepEqual({});
    should(stayed.recorded.moves).deepEqual([]);
    should(
      stayed.recorded.actions.some(action => action.detail?.includes('fy ferret move s1 -a claude-b-wrapper')),
    ).be.true();
    // After a time-out of the move nothing is claimed about the daemon: what is known is said
    should(
      stayed.recorded.actions.some(action =>
        action.detail?.includes('It is not known whether the move to claude-b-wrapper was finished'),
      ),
    ).be.true();
    should(stayed.recorded.actions.some(action => action.detail?.includes('The daemon stopped'))).be.false();
  });

  it('should decide nothing about a move marked as being made until Ferrets has had five minutes to take it up again', async () => {
    // Arrange
    const base = {
      at: NOW,
      askId: 'A1',
      from: FROM,
      to: TO,
      trigger: 'rate_limited' as const,
      episode: EPISODE,
      because: 'it hit its limit',
      making: NOW + MINUTE,
    };
    const r = subject({ waits: { start: { format: 1, waits: { s1: base }, ranOut: {} } } });
    const proposals = r.recorded.proposed.length;

    // Act
    await r.sweep(NOW + 3 * MINUTE);

    // Assert: still there, nothing asked, nothing moved
    should(r.recorded.waits.waits.s1?.making).equal(NOW + MINUTE);
    should(r.recorded.proposed).have.length(proposals);
    should(r.recorded.moves).deepEqual([]);
  });

  it('should treat a ferret Ferrets no longer knows as gone, and a move found half made while a person moved it as theirs', async () => {
    // Arrange
    const { r } = await yesWithAJob();
    r.recorded.agents.delete('s1');
    const base = {
      at: NOW,
      askId: 'A1',
      from: FROM,
      to: TO,
      trigger: 'rate_limited' as const,
      episode: EPISODE,
      because: 'it hit its limit',
      making: NOW,
    };
    const moved = subject({ waits: { start: { format: 1, waits: { s1: base }, ranOut: {} } } });
    moved.recorded.agents.set('s1', 'claude-c-wrapper');

    // Act
    await r.sweep(NOW + 3 * MINUTE);
    await moved.sweep(NOW + 10 * MINUTE, config(), [limited('s1', 'running', 'claude-c-wrapper')]);

    // Assert
    should(r.recorded.waits.waits).deepEqual({});
    should(r.recorded.actions.some(action => action.detail?.includes('the ferret is gone'))).be.true();
    should(moved.recorded.waits.waits).deepEqual({});
    should(
      moved.recorded.actions.some(action => action.detail?.includes('a person moved it to claude-c-wrapper')),
    ).be.true();
  });

  it('should end the Yes with a row when the move can never succeed (a ferret Ferrets cannot resume)', async () => {
    // Arrange: the move is refused for good once the jobs are gone
    const { r, end } = await yesWithAJob({
      move: () => {
        throw new MovePreflightRefusal({ code: 'unresumable', reason: 'it has no conversation to carry on' });
      },
    });
    end();

    // Act
    await r.sweep(NOW + 3 * MINUTE);

    // Assert
    should(r.recorded.waits.waits).deepEqual({});
    should(r.recorded.actions.some(action => action.detail?.includes('cannot succeed'))).be.true();
  });

  it('should keep waiting, say it once in the journal and move nothing when a fact cannot be read in a look', async () => {
    // Arrange
    let broken = false;
    const { r, end } = await yesWithAJob({
      facts: async () => {
        if (broken) throw new Error('the facts could not be read');
        return fleetFacts;
      },
    });
    end();
    broken = true;

    // Act
    await r.sweep(NOW + 3 * MINUTE);

    // Assert: the Yes stands, nothing moved, nothing asked in its place
    should(r.recorded.waits.waits.s1?.at).equal(NOW);
    should(r.recorded.moves).deepEqual([]);
    should(r.recorded.journal).containEql('fleet.warden_approved_wait_failed');
    should(r.recorded.proposed).have.length(1);
  });

  it('should not move on a Yes that is not read as one answered Yes for this very move, and keep waiting', async () => {
    // Arrange: the closed ask names another login than the one the Yes waits to move to
    const { r, end } = await yesWithAJob({ answeredTo: 'claude-c-wrapper' });
    end();

    // Act
    await r.sweep(NOW + 3 * MINUTE);

    // Assert
    should(r.recorded.moves).deepEqual([]);
    should(r.recorded.waits.waits.s1?.at).equal(NOW);
  });

  it('should look at the waiting Yes under the same lock as the click and the other roads, and read every fact inside it', async () => {
    // Arrange: the look is held up while it reads the facts for its move
    let hold: (() => void) | undefined;
    let armed = false;
    const { r, end } = await yesWithAJob({
      facts: async () => {
        if (armed) await new Promise<void>(resolve => (hold = resolve));
        return fleetFacts;
      },
    });
    end();
    armed = true;
    const looking = r.sweep(NOW + 3 * MINUTE);
    await new Promise(resolve => setTimeout(resolve, 20));
    let other = false;
    const second = r.service.relocate(overBudget, config(), NOW + 3 * MINUTE).then(() => {
      other = true;
    });

    // Act
    await new Promise(resolve => setTimeout(resolve, 20));
    const waitedBehindTheLook = !other;
    armed = false;
    hold?.();
    await looking;
    await second;

    // Assert: the other road came only after the look was over, and the move was made once
    should(waitedBehindTheLook).be.true();
    should(r.recorded.moves).have.length(1);
  });

  it('should write the mark that it is making the move before the move, and take it out when nothing moved', async () => {
    // Arrange: the move starts with the jobs gone; at that instant the entry carries the mark
    let marked: number | undefined;
    const { r, end } = await yesWithAJob({
      move: () => {
        marked = (r.recorded.waits.waits.s1 as { making?: number } | undefined)?.making;
        throw new MovePreflightRefusal({ code: 'unavailable', reason: 'not now' });
      },
    });
    end();

    // Act
    await r.sweep(NOW + 3 * MINUTE);

    // Assert: the mark stood during the move; the clean refusal took it out and the count with it
    should(marked).equal(NOW + 3 * MINUTE);
    should(r.recorded.waits.waits.s1?.making).be.undefined();
    should(r.ledger().sessions.s1?.moves ?? []).deepEqual([]);
  });

  it('should keep the mark and the count when the end of a move is not known (a time-out)', async () => {
    // Arrange
    const { r, end } = await yesWithAJob({
      move: () => {
        throw new Error('the call timed out');
      },
    });
    end();

    // Act
    await r.sweep(NOW + 3 * MINUTE);

    // Assert: it was probably moved: never again blind
    should(r.recorded.waits.waits.s1?.making).equal(NOW + 3 * MINUTE);
    should(r.ledger().sessions.s1?.moves).have.length(1);
  });
});

/**
 * A browser page and the owner's Approve (point 89). The page rule a look asks for is the whole change: the Warden's own look at a
 * move asks `with-owner` (a page only holds when it stands with the owner), an owner's Yes asks `ignored`, and everything else of the
 * owner's (a card, a permission question, a terminal in view) holds in every rule.
 */
describe('WardenAutoMoveService: a browser page does not hold the owner’s Approve', () => {
  const PAGE = 'you have one of its browser pages';
  const CARD = 'it has an input open for the owner';
  const marked = facts({
    runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
    credentials: ['claude-a-login', 'claude-b-login', 'claude-c-login'].map(id =>
      credential(id, {
        allowAutoMove: true,
        ...(id === 'claude-a-login' ? {} : { usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
      }),
    ),
    tools: [tool('claude', true)],
    now: new Date(NOW).toISOString(),
  });
  /** What a page that stands with the owner holds in: only the Warden's own look. */
  const pageWithOwner = (kind: { readonly pages?: string } | undefined) =>
    kind?.pages === 'with-owner' ? PAGE : undefined;
  /** The same page, with a card of the owner's on top: it holds in every rule. */
  const pageAndCard = (kind: { readonly pages?: string } | undefined) => (kind?.pages === 'with-owner' ? PAGE : CARD);

  it('should ask the Warden’s own look for with-owner pages, and the owner’s Yes for ignored ones', async () => {
    // Arrange
    const seen: (string | undefined)[] = [];
    const r = subject({
      holdFor: kind => {
        seen.push(kind?.pages);
        return undefined;
      },
    });

    // Act
    await r.sweep();
    const looked = [...seen];
    seen.length = 0;
    const outcome = await r.approve();

    // Assert
    should(outcome).equal('moved');
    should(looked.length > 0 && looked.every(pages => pages === 'with-owner')).equal(true);
    should(seen.length > 0 && seen.every(pages => pages === 'ignored')).equal(true);
  });

  it('should still ask, and move on the Approve, when the only hold is a page with the owner (an unmarked pair)', async () => {
    // Arrange
    const r = subject({ holdFor: pageWithOwner });

    // Act
    await r.sweep();
    const outcome = await r.approve();

    // Assert: the question was raised although a page stands with the owner, and its Approve moves the ferret
    should(r.recorded.proposed).have.length(1);
    should(outcome).equal('moved');
    should(r.recorded.moves).have.length(1);
  });

  it('should never move a marked pair by itself while a page stands with the owner, ask nothing, and move it once it is given back', async () => {
    // Arrange
    let held = true;
    const r = subject({ facts: async () => marked, holdFor: kind => (held ? pageWithOwner(kind) : undefined) });

    // Act
    const first = await r.sweep();
    const second = await r.sweep(NOW + MINUTE);

    // Assert: held as today, no question, no move
    should(r.recorded.moves).deepEqual([]);
    should(r.recorded.proposed).deepEqual([]);
    should(first.moved.has('s1')).equal(false);
    should(second.moved.has('s1')).equal(false);

    // Act: the page is given back
    held = false;
    const third = await r.sweep(NOW + 2 * MINUTE);

    // Assert: it moves by itself, and no question was ever raised
    should(third.moved.has('s1')).equal(true);
    should(r.recorded.moves).have.length(1);
    should(r.recorded.proposed).deepEqual([]);
  });

  it('should hold a marked pair that has a PLAIN page open for nothing: it moves by itself as if there were none', async () => {
    // Arrange: a plain page is no hold for a move of the Warden's own (the read says none stand with the owner)
    const r = subject({ facts: async () => marked, holdFor: () => undefined });

    // Act
    const result = await r.sweep();

    // Assert
    should(result.moved.has('s1')).equal(true);
    should(r.recorded.proposed).deepEqual([]);
  });

  it('should say a Yes that waits for jobs moves by itself, not "press Approve again", when a card meets it at the later look', async () => {
    // Arrange: the Yes met a job and waits (its question is closed); the jobs end, then a card opens on the ferret
    let running: readonly AgentJob[] = [job];
    let card = false;
    const r = subject({ waits: true, jobs: () => running, stopsJobs: false, holdFor: () => (card ? CARD : undefined) });
    await r.sweep();
    should(await r.approve()).equal('waiting');
    running = [];
    card = true;

    // Act: the later look
    await r.sweep(NOW + 5 * MINUTE);

    // Assert: no Approve is left to press, so the words say it goes by itself
    const said = r.recorded.actions.at(-1)?.detail ?? '';
    should(said).equal(`Not moved yet: ${CARD}. It moves by itself when that is done.`);
    should(said).not.containEql('press Approve');
    should(r.recorded.moves).deepEqual([]);
  });

  it('should hold a Yes that waits for jobs, and say it goes by itself, when a card opens right before the move', async () => {
    // Arrange: the Yes waits (its question is closed); the jobs end; at the later look the first read of the owner's holds is
    // clear and the card opens before the live move check reads them again
    let running: readonly AgentJob[] = [job];
    let armed = false;
    let reads = 0;
    const r = subject({
      waits: true,
      jobs: () => running,
      stopsJobs: false,
      holdFor: kind => {
        if (!armed || kind?.pages !== 'ignored') return undefined;
        reads += 1;
        return reads >= 2 ? CARD : undefined;
      },
    });
    await r.sweep();
    should(await r.approve()).equal('waiting');
    running = [];
    armed = true;

    // Act
    await r.sweep(NOW + 5 * MINUTE);

    // Assert
    should(r.recorded.actions.at(-1)?.detail).equal(`Not moved yet: ${CARD}. It moves by itself when that is done.`);
    should(r.recorded.moves).deepEqual([]);
  });

  it('should refuse an Approve, and say to press it again, when a card opens right before the move', async () => {
    // Arrange: the clicked Approve reads the owner's holds three times (at the click, before the move, at the live move
    // check); the card opens on the last
    let armed = false;
    let reads = 0;
    const r = subject({
      holdFor: kind => {
        if (!armed || kind?.pages !== 'ignored') return undefined;
        reads += 1;
        return reads >= 3 ? CARD : undefined;
      },
    });
    await r.sweep();
    armed = true;

    // Act
    const outcome = await r.approve();

    // Assert: the question stays open and nothing moved
    should(outcome).have.property('refused');
    should((outcome as { refused: string }).refused).equal(
      `Not moved yet: ${CARD}. When that is done, press Approve again.`,
    );
    should(r.recorded.moves).deepEqual([]);
  });

  it('should raise NO question while a card of the owner’s stands, page or no page', async () => {
    // Arrange
    const r = subject({ holdFor: pageAndCard });

    // Act
    await r.sweep();

    // Assert: a card holds in every rule, so an Approve would meet it too: nothing is asked
    should(r.recorded.proposed).deepEqual([]);
    should(r.recorded.moves).deepEqual([]);
  });

  it('should refuse the Approve in plain words and leave the question open when a card is on the ferret, even with a page open', async () => {
    // Arrange
    let card = false;
    const r = subject({ holdFor: kind => (card ? pageAndCard(kind) : undefined) });
    await r.sweep();
    card = true;

    // Act
    const outcome = await r.approve();

    // Assert
    should(outcome).have.property('refused');
    const refused = (outcome as { refused: string }).refused;
    should(refused).equal(`Not moved yet: ${CARD}. When that is done, press Approve again.`);
    should(refused).not.containEql('cannot be proved');
    should(r.recorded.moves).deepEqual([]);

    // Act: the card is gone and the same question is answered again
    card = false;
    const again = await r.approve();
    should(again).equal('moved');
  });

  it('should not put a replayed raise to the owner while a card stands, and put it once the card is gone', async () => {
    // Arrange: the raise was written to the ledger but never reached Asks (the daemon went down between the two)
    let card = false;
    let refuse = true;
    const r = subject({
      holdFor: () => (card ? CARD : undefined),
      propose: () => (refuse ? { refused: 'asks is down' } : 'raised'),
    });
    await r.sweep();
    should(r.recorded.proposed).have.length(1);

    // Act: asks answers again, but a card is open
    refuse = false;
    card = true;
    const before = r.recorded.proposed.length;
    await r.sweep(NOW + MINUTE);

    // Assert: no new question while the card stands
    should(r.recorded.proposed.length).equal(before);

    // Act
    card = false;
    await r.sweep(NOW + 2 * MINUTE);

    // Assert
    should(r.recorded.proposed.length > before).equal(true);
  });

  it('should keep the waiting Yes a page opened under: it moves when the jobs end, a page asks it nothing', async () => {
    // Arrange: the Yes met a running job and waits; a page stands with the owner meanwhile
    let running: readonly AgentJob[] = [job];
    let page = false;
    const r = subject({
      waits: true,
      jobs: () => running,
      stopsJobs: false,
      holdFor: kind => (page && kind?.pages !== 'ignored' ? PAGE : undefined),
    });
    await r.sweepAt(undefined);
    const outcome = await r.approve();
    should(outcome).equal('waiting');
    page = true;
    running = [];

    // Act
    const moved = await r.sweep(NOW + 5 * MINUTE);

    // Assert
    should(moved.moved.has('s1')).equal(true);
    should(r.recorded.moves).have.length(1);
  });

  it('should NOT carry a Yes of an earlier move that is done or refused through a page: it passes nothing', async () => {
    // Arrange: the Yes was taken for an older move; the ferret is back on its login and limited again, a page stands with the owner
    const r = subject({ holdFor: pageWithOwner });
    await r.sweep();
    should(await r.approve()).equal('moved');
    r.recorded.agents.set('s1', 'claude-a-wrapper');

    // Act: a later look, with no question open any more, must not move it on the old Yes
    const later = await r.sweep(NOW + 3 * HOUR_FOR_ROWS);

    // Assert: still one move; the later look asked again instead
    should(r.recorded.moves).have.length(1);
    should(later.moved.has('s1')).equal(false);
  });
});

const HOUR_FOR_ROWS = 60 * MINUTE;

describe('a login whose number is old is read anew before the Warden asks anybody', () => {
  const login = (name: string, used: number | undefined, ageMinutes: number, extra: Record<string, unknown> = {}) =>
    credential(`${name}-login`, {
      allowAutoMove: true,
      usage: {
        ...(used === undefined ? {} : { at: new Date(NOW - ageMinutes * MINUTE).toISOString() }),
        fiveHour: used === undefined ? {} : { usedPercent: used },
        weekly: {},
      },
      ...extra,
    });
  const world = (target: ReturnType<typeof login>) =>
    facts({
      runtimes: [runtime('claude-a'), runtime('claude-b')],
      credentials: [login('claude-a', 99, 0), target],
      tools: [tool('claude', true)],
      now: new Date(NOW).toISOString(),
    });
  /** A rig whose maker answers with `answer` percent used (or with nothing) when Logins is asked, and the ids it was asked about. */
  const rigOf = (old: ReturnType<typeof login>, answer: number | undefined, extra: Record<string, unknown> = {}) => {
    const asked: (readonly string[])[] = [];
    let fresh = false;
    const rig = subject({
      facts: async () => world(fresh && answer !== undefined ? login('claude-b', answer, 0, extra) : old),
      refresh: ids => {
        asked.push(ids);
        fresh = true;
      },
    });
    for (const id of ['s1', 's2']) rig.recorded.agents.set(id, 'claude-a-wrapper');
    return { rig, asked };
  };
  const stuck = (id = 's1') => limited(id, 'rate_limited', 'claude-a-wrapper');
  const movedTo = (rig: ReturnType<typeof subject>) => rig.recorded.moves.map(move => move.agent);

  it('should ask for the number of a login whose old reading shows a few percent left, and move on the fresh one with no question', async () => {
    // Arrange: read 29 minutes ago at 96% used, the floor at its old 20%; the maker says 10% used now
    const { rig, asked } = rigOf(login('claude-b', 96, 29), 10);

    // Act
    await rig.sweep(NOW, config({ minHeadroomPercent: 20 }), [stuck()]);

    // Assert
    should(asked).deepEqual([['claude-b-login']]);
    should(movedTo(rig)).deepEqual(['claude-b-wrapper']);
    should(rig.recorded.proposed).deepEqual([]);
  });

  it('should ask first even when the old reading is under the floor by a wide margin, and hold the floor against the fresh number', async () => {
    // Arrange: old 98% used under the default floor of 3%; the maker now says 99% used
    const full = rigOf(login('claude-b', 98, 29), 99);
    const roomy = rigOf(login('claude-b', 98, 29), 40);

    // Act
    const none = await full.rig.sweep(NOW, config(), [stuck()]);
    await roomy.rig.sweep(NOW, config(), [stuck()]);

    // Assert: asked in both; the full login is no target, the roomy one is
    should(full.asked).have.length(1);
    should(movedTo(full.rig)).deepEqual([]);
    should(full.rig.recorded.proposed).deepEqual([]);
    should(none.actions[0]?.detail).containEql('no login could take it');
    should(movedTo(roomy.rig)).deepEqual(['claude-b-wrapper']);
  });

  it('should not ask about a login whose old reading shows it full until a reset that is still ahead', async () => {
    // Arrange: 100% used 29 minutes ago, its window resets in an hour: it is still full, and a read cannot change that
    const old = credential('claude-b-login', {
      allowAutoMove: true,
      usage: {
        at: new Date(NOW - 29 * MINUTE).toISOString(),
        fiveHour: { usedPercent: 100, resetsAt: new Date(NOW + HOUR).toISOString() },
        weekly: {},
      },
    });
    const { rig, asked } = rigOf(old, 10);

    // Act
    await rig.sweep(NOW, config(), [stuck()]);

    // Assert
    should(asked).deepEqual([]);
    should(movedTo(rig)).deepEqual([]);
  });

  it('should move by itself, with no question, onto a marked login whose number could not be had at all: it counts as usable until it says full', async () => {
    for (const old of [login('claude-b', 50, 29), login('claude-b', undefined, 0)]) {
      // Arrange: Logins is asked and brings nothing
      const { rig, asked } = rigOf(old, undefined);

      // Act
      await rig.sweep(NOW, config(), [stuck()]);

      // Assert
      should(asked).deepEqual([['claude-b-login']]);
      should(movedTo(rig)).deepEqual(['claude-b-wrapper']);
      should(rig.recorded.proposed).deepEqual([]);
    }
  });

  it('should still ask the person for a login that is not marked, however its number comes out', async () => {
    // Arrange
    const { rig } = rigOf(login('claude-b', 50, 29, { allowAutoMove: false }), 10, { allowAutoMove: false });

    // Act
    await rig.sweep(NOW, config(), [stuck()]);

    // Assert
    should(movedTo(rig)).deepEqual([]);
    should(rig.recorded.proposed).have.length(1);
  });

  it('should ask Logins once for two ferrets that stand at the limit together, and move both', async () => {
    // Arrange
    const { rig, asked } = rigOf(login('claude-b', 96, 29), 10);

    // Act
    await rig.sweep(NOW, config(), [stuck('s1'), stuck('s2')]);

    // Assert
    should(asked).have.length(1);
    should(movedTo(rig)).deepEqual(['claude-b-wrapper', 'claude-b-wrapper']);
    should(rig.recorded.proposed).deepEqual([]);
  });
});

describe('WardenAutoMoveService: a move that LANDS on a login whose claude does not come up', () => {
  const brokenB = (agent: string) =>
    agent === 'claude-b-wrapper'
      ? 'the ferret was relaunched, but its new turn could not be typed into its pane'
      : undefined;
  const fleet = () =>
    facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
      credentials: [
        credential('claude-a-login', { allowAutoMove: true }),
        credential('claude-b-login', { allowAutoMove: true, usage: { fiveHour: { usedPercent: 40 }, weekly: {} } }),
        credential('claude-c-login', { allowAutoMove: true, usage: { fiveHour: { usedPercent: 60 }, weekly: {} } }),
      ],
      tools: [tool('claude', true)],
    });
  const ferrets = (ids: readonly string[]) =>
    ids.map(id => limited(id, 'rate_limited', 'claude-a-wrapper', NOW + 5 * HOUR));

  it('should send at most the first ferret to the login that does not come up, and the other three to the good one', async () => {
    // Arrange: four ferrets on the full login A; B looks best and its claude ends at its start; C is good; the Warden moves by itself
    const r = subject({ facts: async () => fleet(), landsThenFails: brokenB });
    const ids = ['f1', 'f2', 'f3', 'f4'];
    for (const id of ids) r.recorded.agents.set(id, 'claude-a-wrapper');

    // Act
    await r.sweep(NOW, config(), ferrets(ids));
    await r.sweep(NOW + MINUTE, config(), ferrets(ids.filter(id => r.recorded.agents.get(id) === 'claude-a-wrapper')));

    // Assert
    const moves = r.recorded.moves as { sessionId: string; agent: string }[];
    should(moves.filter(move => move.agent === 'claude-b-wrapper')).have.length(1);
    should(moves.filter(move => move.agent === 'claude-c-wrapper').length).be.aboveOrEqual(2);
  });

  it('should strike the login off and tell once when where the ferret stands cannot be read after the move (the pane was let go, so it landed)', async () => {
    // Arrange: the read of where s1 stands fails after the move
    const r = subject({ facts: async () => fleet(), landsThenFails: brokenB, agentOfThrowsFrom: 4 });

    // Act
    await r.sweep(NOW, config(), ferrets(['s1']));

    // Assert: the login's item alone
    should(r.recorded.brokenRaised).have.length(1);
    should(r.recorded.notices).have.length(0);
  });

  it('should strike nothing off when where the ferret stands cannot be read AND the refusal came before the pane was let go (no landing)', async () => {
    const r = subject({
      facts: async () => fleet(),
      landsThenFails: brokenB,
      refusedBeforeLetGo: true,
      agentOfThrowsFrom: 4,
    });

    await r.sweep(NOW, config(), ferrets(['s1']));

    should(r.recorded.brokenRaised).have.length(0);
    should((r.recorded.ledger as AutoMoveMemory).loginFailed).equal(undefined);
  });

  it('should let the login free and close its item when the owner moves a ferret there and it works', async () => {
    // Arrange: B is struck off by a first ferret
    const struck = subject({ facts: async () => fleet(), landsThenFails: brokenB });
    await struck.sweep(NOW, config(), ferrets(['s1']));
    should((struck.recorded.ledger as AutoMoveMemory).loginFailed?.['claude-b-login']).not.equal(undefined);
    // Another ferret on A; the move onto B now works (the claude there comes up), and the owner says Yes to it
    const later = subject({
      facts: async () => fleet(),
      ledger: struck.recorded.ledger,
      approvals: () => ({
        open: 1,
        rejected: false,
        approval: { askId: 'A1', at: new Date(NOW).toISOString(), from: 'claude-a-wrapper', trigger: 'verdict' },
      }),
    });
    later.recorded.agents.set('s2', 'claude-a-wrapper');

    // Act
    const answer = await later.service.approve(
      { sessionId: 's2', from: 'claude-a-wrapper', to: 'claude-b-wrapper', trigger: 'verdict', episode: 'v1' },
      config(),
      NOW + MINUTE,
      'A1',
    );

    // Assert
    should(answer).equal('moved');
    should((later.recorded.ledger as AutoMoveMemory).loginFailed?.['claude-b-login']).equal(undefined);
    should(later.recorded.brokenCleared).deepEqual(['claude-b-login']);
  });

  it('should never propose a login that was struck off, named or not, when the owner is asked where a ferret goes (failover)', async () => {
    // Arrange: B is struck off by a first ferret; another ferret on A is asked about, and B was the name the verdict gave
    const struck = subject({ facts: async () => fleet(), landsThenFails: brokenB });
    await struck.sweep(NOW, config(), ferrets(['s1']));
    const later = subject({ facts: async () => fleet(), ledger: struck.recorded.ledger });
    later.recorded.agents.set('s2', 'claude-a-wrapper');

    // Act
    const answer = await later.service.failover(
      { sessionId: 's2', source: { agent: 'claude-a-wrapper', harness: 'claude' }, named: 'claude-b-wrapper' },
      config(),
      NOW + MINUTE,
    );

    // Assert: the question is put for the good login, and the turned-down name is no reason to offer B
    should(answer.agent).equal('claude-c-wrapper');
  });

  it("should not keep the login's own item open beside a question that Asks says is OPEN, and bring it back when no question stands (an answered one too)", async () => {
    // Arrange: B is struck off by a first ferret (its item is open); a second ferret stands DEAD on B and its question is asked
    const struck = subject({ facts: async () => fleet(), landsThenFails: brokenB });
    await struck.sweep(NOW, config(), ferrets(['s1']));
    const ledger = struck.recorded.ledger as AutoMoveMemory;
    const asked = {
      ...ledger,
      sessions: {
        ...ledger.sessions,
        s2: {
          moves: [],
          proposed: {
            at: new Date(NOW).toISOString(),
            trigger: 'rate_limited' as const,
            from: 'claude-b-wrapper',
            askId: 'A9',
          },
        },
      },
    };
    const asks = { open: 1, away: false };
    const later = subject({
      facts: async () => fleet(),
      ledger: asked,
      approvals: () => {
        if (asks.away) throw new Error('Asks is away');
        return { open: asks.open, rejected: false };
      },
    });
    const dead = () => [limited('s2', 'failed', 'claude-b-wrapper')];

    // Act: a look while the question is open (twice); Asks cannot be read; the owner says No (the old entry stays in the memory); two looks
    await later.sweep(NOW + MINUTE, config(), dead());
    await later.sweep(NOW + 2 * MINUTE, config(), dead());
    asks.away = true;
    await later.sweep(NOW + 3 * MINUTE, config(), dead());
    asks.away = false;
    const whileOpen = [[...later.recorded.brokenCleared], later.recorded.brokenRaised.length];
    asks.open = 0;
    await later.sweep(NOW + 4 * MINUTE, config(), dead());
    await later.sweep(NOW + 5 * MINUTE, config(), dead());

    // Assert: closed once while the question was open (and nothing changed when Asks could not be read), raised again once after the No
    should(whileOpen).deepEqual([['claude-b-login'], 0]);
    should(later.recorded.brokenCleared).deepEqual(['claude-b-login']);
    should(later.recorded.brokenRaised).have.length(1);

    // A LATER strike of the same login, with the old entry of the dead ferret still there: its item is not closed by an old answer
    asks.open = 1;
    await later.sweep(NOW + 6 * MINUTE, config(), dead());
    asks.open = 0;
    await later.sweep(NOW + 2 * HOUR, config(), dead());
    const second = later.recorded.ledger as AutoMoveMemory;
    (later.recorded as { ledger: unknown }).ledger = {
      ...second,
      loginFailed: { 'claude-b-login': { at: new Date(NOW + 2 * HOUR).toISOString(), reason: 'again' } },
    };
    await later.sweep(NOW + 2 * HOUR + MINUTE, config(), dead());
    await later.sweep(NOW + 2 * HOUR + 2 * MINUTE, config(), dead());
    should(later.recorded.brokenCleared).deepEqual(['claude-b-login', 'claude-b-login', 'claude-b-login']);
    should(later.recorded.brokenRaised).have.length(1);
  });

  it('should say in the question that the login did not start, when the owner is asked where a ferret goes and its login is struck off (failover)', async () => {
    // Arrange: B is struck off by a first ferret; another ferret dies on B three times, with the Warden's own moves switched off it is only ASKED
    const struck = subject({ facts: async () => fleet(), landsThenFails: brokenB });
    await struck.sweep(NOW, config(), ferrets(['s1']));
    const later = subject({ facts: async () => fleet(), ledger: struck.recorded.ledger });
    later.recorded.agents.set('s2', 'claude-b-wrapper');

    // Act
    const answer = await later.service.failover(
      {
        sessionId: 's2',
        source: { agent: 'claude-b-wrapper', harness: 'claude' },
        named: '',
        because: 'it died 3 times in a row on claude-b-wrapper',
      },
      config(),
      NOW + MINUTE,
    );

    // Assert: the question names the good login, and says that B did not start
    should(answer.agent).equal('claude-c-wrapper');
    should(later.recorded.proposed[0]?.because).equal('claude-b-wrapper did not start');
  });

  it("should keep the ferret's own words in the question when its login is not struck off (failover)", async () => {
    const r = subject({ facts: async () => fleet() });
    r.recorded.agents.set('s2', 'claude-a-wrapper');

    await r.service.failover(
      {
        sessionId: 's2',
        source: { agent: 'claude-a-wrapper', harness: 'claude' },
        named: '',
        because: 'it died 3 times in a row on claude-a-wrapper',
      },
      config(),
      NOW,
    );

    should(r.recorded.proposed[0]?.because).equal('it died 3 times in a row on claude-a-wrapper');
  });

  it('should keep the notice of a failed move for every other reason than a login that did not start (a slow start is told as before)', async () => {
    const r = subject({ facts: async () => fleet(), landsThenFails: brokenB, landsCode: 'failed' });

    await r.sweep(NOW, config(), ferrets(['s1']));

    should(r.recorded.brokenRaised).have.length(0);
    should(r.recorded.notices).have.length(1);
  });

  it('should put a moved ferret that HAS A LEAD on no owner list at all (the lead hears it first), and one nobody leads on no list either (the item of the login is the line)', async () => {
    // Arrange: the ferret is led (its letter is sent), and another is not (nobody took it)
    const led = subject({ facts: async () => fleet(), landsThenFails: brokenB, leadOutcome: () => 'lead' });
    const alone = subject({ facts: async () => fleet(), landsThenFails: brokenB, leadOutcome: () => 'unsent' });

    // Act
    await led.sweep(NOW, config(), ferrets(['s1']));
    await alone.sweep(NOW, config(), ferrets(['s1']));

    // Assert
    should(led.recorded.notices).have.length(0);
    should(led.recorded.leads.some(request => request.cause.kind === 'cannot_move')).equal(true);
    // the login's own item is the owner's ONE line: a ferret nobody leads has no line of its own beside it
    should(alone.recorded.notices).have.length(0);
    // The login's own item is the owner's line for the login in both
    should(led.recorded.brokenRaised).have.length(1);
    should(alone.recorded.brokenRaised).have.length(1);
  });

  it('should name the ferret in the login item when a move ended at its start', async () => {
    const r = subject({ facts: async () => fleet(), landsThenFails: brokenB });

    await r.sweep(NOW, config(), ferrets(['s1']));

    should(r.recorded.brokenRaised).have.length(1);
    should(r.recorded.brokenRaised[0]).containEql({ ferret: 's1' });
  });

  it('should move a ferret that DIED on the struck-off login on to the good one by itself (goOn), and never back to the login that does not come up', async () => {
    // Arrange: s1 was moved to B, B's claude ended at its start, B is struck off and s1 stands dead there
    const r = subject({ facts: async () => fleet(), landsThenFails: brokenB });
    await r.sweep(NOW, config(), ferrets(['s1']));
    should(r.recorded.agents.get('s1')).equal('claude-b-wrapper');

    // Act
    const answer = await r.service.goOn(limited('s1', 'failed', 'claude-b-wrapper'), config(), NOW + MINUTE);

    // Assert
    should(answer).deepEqual({ kind: 'moved' });
    // ONE broken login is ONE line for the owner: the login's item, and nothing more from the move that went on to C
    should(r.recorded.brokenRaised).have.length(2);
    // the item no longer says that the ferret has stopped once it has gone on
    should(r.recorded.brokenRaised[1]).containEql({ waits: false });
    should(r.recorded.notices.filter(notice => notice.title.includes('failed'))).have.length(0);
    should(r.recorded.agents.get('s1')).equal('claude-c-wrapper');
    should((r.recorded.moves as { agent: string }[]).map(move => move.agent)).deepEqual([
      'claude-b-wrapper',
      'claude-c-wrapper',
    ]);
  });

  it('should leave a ferret that died on the struck-off login where it is, and say why, when no other login can take it', async () => {
    // Arrange: the other login (C) is full, so the ferret went to B, which does not come up, and nothing else can take it
    const two = facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
      credentials: [
        credential('claude-a-login', { allowAutoMove: true }),
        credential('claude-b-login', { allowAutoMove: true, usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
        credential('claude-c-login', { allowAutoMove: true, usage: { fiveHour: { usedPercent: 99 }, weekly: {} } }),
      ],
      tools: [tool('claude', true)],
    });
    const r = subject({ facts: async () => two, landsThenFails: brokenB });
    r.recorded.agents.set('s1', 'claude-a-wrapper');
    await r.sweep(NOW, config(), ferrets(['s1']));

    // Act
    const answer = await r.service.goOn(limited('s1', 'failed', 'claude-b-wrapper'), config(), NOW + MINUTE);

    // Assert: not moved anywhere, and the ferret stays on B (nothing sent it back to A either)
    should(answer.kind).equal('held');
    should(r.recorded.agents.get('s1')).equal('claude-b-wrapper');
  });

  it('should tell the ferret the TRUE reason (the login did not start), never that it hit a usage limit', async () => {
    const r = subject({ facts: async () => fleet(), landsThenFails: brokenB });
    await r.sweep(NOW, config(), ferrets(['s1']));

    await r.service.goOn(limited('s1', 'failed', 'claude-b-wrapper'), config(), NOW + MINUTE);

    const note = (r.recorded.moves as { note?: string }[]).at(-1)?.note ?? '';
    should(note).containEql('claude-b-wrapper did not start');
    should(note).not.containEql('usage limit');
  });

  it('should do nothing, and say not struck off, when automatic moves are switched off (the revive goes on as ever)', async () => {
    const r = subject({ facts: async () => fleet(), landsThenFails: brokenB });
    await r.sweep(NOW, config(), ferrets(['s1']));

    const answer = await r.service.goOn(
      limited('s1', 'failed', 'claude-b-wrapper'),
      { ...config(), autoMove: { ...config().autoMove, enabled: false } },
      NOW + MINUTE,
    );

    should(answer).deepEqual({ kind: 'not_struck' });
    should((r.recorded.moves as unknown[]).length).equal(1);
    should(await r.service.struckNow(limited('s1', 'failed', 'claude-b-wrapper'), config(), NOW + MINUTE)).equal(true);
    should(
      await r.service.struckNow(
        limited('s1', 'failed', 'claude-b-wrapper'),
        { ...config(), autoMove: { ...config().autoMove, enabled: false } },
        NOW + MINUTE,
      ),
    ).equal(false);
  });

  it('should say that the login is struck off with automatic moves on AND off, and read nothing when none is', async () => {
    let reads = 0;
    const r = subject({
      facts: async () => {
        reads += 1;
        return fleet();
      },
      landsThenFails: brokenB,
    });
    const b = limited('s1', 'failed', 'claude-b-wrapper');
    const a = limited('s2', 'failed', 'claude-a-wrapper');
    const untouched = subject({ facts: async () => fleet() });
    const before = reads;

    should(await untouched.service.brokenNow(b, NOW)).equal(false);
    await r.sweep(NOW, config(), ferrets(['s1']));
    const afterStrike = reads;

    should(await r.service.brokenNow(b, NOW + MINUTE)).equal(true);
    should(await r.service.brokenNow(a, NOW + MINUTE)).equal(false);
    should(await r.service.brokenNow(b, NOW + 2 * HOUR)).equal(false);
    should(reads).be.above(afterStrike);
    should(before).equal(0);
  });

  it('should ask nobody, and hold the ferret quietly, when the only login left needs the owner’s yes', async () => {
    // Arrange: C is not allowed for automatic moves, so a move there would be a question
    const noYes = facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
      credentials: [
        credential('claude-a-login', { allowAutoMove: true }),
        credential('claude-b-login', { allowAutoMove: true, usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
        credential('claude-c-login', { usage: { fiveHour: { usedPercent: 20 }, weekly: {} } }),
      ],
      tools: [tool('claude', true)],
    });
    const r = subject({ facts: async () => noYes, landsThenFails: brokenB });
    r.recorded.agents.set('s1', 'claude-a-wrapper');
    await r.sweep(NOW, config(), ferrets(['s1']));
    const askedBefore = r.recorded.proposed.length;

    // Act
    const answer = await r.service.goOn(limited('s1', 'failed', 'claude-b-wrapper'), config(), NOW + MINUTE);

    // Assert
    should(answer.kind).equal('held');
    should(r.recorded.proposed.length).equal(askedBefore);
    should(r.recorded.agents.get('s1')).equal('claude-b-wrapper');
  });

  it('should count the other ferrets that stand dead on the login in its ONE item ("and 2 more")', async () => {
    const two = facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
      credentials: [
        credential('claude-a-login', { allowAutoMove: true }),
        credential('claude-b-login', { allowAutoMove: true, usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
        credential('claude-c-login', { allowAutoMove: true, usage: { fiveHour: { usedPercent: 99 }, weekly: {} } }),
      ],
      tools: [tool('claude', true)],
    });
    const r = subject({ facts: async () => two, landsThenFails: brokenB });
    r.recorded.agents.set('s1', 'claude-a-wrapper');
    await r.sweep(NOW, config(), ferrets(['s1']));
    for (const id of ['s2', 's3']) {
      r.recorded.agents.set(id, 'claude-b-wrapper');
      await r.service.goOn(limited(id, 'failed', 'claude-b-wrapper'), config(), NOW + MINUTE);
    }

    should(r.recorded.brokenRaised.map(raised => raised.more)).deepEqual([0, 1, 2]);
  });

  it('should count the ferrets that wait on the login anew at each look (one that was moved on, stopped or deleted is no more in it)', async () => {
    const two = facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
      credentials: [
        credential('claude-a-login', { allowAutoMove: true }),
        credential('claude-b-login', { allowAutoMove: true, usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
        credential('claude-c-login', { allowAutoMove: true, usage: { fiveHour: { usedPercent: 99 }, weekly: {} } }),
      ],
      tools: [tool('claude', true)],
    });
    const r = subject({ facts: async () => two, landsThenFails: brokenB });
    r.recorded.agents.set('s1', 'claude-a-wrapper');
    await r.sweep(NOW, config(), ferrets(['s1']));
    for (const id of ['s2', 's3']) r.recorded.agents.set(id, 'claude-b-wrapper');

    // First look: two more wait
    for (const id of ['s2', 's3'])
      await r.service.goOn(limited(id, 'failed', 'claude-b-wrapper'), config(), NOW + MINUTE);
    // The next looks: only one of them is still there (the other was moved on by a person); the item is told of the smaller number at the look after the one that saw it
    r.recorded.agents.set('s3', 'claude-a-wrapper');
    await r.service.goOn(limited('s2', 'failed', 'claude-b-wrapper'), config(), NOW + 2 * MINUTE);
    await r.service.goOn(limited('s2', 'failed', 'claude-b-wrapper'), config(), NOW + 3 * MINUTE);

    should(r.recorded.brokenRaised.map(raised => raised.more)).deepEqual([0, 1, 2, 1]);
  });

  it('should read NO login when none is struck off, however many ferrets died (the ledger says it first)', async () => {
    let reads = 0;
    const r = subject({
      facts: async () => {
        reads += 1;
        return fleet();
      },
    });

    for (let at = 0; at < 30; at += 1) {
      await r.service.struckNow(limited(`d${String(at)}`, 'failed', 'claude-a-wrapper'), config(), NOW + at * MINUTE);
      await r.service.goOn(limited(`d${String(at)}`, 'failed', 'claude-a-wrapper'), config(), NOW + at * MINUTE);
    }

    should(reads).equal(0);
  });

  it('should say not struck off, and move nothing, when the logins cannot be read (the revive then goes on as it always did)', async () => {
    let away = false;
    const r = subject({
      facts: async () => {
        if (away) throw new Error('Logins is away');
        return fleet();
      },
      landsThenFails: brokenB,
    });
    await r.sweep(NOW, config(), ferrets(['s1']));
    away = true;

    const answer = await r.service.goOn(limited('s1', 'failed', 'claude-b-wrapper'), config(), NOW + MINUTE);

    should(answer).deepEqual({ kind: 'not_struck' });
    should((r.recorded.moves as unknown[]).length).equal(1);
  });

  it('should say not struck off, and move nothing, for a ferret that died on a login that is fine', async () => {
    const r = subject({ facts: async () => fleet(), landsThenFails: brokenB });
    r.recorded.agents.set('s1', 'claude-c-wrapper');

    const answer = await r.service.goOn(limited('s1', 'failed', 'claude-c-wrapper'), config(), NOW);

    should(answer).deepEqual({ kind: 'not_struck' });
    should(r.recorded.moves).deepEqual([]);
  });

  it('should not move a ferret that is no longer on the struck-off login (a person moved it): it is left where they put it', async () => {
    const r = subject({ facts: async () => fleet(), landsThenFails: brokenB });
    await r.sweep(NOW, config(), ferrets(['s1']));
    r.recorded.agents.set('s1', 'claude-c-wrapper');

    const answer = await r.service.goOn(limited('s1', 'failed', 'claude-b-wrapper'), config(), NOW + MINUTE);

    should(answer.kind).equal('held');
    should(r.recorded.agents.get('s1')).equal('claude-c-wrapper');
  });

  it("should tell the owner with the login's ONE item alone (no line of the ferret beside it), naming the ferret, and keep the login out across a restart", async () => {
    const r = subject({ facts: async () => fleet(), landsThenFails: brokenB });
    await r.sweep(NOW, config(), ferrets(['s1']));
    await r.sweep(NOW + MINUTE, config(), []);

    should(r.recorded.notices).have.length(0);
    should(r.recorded.brokenRaised).have.length(1);
    should(r.recorded.brokenRaised[0]).containEql({
      login: 'claude-b-login',
      wrapper: 'claude-b-wrapper',
      ferret: 's1',
    });
    should((r.recorded.ledger as AutoMoveMemory).loginFailed?.['claude-b-login']).not.equal(undefined);

    // Ferretry starts again: a new service over the same ledger; another ferret on A is not sent to B
    const again = subject({ facts: async () => fleet(), landsThenFails: brokenB, ledger: r.recorded.ledger });
    again.recorded.agents.set('s9', 'claude-a-wrapper');
    await again.sweep(NOW + 2 * MINUTE, config(), ferrets(['s9']));

    should((again.recorded.moves as { agent: string }[]).map(move => move.agent)).deepEqual(['claude-c-wrapper']);
  });

  it.each(['failed', 'refused'] as const)(
    'should strike nothing off, tell ONCE that it was not handed its turn and send the next ferret there again when the move ends with the code %s (a start that is only slow, typing on hold, not known)',
    async code => {
      const r = subject({ facts: async () => fleet(), landsThenFails: brokenB, landsCode: code });
      const ids = ['f1', 'f2'];
      for (const id of ids) r.recorded.agents.set(id, 'claude-a-wrapper');

      await r.sweep(NOW, config(), ferrets(ids));

      should(r.recorded.notices).have.length(2);
      should(r.recorded.notices[0]?.subject).containEql('was moved to claude-b-wrapper and was not handed its turn');
      should(r.recorded.notices[0]?.subject).not.containEql('gave no sign of life');
      should((r.recorded.ledger as AutoMoveMemory).loginFailed).equal(undefined);
      should((r.recorded.moves as { agent: string }[]).map(move => move.agent)).deepEqual([
        'claude-b-wrapper',
        'claude-b-wrapper',
      ]);
    },
  );

  it('should never call a refusal from before the pane was let go a landing, wherever the ferret stands (a person moved it there)', async () => {
    const r = subject({ facts: async () => fleet(), landsThenFails: brokenB, refusedBeforeLetGo: true });

    await r.sweep(NOW, config(), ferrets(['s1']));

    should((r.recorded.ledger as AutoMoveMemory).loginFailed).equal(undefined);
    should(JSON.stringify(r.recorded.notices)).not.containEql('gave no sign of life');
  });

  it('should tell somebody, once, when B is struck off and C refuses every move without a landing (no silence)', async () => {
    const struck = subject({ facts: async () => fleet(), landsThenFails: brokenB });
    await struck.sweep(NOW, config(), ferrets(['s1']));
    const r = subject({
      facts: async () => fleet(),
      ledger: struck.recorded.ledger,
      move: () => {
        // A refusal about the login the move was going to, from before the pane was let go: no landing, and another login may take it.
        throw new MovePreflightRefusal({ code: 'failed', reason: 'the relaunch failed' }, false);
      },
    });
    r.recorded.agents.set('s2', 'claude-a-wrapper');

    await r.sweep(NOW + MINUTE, config(), ferrets(['s2']));
    await r.sweep(NOW + 20 * MINUTE, config(), ferrets(['s2']));

    // B is struck off, so C was the only login left to try: somebody is told, once (else "another login will be tried" for ever).
    should(r.recorded.notices.length).equal(1);
  });

  it('should name a struck-off login and until when in what the owner is told, and not say that no other login is set up', async () => {
    const struck = subject({ facts: async () => fleet(), landsThenFails: brokenB });
    await struck.sweep(NOW, config(), ferrets(['s1']));
    const only = subject({
      facts: async () =>
        facts({
          runtimes: [runtime('claude-a'), runtime('claude-b')],
          credentials: [
            credential('claude-a-login', { allowAutoMove: true }),
            credential('claude-b-login', { allowAutoMove: true, usage: { fiveHour: { usedPercent: 40 }, weekly: {} } }),
          ],
          tools: [tool('claude', true)],
        }),
      ledger: struck.recorded.ledger,
    });
    only.recorded.agents.set('s2', 'claude-a-wrapper');

    await only.sweep(NOW + MINUTE, config(), ferrets(['s2']));

    const told = JSON.stringify(only.recorded.notices);
    should(told).containEql('claude-b-wrapper (a ferret moved there gave no sign of life, left alone until');
    should(told).not.containEql('No other login');
  });

  it('should raise the ONE item of the owner for the login, once, and close it when the hour is over', async () => {
    const r = subject({ facts: async () => fleet(), landsThenFails: brokenB });
    const ids = ['f1', 'f2', 'f3'];
    for (const id of ids) r.recorded.agents.set(id, 'claude-a-wrapper');

    await r.sweep(NOW, config(), ferrets(ids));
    await r.sweep(NOW + MINUTE, config(), ferrets(ids.filter(id => r.recorded.agents.get(id) === 'claude-a-wrapper')));

    should(r.recorded.brokenRaised).deepEqual([
      { login: 'claude-b-login', wrapper: 'claude-b-wrapper', untilMs: NOW + HOUR, ferret: 'f1', more: 0, waits: true },
    ]);
    should(r.recorded.brokenCleared).deepEqual([]);
    const later = subject({ facts: async () => fleet(), ledger: r.recorded.ledger });
    await later.sweep(NOW + 2 * HOUR, config(), []);
    should(later.recorded.brokenCleared).deepEqual(['claude-b-login']);
  });

  // The words of the login's item are made from who waits NOW: the ferret that found it while it still waits, a count of the others, and
  // once it has gone on nothing that says a ferret has stopped.
  const twoWaitingThenRoom = (extra: Parameters<typeof subject>[0] = {}) => {
    const full = facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
      credentials: [
        credential('claude-a-login', { allowAutoMove: true }),
        credential('claude-b-login', { allowAutoMove: true, usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
        credential('claude-c-login', { allowAutoMove: true, usage: { fiveHour: { usedPercent: 99 }, weekly: {} } }),
      ],
      tools: [tool('claude', true)],
    });
    const room = { open: false };
    const r = subject({ facts: async () => (room.open ? fleet() : full), landsThenFails: brokenB, ...extra });
    return { r, room };
  };
  const wordsOf = (r: { recorded: { brokenRaised: { ferret?: string; more?: number; waits?: boolean }[] } }) =>
    r.recorded.brokenRaised.map(raised => [raised.ferret, raised.more, raised.waits]);

  it('should say after each of three ferrets that goes on, one after the other, who waits now, and that they have gone on when nobody does', async () => {
    const { r, room } = twoWaitingThenRoom();
    r.recorded.agents.set('s1', 'claude-a-wrapper');
    await r.sweep(NOW, config(), ferrets(['s1']));
    for (const id of ['s2', 's3']) r.recorded.agents.set(id, 'claude-b-wrapper');
    const ids = ['s1', 's2', 's3'];
    for (const id of ids) await r.service.goOn(limited(id, 'failed', 'claude-b-wrapper'), config(), NOW + MINUTE);
    room.open = true;

    // Act: the first goes on; the second in the same look; the third at the next look (each look begins with a sweep, as in the program)
    await r.sweep(NOW + 2 * MINUTE, config(), []);
    await r.service.goOn(limited('s1', 'failed', 'claude-b-wrapper'), config(), NOW + 2 * MINUTE);
    await r.service.goOn(limited('s2', 'failed', 'claude-b-wrapper'), config(), NOW + 2 * MINUTE);
    await r.sweep(NOW + 3 * MINUTE, config(), []);
    await r.service.goOn(limited('s3', 'failed', 'claude-b-wrapper'), config(), NOW + 3 * MINUTE);

    // Assert: never 'has stopped' of a ferret that works on C
    should(wordsOf(r)).deepEqual([
      ['s1', 0, true],
      ['s1', 1, true],
      ['s1', 2, true],
      [undefined, 2, true],
      [undefined, 1, true],
      [undefined, 0, false],
    ]);
  });

  it('should say at once that the ferret it names has gone on when the next one is looked at after it in the same look', async () => {
    const { r, room } = twoWaitingThenRoom();
    r.recorded.agents.set('s1', 'claude-a-wrapper');
    await r.sweep(NOW, config(), ferrets(['s1']));
    r.recorded.agents.set('s2', 'claude-b-wrapper');
    for (const id of ['s1', 's2'])
      await r.service.goOn(limited(id, 'failed', 'claude-b-wrapper'), config(), NOW + MINUTE);
    room.open = true;

    await r.sweep(NOW + 2 * MINUTE, config(), []);
    await r.service.goOn(limited('s1', 'failed', 'claude-b-wrapper'), config(), NOW + 2 * MINUTE);
    await r.service.goOn(limited('s2', 'failed', 'claude-b-wrapper'), config(), NOW + 2 * MINUTE);

    should(wordsOf(r)).deepEqual([
      ['s1', 0, true],
      ['s1', 1, true],
      [undefined, 1, true],
      [undefined, 0, false],
    ]);
  });

  it('should say that a ferret has gone on when a sweep moves it (not its own look), and count no more the one it names', async () => {
    const { r, room } = twoWaitingThenRoom();
    r.recorded.agents.set('s1', 'claude-a-wrapper');
    await r.sweep(NOW, config(), ferrets(['s1']));
    r.recorded.agents.set('s2', 'claude-b-wrapper');
    for (const id of ['s1', 's2'])
      await r.service.goOn(limited(id, 'failed', 'claude-b-wrapper'), config(), NOW + MINUTE);
    room.open = true;

    await r.sweep(NOW + 2 * MINUTE, config(), [limited('s2', 'rate_limited', 'claude-b-wrapper')]);

    should(r.recorded.agents.get('s2')).equal('claude-c-wrapper');
    should(wordsOf(r).at(-1)).deepEqual(['s1', 0, true]);
  });

  it('should try the same words again when Asks was away at the raise, and not take them for told', async () => {
    const asks = { away: true };
    const { r } = twoWaitingThenRoom({ brokenRaiseFails: () => asks.away });
    r.recorded.agents.set('s1', 'claude-a-wrapper');
    await r.sweep(NOW, config(), ferrets(['s1']));
    should(r.recorded.brokenRaised).have.length(0);

    // Act: Asks is back, and the ferret is looked at again
    asks.away = false;
    await r.service.goOn(limited('s1', 'failed', 'claude-b-wrapper'), config(), NOW + MINUTE);

    should(wordsOf(r)).deepEqual([['s1', 0, true]]);
  });

  it("should leave the look to the round: an owner's Yes in the middle of it takes its ferret out and nothing more", async () => {
    const yes = {
      sessionId: 's2',
      from: 'claude-b-wrapper',
      to: 'claude-c-wrapper',
      trigger: 'verdict' as const,
      episode: 'v2',
    };
    const { r, room } = twoWaitingThenRoom({
      approvals: (_id: string, _from: string, _since?: number, askId?: string) =>
        askId === undefined
          ? { open: 0, rejected: false }
          : {
              open: 1,
              rejected: false,
              approval: {
                askId: 'A1',
                at: new Date(NOW).toISOString(),
                from: 'claude-b-wrapper',
                trigger: 'verdict' as const,
              },
            },
    });
    r.recorded.agents.set('s1', 'claude-a-wrapper');
    await r.sweep(NOW, config(), ferrets(['s1']));
    for (const id of ['s2', 's3']) r.recorded.agents.set(id, 'claude-b-wrapper');
    for (const id of ['s1', 's2', 's3'])
      await r.service.goOn(limited(id, 'failed', 'claude-b-wrapper'), config(), NOW + MINUTE);
    room.open = true;
    await r.sweep(NOW + 2 * MINUTE, config(), []);

    // Act: the owner says Yes for the second one, at a clock of its own, before the round has found anybody held
    await r.service.approve(yes, config(), NOW + 2 * MINUTE + 30_000, 'A1');

    // Assert: the first is still named, and the third still counted
    should(r.recorded.agents.get('s2')).equal('claude-c-wrapper');
    should(wordsOf(r).at(-1)).deepEqual(['s1', 1, true]);
  });

  it('should count who waits at a look that found nobody held too (a ferret that a person moved on is no more in the words)', async () => {
    const { r } = twoWaitingThenRoom();
    r.recorded.agents.set('s1', 'claude-a-wrapper');
    await r.sweep(NOW, config(), ferrets(['s1']));
    for (const id of ['s2', 's3']) r.recorded.agents.set(id, 'claude-b-wrapper');
    for (const id of ['s1', 's2', 's3'])
      await r.service.goOn(limited(id, 'failed', 'claude-b-wrapper'), config(), NOW + MINUTE);

    // Act: two looks in which nobody is held (the ferrets were moved on by a person)
    await r.sweep(NOW + 2 * MINUTE, config(), []);
    await r.sweep(NOW + 3 * MINUTE, config(), []);

    should(wordsOf(r).at(-1)).deepEqual(['s1', 0, true]);
  });

  it("should not raise the login's item again beside the question while a question hides it, whoever is found waiting", async () => {
    const asks = { open: 1 };
    const full = facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
      credentials: [
        credential('claude-a-login', { allowAutoMove: true }),
        credential('claude-b-login', { allowAutoMove: true, usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
        credential('claude-c-login', { allowAutoMove: true, usage: { fiveHour: { usedPercent: 99 }, weekly: {} } }),
      ],
      tools: [tool('claude', true)],
    });
    // A second ferret stands dead on B and its question is asked; a first ferret then finds B does not start
    const r = subject({
      facts: async () => full,
      landsThenFails: brokenB,
      approvals: (_id: string, _from: string, _since?: number, askId?: string) =>
        askId === undefined ? { open: 0, rejected: false } : { open: asks.open, rejected: false },
      ledger: {
        ...EMPTY_AUTO_MOVE_MEMORY,
        sessions: {
          s2: {
            moves: [],
            proposed: {
              at: new Date(NOW).toISOString(),
              trigger: 'rate_limited' as const,
              from: 'claude-b-wrapper',
              askId: 'A9',
            },
          },
        },
      },
    });
    r.recorded.agents.set('s1', 'claude-a-wrapper');
    await r.sweep(NOW, config(), [...ferrets(['s1']), limited('s2', 'failed', 'claude-b-wrapper')]);
    await r.sweep(NOW + MINUTE, config(), [limited('s2', 'failed', 'claude-b-wrapper')]);
    should(r.recorded.brokenCleared).deepEqual(['claude-b-login']);
    const before = r.recorded.brokenRaised.length;

    // Act: another ferret is found waiting on B while the question stands
    r.recorded.agents.set('s3', 'claude-b-wrapper');
    await r.service.goOn(limited('s3', 'failed', 'claude-b-wrapper'), config(), NOW + MINUTE);

    should(r.recorded.brokenRaised).have.length(before);

    // The question is answered: the item comes back at the next look, with the words of who waits now
    asks.open = 0;
    await r.sweep(NOW + 2 * MINUTE, config(), [limited('s2', 'failed', 'claude-b-wrapper')]);
    should(r.recorded.brokenRaised).have.length(before + 1);
    should(r.recorded.brokenRaised.at(-1)).containEql({ login: 'claude-b-login', ferret: 's1' });
  });

  it("should leave an owner's Yes to the login's ONE item when it stands, and bring the card back when it does not", async () => {
    const yes = {
      sessionId: 's1',
      from: 'claude-a-wrapper',
      to: 'claude-b-wrapper',
      trigger: 'verdict' as const,
      episode: 'v1',
    };
    const approvals = () => ({
      open: 1,
      rejected: false,
      approval: {
        askId: 'A1',
        at: new Date(NOW - 60_000).toISOString(),
        from: 'claude-a-wrapper',
        trigger: 'verdict' as const,
      },
    });
    const standing = subject({ facts: async () => fleet(), landsThenFails: brokenB, approvals });
    standing.recorded.agents.set('s1', 'claude-a-wrapper');
    const away = subject({
      facts: async () => fleet(),
      landsThenFails: brokenB,
      approvals,
      brokenRaiseFails: () => true,
    });
    away.recorded.agents.set('s1', 'claude-a-wrapper');

    await standing.service.approve(yes, config(), NOW, 'A1');
    await away.service.approve(yes, config(), NOW, 'A1');
    // A second owner's Yes onto the same login counts its ferret in the same item, and says nothing of its own
    standing.recorded.agents.set('s2', 'claude-a-wrapper');
    await standing.service.approve({ ...yes, sessionId: 's2' }, config(), NOW + MINUTE, 'A1');

    should(standing.recorded.brokenRaised).have.length(2);
    should(standing.recorded.brokenRaised.at(-1)).containEql({ ferret: 's1', more: 1 });
    should(standing.recorded.notices.filter(notice => notice.title.includes('failed'))).have.length(0);
    // Where the item does not stand, the owner's Yes that failed is not left in silence: the card with the logins comes back for it (not a line)
    should(away.recorded.notices.filter(notice => notice.title.includes('failed'))).have.length(0);
  });

  it('should list the ferrets that stand at a usage limit as waiting for their login while moves between logins are switched off, until the limit resets', async () => {
    const reset = NOW + 5 * HOUR;
    const r = subject({ facts: async () => fleet() });
    const two = [
      limited('s1', 'rate_limited', 'claude-a-wrapper', reset),
      limited('s2', 'rate_limited', 'claude-a-wrapper', reset),
    ];

    await r.sweep(NOW, config({ enabled: false }), two);
    await r.sweep(NOW + MINUTE, config({ enabled: false }), two);

    // Assert: one line for each, once; nobody is moved; the words carry the reset
    should(r.recorded.notices.map(notice => notice.title)).deepEqual([
      's1 is waiting for its login',
      's2 is waiting for its login',
    ]);
    should(r.recorded.notices[0]?.facts).containEql({ kind: 'waiting', resetAtMs: reset });
    should(r.recorded.moves).have.length(0);
  });

  it('should list nobody as waiting when the Warden is off altogether, or when a ferret is not at a limit', async () => {
    const off = subject({ facts: async () => fleet() });
    const works = subject({ facts: async () => fleet() });

    await off.sweep(NOW, { ...config({ enabled: false }), enabled: false }, ferrets(['s1']));
    await works.sweep(NOW, config({ enabled: false }), [limited('s1', 'working', 'claude-a-wrapper')]);

    should(off.recorded.notices).have.length(0);
    should(works.recorded.notices).have.length(0);
  });

  it('should raise no item for a login when the move only ended with another code (a start that is only slow)', async () => {
    const r = subject({ facts: async () => fleet(), landsThenFails: brokenB, landsCode: 'failed' });

    await r.sweep(NOW, config(), ferrets(['s1']));

    should(r.recorded.brokenRaised).deepEqual([]);
  });

  it('should count the move that landed (it did happen), and not take it back out of the hour', async () => {
    const r = subject({ facts: async () => fleet(), landsThenFails: brokenB });

    await r.sweep(NOW, config(), ferrets(['s1']));

    should((r.recorded.ledger as AutoMoveMemory).sessions.s1?.moves).have.length(1);
  });
});

describe('WardenAutoMoveService: the question is a card with the logins in it, and goes when it need not be asked', () => {
  const marks = (...marked: readonly string[]) =>
    facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
      credentials: ['claude-a-login', 'claude-b-login', 'claude-c-login'].map(id =>
        credential(id, {
          ...(marked.includes(id) ? { allowAutoMove: true } : {}),
          ...(id === 'claude-a-login'
            ? {}
            : { usage: { fiveHour: { usedPercent: id === 'claude-b-login' ? 10 : 40 }, weekly: {} } }),
        }),
      ),
      tools: [tool('claude', true)],
    });

  it('should draw the card from every login that could take the ferret, the best first, a login the owner took out marked, and give the switch as the reason', async () => {
    // Arrange: only the ferret's own login is allowed; the two others are not.
    const { recorded, sweep } = subject({ facts: async () => marks('claude-a-login') });

    // Act
    await sweep();

    // Assert
    should(recorded.whys).deepEqual([{ code: 'off' }]);
    const logins = recorded.logins[0] ?? [];
    should(logins.map(login => login.wrapper)).deepEqual(['claude-b-wrapper', 'claude-c-wrapper']);
    should(logins[0]?.best).equal(true);
    should(logins.every(login => login.mark === 'taken out of automatic moves')).equal(true);
    should(logins.map(login => login.room)).deepEqual(['90% left', '60% left']);
  });

  it('should take the question back, and move by itself, once the switch it was asked about is put on', async () => {
    // Arrange: asked because the target is not allowed; then the owner allows it.
    let allowed = false;
    const first = subject({
      withdraws: true,
      facts: async () => (allowed ? marks('claude-a-login', 'claude-b-login') : marks('claude-a-login')),
    });
    await first.sweep();
    allowed = true;

    // Act
    await first.sweep(NOW + MINUTE);

    // Assert: the question is withdrawn once, and the move is made by the Warden itself.
    should(first.recorded.proposed).have.length(1);
    should(first.recorded.withdrawn.map(each => [each.sessionId, each.from])).deepEqual([['s1', 'claude-a-wrapper']]);
    should(first.recorded.moves).have.length(1);
  });
});

describe('WardenAutoMoveService: a pick that did not take comes back as the same card', () => {
  const marks = (...marked: readonly string[]) =>
    facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
      credentials: ['claude-a-login', 'claude-b-login', 'claude-c-login'].map(id =>
        credential(id, {
          ...(marked.includes(id) ? { allowAutoMove: true } : {}),
          ...(id === 'claude-a-login' ? {} : { usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
        }),
      ),
      tools: [tool('claude', true)],
    });

  it('should take the card back after a refused pick, and ask again with that login marked "just failed" and the reason in the first line', async () => {
    // Arrange: asked because the target is not allowed; the owner picks claude-c, and the move does not take.
    const r = subject({
      withdraws: true,
      holdAfter: true,
      facts: async () => marks('claude-a-login'),
      move: () => {
        throw new MovePreflightRefusal({ code: 'failed', reason: 'the pane is not at a prompt' });
      },
    });
    await r.sweep();
    const [first] = r.recorded.proposed;
    if (first === undefined) throw new Error('nothing was asked');
    r.recorded.afters.length = 0;

    // Act: the owner picks; it fails
    const refused = await r.service.approve(first, config(), NOW, 'A1', 'claude-c-wrapper');
    for (const action of r.recorded.afters.splice(0)) action();
    for (let turn = 0; turn < 30; turn += 1) await new Promise<void>(done => setImmediate(done));

    // Assert
    should(typeof refused === 'object' && 'refused' in refused).equal(true);
    should(r.recorded.withdrawn).have.length(1);
    // The old card went only when the new one stood: two questions stood at that moment.
    should(r.recorded.withdrawn[0]?.standing).equal(2);
    should(r.recorded.proposed).have.length(2);
    should(r.recorded.proposed[1]?.episode).match(/-soft-f1$/u);
    should(r.recorded.logins[1]?.find(login => login.wrapper === 'claude-c-wrapper')?.mark).equal('just failed');
    should(r.recorded.ranOut[1]).containEql('The move to claude-c-wrapper did not work');
    should(r.recorded.ranOut[1]).containEql('the pane is not at a prompt');
  });
});

describe('WardenAutoMoveService: the switch "and the other ferrets on this login too"', () => {
  const RESET_AT = NOW + 5 * HOUR;
  const marks = () =>
    facts({
      runtimes: [runtime('claude-a'), runtime('claude-b')],
      credentials: ['claude-a-login', 'claude-b-login'].map(id =>
        credential(id, {
          ...(id === 'claude-a-login' ? { allowAutoMove: true } : {}),
          ...(id === 'claude-a-login' ? {} : { usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
        }),
      ),
      tools: [tool('claude', true)],
    });
  const two = () => ['f1', 'f2'].map(id => limited(id, 'rate_limited', 'claude-a-wrapper', RESET_AT));

  it('should move the other ferrets of the login by themselves, each once, after a pick made for them too', async () => {
    // Arrange: two ferrets at one limit, ONE question
    const r = subject({ facts: async () => marks() });
    for (const id of ['f1', 'f2']) r.recorded.agents.set(id, 'claude-a-wrapper');
    await r.sweep(NOW, config(), two());
    const [first] = r.recorded.proposed;
    if (first === undefined) throw new Error('nothing was asked');
    should(r.recorded.proposed).have.length(1);

    // Act: the owner picks the login WITH the others
    await r.service.approve(first, config(), NOW, 'A1', 'claude-b-wrapper', true);
    // The next look: the other ferret is still on the login (Asks holds nothing about it).
    const next = subject({
      facts: async () => marks(),
      ledger: r.recorded.ledger,
      approvals: async () => ({ open: 0, rejected: false }),
    });
    next.recorded.agents.set('f2', 'claude-a-wrapper');
    await next.sweep(NOW + MINUTE, config(), [limited('f2', 'rate_limited', 'claude-a-wrapper', RESET_AT)]);

    // Assert: it went to the same login, with no question of its own
    should(r.recorded.moves.map(move => move.sessionId)).deepEqual(['f1']);
    should(next.recorded.moves.map(move => move.sessionId)).deepEqual(['f2']);
    should(next.recorded.proposed).deepEqual([]);
  });

  it('should leave the others alone after a pick made for this ferret only', async () => {
    const r = subject({ facts: async () => marks() });
    for (const id of ['f1', 'f2']) r.recorded.agents.set(id, 'claude-a-wrapper');
    await r.sweep(NOW, config(), two());
    const [first] = r.recorded.proposed;
    if (first === undefined) throw new Error('nothing was asked');

    await r.service.approve(first, config(), NOW, 'A1', 'claude-b-wrapper');
    const next = subject({
      facts: async () => marks(),
      ledger: r.recorded.ledger,
      approvals: async () => ({ open: 0, rejected: false }),
    });
    next.recorded.agents.set('f2', 'claude-a-wrapper');
    await next.sweep(NOW + MINUTE, config(), [limited('f2', 'rate_limited', 'claude-a-wrapper', RESET_AT)]);

    // Assert: it is asked about on its own, and not moved
    should(next.recorded.moves).deepEqual([]);
  });
});

describe('WardenAutoMoveService: "and the other ferrets" holds for every ferret, whatever the spread says', () => {
  const marks = () =>
    facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c'), runtime('claude-d')],
      credentials: ['claude-a-login', 'claude-b-login', 'claude-c-login', 'claude-d-login'].map(id =>
        credential(id, {
          ...(id === 'claude-a-login' ? { allowAutoMove: true } : {}),
          ...(id === 'claude-a-login'
            ? {}
            : {
                usage: {
                  fiveHour: { usedPercent: { 'claude-b-login': 10, 'claude-c-login': 11, 'claude-d-login': 12 }[id] },
                  weekly: {},
                },
              }),
        }),
      ),
      tools: [tool('claude', true)],
    });
  const RESET_AT = NOW + 5 * HOUR;

  it('should move all four ferrets to the login that was picked, with ONE question in all, when three logins are nearly alike', async () => {
    // Arrange: four ferrets at one limit, one question; the owner picks the best login for all
    const ids = ['f1', 'f2', 'f3', 'f4'];
    const r = subject({ facts: async () => marks() });
    for (const id of ids) r.recorded.agents.set(id, 'claude-a-wrapper');
    const fleet = ids.map(id => limited(id, 'rate_limited', 'claude-a-wrapper', RESET_AT));
    await r.sweep(NOW, config(), fleet);
    const [first] = r.recorded.proposed;
    if (first === undefined) throw new Error('nothing was asked');
    await r.service.approve(first, config(), NOW, 'A1', 'claude-b-wrapper', true);

    // Act
    const next = subject({
      facts: async () => marks(),
      ledger: r.recorded.ledger,
      approvals: async () => ({ open: 0, rejected: false }),
    });
    for (const id of ids.slice(1)) next.recorded.agents.set(id, 'claude-a-wrapper');
    await next.sweep(
      NOW + MINUTE,
      config(),
      ids.slice(1).map(id => limited(id, 'rate_limited', 'claude-a-wrapper', RESET_AT)),
    );

    // Assert: each of the others went to the SAME login, none was asked
    should(next.recorded.moves.map(move => move.agent)).deepEqual([
      'claude-b-wrapper',
      'claude-b-wrapper',
      'claude-b-wrapper',
    ]);
    should(next.recorded.proposed).deepEqual([]);
  });
});

describe('WardenAutoMoveService: a refusal about the ferret is said, and the card stays', () => {
  it('should not mark a login "just failed" nor take the card back when the owner has something open on the ferret', async () => {
    const marksOff = () =>
      facts({
        runtimes: [runtime('claude-a'), runtime('claude-b')],
        credentials: ['claude-a-login', 'claude-b-login'].map(id =>
          credential(id, {
            ...(id === 'claude-a-login'
              ? { allowAutoMove: true }
              : { usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
          }),
        ),
        tools: [tool('claude', true)],
      });
    let held = false;
    const r = subject({
      withdraws: true,
      holdAfter: true,
      facts: async () => marksOff(),
      holdFor: () => (held ? 'a card of yours is open on it' : undefined),
    });
    await r.sweep();
    const [first] = r.recorded.proposed;
    if (first === undefined) throw new Error('nothing was asked');
    r.recorded.afters.length = 0;
    held = true;

    const refused = await r.service.approve(first, config(), NOW, 'A1', 'claude-b-wrapper');

    should(typeof refused === 'object' && 'refused' in refused).equal(true);
    should(JSON.stringify(refused)).containEql('pick again');
    should(r.recorded.afters).have.length(0);
    should(r.recorded.withdrawn).have.length(0);
  });
});

describe('WardenAutoMoveService: the card after a failure and at a dead end', () => {
  const two = (usedPercent: number) =>
    facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
      credentials: ['claude-a-login', 'claude-b-login', 'claude-c-login'].map(id =>
        credential(id, {
          ...(id === 'claude-a-login' ? { allowAutoMove: true } : {}),
          ...(id === 'claude-a-login'
            ? {}
            : {
                usage: {
                  fiveHour: { usedPercent: id === 'claude-b-login' ? usedPercent : usedPercent + 5 },
                  weekly: {},
                },
              }),
        }),
      ),
      tools: [tool('claude', true)],
    });

  it('should never recommend the login that just failed: it goes to the end of the list and the card is about the next one', async () => {
    const r = subject({
      withdraws: true,
      holdAfter: true,
      facts: async () => two(10),
      move: () => {
        throw new MovePreflightRefusal({ code: 'failed', reason: 'the pane is not at a prompt' });
      },
    });
    await r.sweep();
    const [first] = r.recorded.proposed;
    if (first === undefined) throw new Error('nothing was asked');
    r.recorded.afters.length = 0;

    await r.service.approve(first, config(), NOW, 'A1', first.to);
    for (const action of r.recorded.afters.splice(0)) action();
    for (let turn = 0; turn < 30; turn += 1) await new Promise<void>(done => setImmediate(done));

    should(r.recorded.proposed).have.length(2);
    should(r.recorded.proposed[1]?.to).equal('claude-c-wrapper');
    const logins = r.recorded.logins[1] ?? [];
    should(logins.map(login => login.wrapper)).deepEqual(['claude-c-wrapper', 'claude-b-wrapper']);
    should(logins[0]?.best).equal(true);
    should(logins[1]?.mark).equal('just failed');
    should(logins[1]?.best).equal(undefined);
  });

  it('should ask with the card, listing what is left, when every login is under the room the settings ask for', async () => {
    // Arrange: 92% used and 87% used, the settings ask for 20% left
    const r = subject({ facts: async () => two(92) });

    // Act
    await r.sweep(NOW, config({ minHeadroomPercent: 20 }));

    // Assert: a question, not only a notice
    should(r.recorded.proposed).have.length(1);
    should(r.recorded.whys[0]).deepEqual({ code: 'room' });
    should((r.recorded.logins[0] ?? []).map(login => login.room)).deepEqual(['8% left', '3% left']);
  });
});

describe('WardenAutoMoveService: the card in a dead end, and after a failure', () => {
  const lefts = (b: number, c: number, d: number, allowed = true) =>
    facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c'), runtime('claude-d')],
      credentials: ['claude-a-login', 'claude-b-login', 'claude-c-login', 'claude-d-login'].map(id =>
        credential(id, {
          ...(allowed || id === 'claude-a-login' ? { allowAutoMove: true } : {}),
          ...(id === 'claude-a-login'
            ? {}
            : {
                usage: {
                  fiveHour: {
                    usedPercent: 100 - { 'claude-b-login': b, 'claude-c-login': c, 'claude-d-login': d }[id]!,
                  },
                  weekly: {},
                },
              }),
        }),
      ),
      tools: [tool('claude', true)],
    });
  const RESET_AT = NOW + 5 * HOUR;
  const four = () => ['f1', 'f2', 'f3', 'f4'].map(id => limited(id, 'rate_limited', 'claude-a-wrapper', RESET_AT));

  it('should move all four ferrets to the login picked for all when every login is under the room the settings ask for', async () => {
    // Arrange: 12, 10 and 8 percent left, 20 asked for; one question; the owner picks the best for all
    const settings = config({ minHeadroomPercent: 20 });
    const r = subject({ facts: async () => lefts(12, 10, 8) });
    for (const id of ['f1', 'f2', 'f3', 'f4']) r.recorded.agents.set(id, 'claude-a-wrapper');
    await r.sweep(NOW, settings, four());
    const [first] = r.recorded.proposed;
    if (first === undefined) throw new Error('nothing was asked');
    should(r.recorded.whys[0]).deepEqual({ code: 'room' });
    await r.service.approve(first, settings, NOW, 'A1', first.to, true);

    // Act
    const next = subject({
      facts: async () => lefts(12, 10, 8),
      ledger: r.recorded.ledger,
      approvals: async () => ({ open: 0, rejected: false }),
    });
    for (const id of ['f2', 'f3', 'f4']) next.recorded.agents.set(id, 'claude-a-wrapper');
    await next.sweep(NOW + MINUTE, settings, four().slice(1));

    // Assert: all went to the login picked, and nobody was asked again
    should(next.recorded.moves.map(move => move.agent)).deepEqual([first.to, first.to, first.to]);
    should(next.recorded.proposed).deepEqual([]);
  });

  it('should take no place on the card for a login with nothing left (1 and 2 percent)', async () => {
    const r = subject({ facts: async () => lefts(2, 1, 15) });

    await r.sweep(NOW, config({ minHeadroomPercent: 20 }));

    should((r.recorded.logins[0] ?? []).map(login => login.wrapper)).deepEqual(['claude-d-wrapper']);
  });

  it('should keep the old card when the new one could not be raised', async () => {
    const r = subject({
      withdraws: true,
      holdAfter: true,
      facts: async () => lefts(50, 40, 30, false),
      propose: proposal => (/-f\d/u.test(proposal.episode) ? { refused: 'the board is full' } : 'raised'),
      move: () => {
        throw new MovePreflightRefusal({ code: 'failed', reason: 'the pane is not at a prompt' });
      },
    });
    await r.sweep();
    const [first] = r.recorded.proposed;
    if (first === undefined) throw new Error('nothing was asked');
    r.recorded.afters.length = 0;

    await r.service.approve(first, config(), NOW, 'A1', first.to);
    for (const action of r.recorded.afters.splice(0)) action();
    for (let turn = 0; turn < 30; turn += 1) await new Promise<void>(done => setImmediate(done));

    should(r.recorded.withdrawn).have.length(0);
  });

  it('should keep the reason of a dead-end card when it comes back after a failure, and mark the login that has the most room', async () => {
    const settings = config({ minHeadroomPercent: 20 });
    const r = subject({
      withdraws: true,
      holdAfter: true,
      facts: async () => lefts(12, 10, 8),
      move: () => {
        throw new MovePreflightRefusal({ code: 'failed', reason: 'the pane is not at a prompt' });
      },
    });
    await r.sweep(NOW, settings);
    const [first] = r.recorded.proposed;
    if (first === undefined) throw new Error('nothing was asked');
    r.recorded.afters.length = 0;

    await r.service.approve(first, settings, NOW, 'A1', first.to);
    for (const action of r.recorded.afters.splice(0)) action();
    for (let turn = 0; turn < 30; turn += 1) await new Promise<void>(done => setImmediate(done));

    should(r.recorded.whys[1]).deepEqual({ code: 'room' });
    should(r.recorded.proposed[1]?.episode).match(/-soft-f1$/u);
    const logins = r.recorded.logins[1] ?? [];
    should(logins.at(-1)?.wrapper).equal(first.to);
    should(logins.at(-1)?.mark).equal('just failed');
    should(logins.find(login => login.mostRoom === true)?.wrapper).equal(first.to);
    should(logins.find(login => login.best === true)?.wrapper).not.equal(first.to);
  });
});

describe('WardenAutoMoveService: a move that LANDS and then fails', () => {
  const logins = (b: number, c: number, allowedB = true) =>
    facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
      credentials: ['claude-a-login', 'claude-b-login', 'claude-c-login'].map(id =>
        credential(id, {
          ...(id === 'claude-a-login' || allowedB ? { allowAutoMove: true as const } : {}),
          ...(id === 'claude-a-login'
            ? {}
            : { usage: { fiveHour: { usedPercent: 100 - (id === 'claude-b-login' ? b : c) }, weekly: {} } }),
        }),
      ),
      tools: [tool('claude', true)],
    });
  const settle = async (r: { recorded: { afters: (() => void)[] } }): Promise<void> => {
    for (const action of r.recorded.afters.splice(0)) action();
    for (let turn = 0; turn < 40; turn += 1) await new Promise<void>(done => setImmediate(done));
  };

  it('should draw the card from where the ferret stands after a pick that landed and failed, and take the old card away', async () => {
    // Arrange: A is full, B (best) fails at its start, C is good
    const r = subject({
      withdraws: true,
      holdAfter: true,
      facts: async () => logins(60, 40, false),
      landsThenFails: 'its new turn could not be typed into its pane',
    });
    await r.sweep();
    const [first] = r.recorded.proposed;
    if (first === undefined) throw new Error('nothing was asked');
    r.recorded.afters.length = 0;

    // Act: the person picks B
    const answer = await r.service.approve(first, config(), NOW, 'A1', 'claude-b-wrapper');
    await settle(r);

    // Assert: the press says it did not take; ONE new card stands, from B; the old one went
    should(answer).have.property('refused');
    should(r.recorded.agents.get('s1')).equal('claude-b-wrapper');
    const second = r.recorded.proposed[1];
    should(second?.from).equal('claude-b-wrapper');
    should(r.open()).equal(1);
    const card = r.recorded.logins[1] ?? [];
    should(card.map(login => login.wrapper)).deepEqual(['claude-c-wrapper', 'claude-a-wrapper']);
    should(card.find(login => login.best === true)?.wrapper).equal('claude-c-wrapper');
    should(card.find(login => login.back === true)?.wrapper).equal('claude-a-wrapper');
  });

  it('should not recommend to ANOTHER ferret the login a move just failed onto, and should mark it', async () => {
    // Arrange: two ferrets on the full login; the first is sent to B, and B fails at its start
    const r = subject({
      withdraws: true,
      holdAfter: true,
      facts: async () => logins(60, 40, false),
      landsThenFails: 'the claude of the login ended at its start',
      landsCode: 'ended_at_start',
    });
    r.recorded.agents.set('s2', 'claude-a-wrapper');
    await r.sweep();
    const [first] = r.recorded.proposed;
    if (first === undefined) throw new Error('nothing was asked');
    await r.service.approve(first, config(), NOW, 'A1', 'claude-b-wrapper');
    await settle(r);

    // Act: the person answers the first ferret's new card (it is gone from the ledger), and the second ferret is asked about a minute later
    const kept = r.recorded.ledger as { sessions: Record<string, unknown> };
    const { s1: _answered, ...others } = kept.sessions;
    const next = subject({
      withdraws: true,
      facts: async () => logins(60, 40, false),
      ledger: { ...kept, sessions: others },
      approvals: async () => ({ open: 0, rejected: false }),
    });
    next.recorded.agents.set('s2', 'claude-a-wrapper');
    await next.sweep(NOW + MINUTE, config(), [limited('s2', 'rate_limited', 'claude-a-wrapper', NOW + 5 * HOUR)]);

    // Assert: B is marked and last, C is the one recommended
    const card = next.recorded.logins[0] ?? [];
    should(card.find(login => login.best === true)?.wrapper).equal('claude-c-wrapper');
    should(card.at(-1)?.wrapper).equal('claude-b-wrapper');
    should(card.at(-1)?.mark).equal('just failed');
  });

  it('should send nobody else to a login a move landed on and failed on, and not the same ferret again once it is put back', async () => {
    // Arrange: four ferrets on the full login; B is the best and broken; C is good; both logins allowed, so the Warden moves them itself
    const ids = ['f1', 'f2', 'f3', 'f4'];
    const r = subject({
      withdraws: true,
      holdAfter: true,
      facts: async () => logins(60, 40),
      landsThenFails: agent =>
        agent === 'claude-b-wrapper' ? 'the claude of the login ended at its start' : undefined,
    });
    for (const id of ids) r.recorded.agents.set(id, 'claude-a-wrapper');
    const all = () => ids.map(id => limited(id, 'rate_limited', 'claude-a-wrapper', NOW + 5 * HOUR));

    // Act
    await r.sweep(NOW, config(), all());
    await settle(r);

    // Assert: only the first was ever sent to B; the others did not follow it there
    should(r.recorded.moves.filter(move => move.agent === 'claude-b-wrapper')).have.length(1);

    // Act: the person puts the first one back on A; the next look must not send it to B again
    r.recorded.agents.set('f1', 'claude-a-wrapper');
    await r.sweep(NOW + MINUTE, config(), all());
    await settle(r);

    should(r.recorded.moves.filter(move => move.agent === 'claude-b-wrapper')).have.length(1);
  });

  it('should try the card again at the next look when the logins could not be read a moment after the failure', async () => {
    const down = { now: false };
    const r = subject({
      withdraws: true,
      holdAfter: true,
      facts: async () => {
        if (down.now) throw new Error('the logins are busy');
        return logins(60, 40, false);
      },
      // The logins go away a moment AFTER the move (it is read again only when the card is drawn)
      move: () => {
        down.now = true;
      },
      landsThenFails: 'its new turn could not be typed into its pane',
    });
    await r.sweep();
    const [first] = r.recorded.proposed;
    if (first === undefined) throw new Error('nothing was asked');
    r.recorded.afters.length = 0;

    await r.service.approve(first, config(), NOW, 'A1', 'claude-b-wrapper');
    await settle(r);
    should(r.recorded.proposed).have.length(1);
    down.now = false;
    // s1 stands on B (alive in the fleet: a ferret that is not in the fleet is pruned with its card)
    await r.sweep(NOW + MINUTE, config(), [limited('s1', 'running', 'claude-b-wrapper')]);

    should(r.recorded.proposed).have.length(2);
    should(r.recorded.proposed[1]?.from).equal('claude-b-wrapper');
  });

  /** The pick of B fails on the way: the card is to be drawn again from where the ferret stands (B), `hook` is what happens to the world a moment after. */
  const pickFails = async (
    hook: {
      readonly down?: { now: boolean };
      readonly hold?: { now: boolean };
      readonly boom?: { now: boolean };
      readonly resetAt?: number;
    } = {},
    seed: Record<string, unknown> = {},
    settleAtOnce = true,
  ) => {
    const kept: { ledger?: () => unknown } = {};
    const r = subject({
      withdraws: true,
      holdAfter: true,
      ...(hook.boom === undefined
        ? {}
        : {
            readLedger: () => {
              if (hook.boom?.now === true) throw new Error('the file is away');
              return kept.ledger?.();
            },
          }),
      facts: async () => {
        if (hook.down?.now === true) throw new Error('the logins are busy');
        return logins(60, 40, false);
      },
      ...(hook.hold === undefined
        ? {}
        : { propose: () => (hook.hold?.now === true ? { refused: 'Asks is away' } : ('raised' as const)) }),
      move: () => {
        if (hook.down !== undefined) hook.down.now = true;
        if (hook.hold !== undefined) hook.hold.now = true;
      },
      landsThenFails: 'its new turn could not be typed into its pane',
      ...seed,
    });
    kept.ledger = () => r.recorded.ledger;
    await r.sweep(NOW, config(), [limited('s1', 'rate_limited', 'claude-a-wrapper', hook.resetAt)]);
    const [first] = r.recorded.proposed;
    if (first === undefined) throw new Error('nothing was asked');
    r.recorded.afters.length = 0;
    await r.service.approve(first, config(), NOW, 'A1', 'claude-b-wrapper');
    if (settleAtOnce) await settle(r);
    return r;
  };
  const onB = [limited('s1', 'running', 'claude-b-wrapper')];

  it('should tell the owner on the notice, after three looks that could not draw the card, and ask no more', async () => {
    const down = { now: false };
    const r = await pickFails({ down });

    for (const n of [1, 2, 3, 4, 5]) await r.sweep(NOW + n * MINUTE, config(), onB);

    should(r.recorded.proposed).have.length(1);
    should(r.recorded.notices.filter(notice => notice.title.includes('failed'))).have.length(1);
    should(r.recorded.journal).containEql('fleet.warden_landed_card_missed');
  });

  it('should draw no card for a ferret that a person put back on its old login meanwhile, and forget the failed move', async () => {
    const down = { now: false };
    const r = await pickFails({ down });
    r.recorded.agents.set('s1', 'claude-a-wrapper');

    await r.sweep(NOW + MINUTE, config(), [limited('s1', 'running', 'claude-a-wrapper')]);
    down.now = false;
    r.recorded.agents.set('s1', 'claude-b-wrapper');
    await r.sweep(NOW + 2 * MINUTE, config(), onB);

    should(r.recorded.proposed).have.length(1);
    should(r.recorded.notices.filter(notice => notice.title.includes('failed'))).have.length(0);
  });

  it('should not draw a second card when the first was raised but the note of it was not written, and leave the request to the ordinary look', async () => {
    // Arrange: the write that would forget the failed move is refused once; the card itself stands in Asks
    const gate = { refuse: false };
    const r = await pickFails(
      {},
      { writeRefused: (memory: AutoMoveMemory) => gate.refuse && memory.sessions.s1?.landed === undefined },
      false,
    );
    gate.refuse = true;
    await settle(r);
    const cards = r.recorded.proposed.length;
    gate.refuse = false;

    // Act
    await r.sweep(NOW + MINUTE, config(), onB);

    // Assert: no second card for it at that look, and the failed move is forgotten
    should(r.recorded.proposed).have.length(cards);
    should((r.recorded.ledger as AutoMoveMemory).sessions.s1?.landed).equal(undefined);
  });

  it('should leave a ferret that died on the login its card was drawn for to that card: nobody moves it meanwhile', async () => {
    const r = await pickFails(
      {},
      { landsThenFails: 'the claude of the login ended at its start', landsCode: 'ended_at_start' },
    );
    await r.sweep(NOW + MINUTE, config(), onB);
    should(r.recorded.proposed).have.length(2);

    const answer = await r.service.goOn(limited('s1', 'failed', 'claude-b-wrapper'), config(), NOW + 2 * MINUTE);

    should(answer.kind).equal('held');
    should(answer.kind === 'held' ? answer.reason : '').containEql('asked where it goes');
  });

  it('should swallow an error while the card is drawn a moment after the failure, and draw it at the next look', async () => {
    const boom = { now: false };
    const r = await pickFails({ boom }, {}, false);
    boom.now = true;
    for (const action of r.recorded.afters.splice(0)) action();
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    boom.now = false;

    await r.sweep(NOW + MINUTE, config(), onB);

    should(r.recorded.proposed).have.length(2);
  });

  it('should say on the card after a failure what is true first, that the login did not start, and where the ferret came from is full until it fills again', async () => {
    const r = await pickFails(
      { resetAt: NOW + 3 * HOUR },
      { landsThenFails: 'the claude of the login ended at its start', landsCode: 'ended_at_start' },
    );

    const words = r.recorded.ranOut.at(-1);
    const card = r.recorded.logins.at(-1) ?? [];

    should(words).equal('claude-b-wrapper did not start.');
    should(card.find(login => login.back === true)?.room).startWith('full, fills again at ');
  });

  it('should list, on the card after a failure, four answers: the login it may go to, the one it left (full until), the switch, and "Leave it here" that names the login that did not start', async () => {
    const r = await pickFails(
      { resetAt: NOW + 3 * HOUR },
      { landsThenFails: 'the claude of the login ended at its start', landsCode: 'ended_at_start' },
    );

    const card = r.recorded.whys.length > 0 ? r.recorded.logins.at(-1) : undefined;
    const words = proposalWords(
      {
        sessionId: 's1',
        from: 'claude-b-wrapper',
        to: 'claude-c-wrapper',
        trigger: 'rate_limited',
        episode: 'r1-soft-f1',
      },
      'Willow',
      'claude-a-wrapper hit its usage limit',
      undefined,
      1,
      'claude-b-wrapper did not start.',
      undefined,
      card,
      'claude-a-wrapper',
    );

    // The login it left is full until its reset: it is no pick (it could not take the ferret back), and the card says when it fills again
    should(words.options?.map(option => option.label)).deepEqual([
      'claude-c-wrapper',
      'claude-c-wrapper and the other ferret',
      'Leave it here',
    ]);
    should(words.options?.at(-1)?.description).containEql('claude-b-wrapper, which did not start');
    should(words.details?.join('\n')).containEql('claude-a-wrapper is full, fills again at');
  });

  it("should mark the login that just failed on every ferret's card by the LOGIN, also where a second runtime of it stands in the list", async () => {
    // Arrange: B has two runtimes on one login; the pick of B fails; the second ferret is asked about later
    const two = () =>
      facts({
        runtimes: [
          runtime('claude-a'),
          runtime('claude-b'),
          runtime('claude-b2', { credential: { id: 'claude-b-login', store: 'ferretry' } }),
          runtime('claude-c'),
        ],
        credentials: ['claude-a-login', 'claude-b-login', 'claude-c-login'].map(id =>
          credential(id, {
            ...(id === 'claude-a-login' ? { allowAutoMove: true as const } : {}),
            ...(id === 'claude-a-login'
              ? {}
              : { usage: { fiveHour: { usedPercent: id === 'claude-b-login' ? 40 : 60 }, weekly: {} } }),
          }),
        ),
        tools: [tool('claude', true)],
      });
    const r = subject({
      withdraws: true,
      holdAfter: true,
      facts: async () => two(),
      landsThenFails: 'the claude of the login ended at its start',
      landsCode: 'ended_at_start',
    });
    r.recorded.agents.set('s2', 'claude-a-wrapper');
    await r.sweep(NOW, config(), [limited('s1'), limited('s2')]);
    const [first] = r.recorded.proposed;
    if (first === undefined) throw new Error('nothing was asked');
    r.recorded.afters.length = 0;
    await r.service.approve(first, config(), NOW, 'A1', 'claude-b-wrapper');
    await settle(r);

    // Act: the first ferret is gone (its question with it); a minute later the other one is asked about
    await r.sweep(NOW + MINUTE, config(), [limited('s1', 'running', 'claude-b-wrapper'), limited('s2')]);
    await r.sweep(NOW + 2 * MINUTE, config(), [limited('s2')]);

    // Assert: on its card the login of B is marked once, whichever runtime the line names, and last
    const card = r.recorded.logins.at(-1) ?? [];
    const failed = card.filter(login => login.mark === 'just failed');
    should(failed).have.length(1);
    should(card.at(-1)?.mark).equal('just failed');
    should(card.find(login => login.best === true)?.wrapper).equal('claude-c-wrapper');
  });

  it('should not call a login that LIVES dead: no login struck off, words that are true, a word to it lets it go on, and the lead told it was not handed its turn', async () => {
    const r = await pickFails(
      {},
      { landsThenFails: 'the ferret was relaunched, but its new turn could not be typed into its pane' },
    );

    should((r.recorded.ledger as AutoMoveMemory).loginFailed).equal(undefined);
    should(r.recorded.ranOut.at(-1)).equal('It stands on claude-b-wrapper now and was not handed its turn.');
    should(r.recorded.brokenRaised).have.length(0);
    const words = proposalWords(
      {
        sessionId: 's1',
        from: 'claude-b-wrapper',
        to: 'claude-c-wrapper',
        trigger: 'rate_limited',
        episode: 'r1-soft-f1',
      },
      'Willow',
      'claude-a-wrapper hit its usage limit',
      undefined,
      0,
      r.recorded.ranOut.at(-1),
      undefined,
      r.recorded.logins.at(-1),
      'claude-a-wrapper',
    );
    should(words.why).equal('It stands on claude-b-wrapper now and was not handed its turn.');
    should(words.options?.at(-1)?.description).equal('It stays on claude-b-wrapper; a word to it lets it go on.');
    const told = r.recorded.leads.filter(lead => lead.cause.kind === 'cannot_move').at(-1)?.cause;
    should((told as { why?: { landed?: string } }).why?.landed).equal('unfed');
    // The owner has the card: the lead is told, and no second line about the same ferret stands on the owner's list
    should(r.recorded.leads.filter(lead => lead.cause.kind === 'cannot_move').at(-1)?.leadOnly).equal(true);
  });

  it('should tell the lead that the ferret ended at its start there when the login is proved dead', async () => {
    const r = await pickFails(
      {},
      { landsThenFails: 'the claude of the login ended at its start', landsCode: 'ended_at_start' },
    );

    const told = r.recorded.leads.filter(lead => lead.cause.kind === 'cannot_move').at(-1)?.cause;
    should((told as { why?: { landed?: string } }).why?.landed).equal('ended');
    should(Object.keys((r.recorded.ledger as AutoMoveMemory).loginFailed ?? {})).deepEqual(['claude-b-login']);
  });

  const nearlyFull = () =>
    facts({
      runtimes: [runtime('claude-a'), runtime('claude-b')],
      credentials: ['claude-a-login', 'claude-b-login'].map(id =>
        credential(id, {
          allowAutoMove: true,
          ...(id === 'claude-a-login' ? {} : { usage: { fiveHour: { usedPercent: 92 }, weekly: {} } }),
        }),
      ),
      tools: [tool('claude', true)],
    });

  it('should bring the card back, with the reason, when "put it back" is refused because that login is still full', async () => {
    const full = () =>
      facts({
        runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
        credentials: ['claude-a-login', 'claude-b-login', 'claude-c-login'].map(id =>
          credential(id, {
            allowAutoMove: true,
            usage: {
              fiveHour: { usedPercent: id === 'claude-a-login' ? 100 : id === 'claude-b-login' ? 40 : 60 },
              weekly: {},
            },
          }),
        ),
        tools: [tool('claude', true)],
      });
    const world = { full: false };
    const r = await pickFails(
      { resetAt: NOW + 3 * HOUR },
      {
        facts: async () => (world.full ? full() : logins(60, 40, false)),
        landsThenFails: 'the claude of the login ended at its start',
        landsCode: 'ended_at_start',
      },
    );
    world.full = true;
    await r.sweep(NOW + MINUTE, config(), onB);
    const cards = r.recorded.proposed.length;
    const second = r.recorded.proposed.at(-1);
    if (second === undefined) throw new Error('no second card');

    await r.service.approve(second, config(), NOW + 2 * MINUTE, 'A2', 'claude-a-wrapper');
    await settle(r);
    await r.sweep(NOW + 3 * MINUTE, config(), onB);

    should(r.recorded.proposed.length).be.above(cards);
    const card = r.recorded.logins.at(-1) ?? [];
    should(card.map(login => login.wrapper)).deepEqual(['claude-c-wrapper', 'claude-a-wrapper']);
    should(card.find(login => login.back === true)?.full).equal(true);
    should(r.recorded.ranOut.at(-1)).startWith(
      'The move to claude-a-wrapper did not work: claude-a-wrapper cannot take it now.',
    );
    should(r.recorded.ranOut.at(-1)).not.containEql('is hit');
    should(r.recorded.ranOut.at(-1)).not.containEql('Z)');
  });

  const refusedPutBack = async (options: Record<string, unknown> = {}) => {
    const world = { full: false };
    const r = await pickFails(
      { resetAt: NOW + 3 * HOUR },
      {
        facts: async () =>
          world.full
            ? facts({
                runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
                credentials: ['claude-a-login', 'claude-b-login', 'claude-c-login'].map(id =>
                  credential(id, {
                    allowAutoMove: true,
                    usage: {
                      fiveHour: { usedPercent: id === 'claude-a-login' ? 100 : id === 'claude-b-login' ? 40 : 60 },
                      weekly: {},
                    },
                  }),
                ),
                tools: [tool('claude', true)],
              })
            : logins(60, 40, false),
        landsThenFails: 'the claude of the login ended at its start',
        landsCode: 'ended_at_start',
        ...options,
      },
    );
    world.full = true;
    await r.sweep(NOW + MINUTE, config(), onB);
    const second = r.recorded.proposed.at(-1);
    if (second === undefined) throw new Error('no second card');
    await r.service.approve(second, config(), NOW + 2 * MINUTE, 'A2', 'claude-a-wrapper');
    return r;
  };

  it('should say in the journal why a refused pick could not bring the card back: the ferret went to another login', async () => {
    const r = await refusedPutBack();
    r.recorded.agents.set('s1', 'claude-c-wrapper');

    await settle(r);

    should(r.recorded.journal).containEql('fleet.warden_card_back_gave_up');
  });

  it('should say in the journal why a refused pick could not bring the card back: the question is gone', async () => {
    // Arrange: a first question; the login the owner picks is not there any more when they press, and the question has gone meanwhile
    const vanish = { now: false };
    const r = subject({ withdraws: true, holdAfter: true, vanish, facts: async () => logins(60, 40, false) });
    await r.sweep(NOW, config(), [limited('s1', 'rate_limited', 'claude-a-wrapper')]);
    const [first] = r.recorded.proposed;
    if (first === undefined) throw new Error('nothing was asked');
    r.recorded.afters.length = 0;

    // Act
    await r.service.approve(first, config(), NOW, 'A1', 'claude-z-wrapper');
    vanish.now = true;
    await settle(r);

    // Assert
    should(r.recorded.journal).containEql('fleet.warden_card_back_gave_up');
  });

  it('should ask nothing of a ferret first seen after its limit has reset, and resume it', async () => {
    const r = subject({ withdraws: true, holdAfter: true, facts: async () => nearlyFull() });

    await r.sweep(NOW, config({ minHeadroomPercent: 20 }), [
      limited('s1', 'rate_limited', 'claude-a-wrapper', NOW - 5 * MINUTE),
    ]);

    should(r.recorded.proposed).have.length(0);
    should(r.recorded.resumed).have.length(1);
  });

  it('should take back the question about a limit once its ferret works again, and only that one', async () => {
    const r = subject({ withdraws: true, holdAfter: true, facts: async () => nearlyFull() });
    const set = config({ minHeadroomPercent: 20 });
    const reset = NOW + 10 * MINUTE;
    await r.sweep(NOW, set, [limited('s1', 'rate_limited', 'claude-a-wrapper', reset)]);
    should(r.recorded.proposed).have.length(1);

    await r.sweep(reset + MINUTE, set, [limited('s1', 'running', 'claude-a-wrapper')]);

    should(r.recorded.withdrawn.map(each => each.sessionId)).deepEqual(['s1']);
    should((r.recorded.ledger as AutoMoveMemory).sessions.s1?.proposed).equal(undefined);
  });

  const roomFor = (own: number) =>
    facts({
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
      credentials: [
        credential('claude-a-login', {
          usage: { fiveHour: { usedPercent: own, resetsAt: new Date(NOW + 180 * MINUTE).toISOString() }, weekly: {} },
        }),
        credential('claude-b-login', { usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
        credential('claude-c-login', { usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
      ],
      tools: [tool('claude', true)],
    });

  it('should leave the question of a ferret that is only NEAR its limit standing at every look', async () => {
    const resting = [
      {
        config: { id: 's1', mode: 'auto', agent: 'claude-a-wrapper', harness: 'claude', model: 'exact-model' },
        state: { status: 'running', turnState: 'your-turn' },
        hasLiveMonitor: true,
      } as WardenSessionView,
    ];
    const r = subject({ withdraws: true, holdAfter: true, facts: async () => roomFor(96) });

    // Eight looks, a minute apart: past the five minutes of work that would take back a question asked at a limit.
    for (let look = 0; look < 8; look += 1) await r.sweep(NOW + look * MINUTE, config(), resting);

    should(r.recorded.proposed).have.length(1);
    should(r.recorded.withdrawn).have.length(0);
  });

  it('should leave a question standing when its ferret reads running for one look and is at its limit again', async () => {
    const r = subject({ withdraws: true, holdAfter: true, facts: async () => roomFor(100) });
    const reset = NOW + 180 * MINUTE;

    // Running at looks 1 and 3 to 6: without the proof starting over at look 3, look 6 would be five minutes after look 1.
    for (const [look, status] of (
      ['rate_limited', 'running', 'rate_limited', 'running', 'running', 'running', 'running'] as const
    ).entries())
      await r.sweep(NOW + look * MINUTE, config(), [limited('s1', status, 'claude-a-wrapper', reset)]);

    should(r.recorded.withdrawn).have.length(0);
    should(r.recorded.proposed).have.length(1);
  });

  it('should take the question back once its ferret has worked five minutes and the limit has not answered again', async () => {
    const r = subject({ withdraws: true, holdAfter: true, facts: async () => roomFor(100) });
    const reset = NOW + 180 * MINUTE;
    await r.sweep(NOW, config(), [limited('s1', 'rate_limited', 'claude-a-wrapper', reset)]);

    for (const look of [1, 2, 3, 4, 5, 6])
      await r.sweep(NOW + look * MINUTE, config(), [limited('s1', 'running', 'claude-a-wrapper', reset)]);

    should(r.recorded.withdrawn.map(each => each.sessionId)).deepEqual(['s1']);
    should(r.recorded.withdrawn.length).equal(1);
  });

  it('should take the question back once its reset has passed, whatever the ferret does', async () => {
    for (const status of ['stopped', 'waiting', 'awaiting_user'] as const) {
      const r = subject({ withdraws: true, holdAfter: true, facts: async () => roomFor(100) });
      const reset = NOW + 10 * MINUTE;
      await r.sweep(NOW, config(), [limited('s1', 'rate_limited', 'claude-a-wrapper', reset)]);

      await r.sweep(reset + MINUTE, config(), [limited('s1', status, 'claude-a-wrapper', reset)]);

      should(r.recorded.withdrawn.map(each => each.sessionId)).deepEqual(['s1']);
    }
  });

  it('should tell the owner after three looks that could not draw the card once more, and ask no more', async () => {
    const away = { now: false };
    const r = await pickFails(
      { resetAt: NOW + 3 * HOUR },
      {
        landsThenFails: 'the claude of the login ended at its start',
        landsCode: 'ended_at_start',
        propose: () => (away.now ? { refused: 'Asks is away' } : ('raised' as const)),
      },
    );
    away.now = true;

    for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) await r.sweep(NOW + 3 * HOUR + n * MINUTE, config(), onB);

    should(r.recorded.notices.filter(notice => notice.title.includes('failed'))).have.length(1);
    should(r.recorded.journal.filter(line => line === 'fleet.warden_landed_card_missed')).have.length(3);
  });

  it('should draw the card once more, and one card only, when Asks is back before the third miss', async () => {
    const away = { now: false };
    const r = await pickFails(
      { resetAt: NOW + 3 * HOUR },
      {
        landsThenFails: 'the claude of the login ended at its start',
        landsCode: 'ended_at_start',
        propose: () => (away.now ? { refused: 'Asks is away' } : ('raised' as const)),
      },
    );
    away.now = true;
    await r.sweep(NOW + 3 * HOUR + MINUTE, config(), onB);
    await r.sweep(NOW + 3 * HOUR + 2 * MINUTE, config(), onB);
    away.now = false;

    for (const n of [3, 4, 5]) await r.sweep(NOW + 3 * HOUR + n * MINUTE, config(), onB);

    should(r.open()).equal(1);
    should(r.recorded.notices.filter(notice => notice.title.includes('failed'))).have.length(0);
  });

  it('should leave the file readable when the card cannot be drawn once more and the question has no number yet', async () => {
    const away = { now: false };
    const r = await pickFails(
      { resetAt: NOW + 3 * HOUR },
      {
        landsThenFails: 'the claude of the login ended at its start',
        landsCode: 'ended_at_start',
        propose: () => (away.now ? { refused: 'Asks is away' } : ('raised' as const)),
      },
    );
    const memory = r.recorded.ledger as AutoMoveMemory;
    const asked = memory.sessions.s1?.proposed;
    if (asked === undefined) throw new Error('no question');
    const { askId: _read, ...unread } = asked;
    r.recorded.ledger = {
      ...memory,
      sessions: { ...memory.sessions, s1: { ...memory.sessions.s1, proposed: unread } },
    };
    away.now = true;

    await r.sweep(NOW + 3 * HOUR + MINUTE, config(), onB);

    should(parseAutoMoveMemory(JSON.parse(JSON.stringify(r.recorded.ledger)))).not.equal(undefined);
  });

  it('should start the five minutes of work over when the ferret stops in between', async () => {
    const r = subject({ withdraws: true, holdAfter: true, facts: async () => roomFor(100) });
    const reset = NOW + 180 * MINUTE;
    await r.sweep(NOW, config(), [limited('s1', 'rate_limited', 'claude-a-wrapper', reset)]);
    const looks = [
      'running',
      'running',
      'running',
      'stopped',
      'running',
      'running',
      'running',
      'running',
      'running',
    ] as const;

    for (const [n, status] of looks.entries())
      await r.sweep(NOW + (n + 1) * MINUTE, config(), [limited('s1', status, 'claude-a-wrapper', reset)]);

    // Five minutes of work are counted from the look after the stop (5 to 9), not from the first one
    should(r.recorded.withdrawn).have.length(0);

    await r.sweep(NOW + 10 * MINUTE, config(), [limited('s1', 'running', 'claude-a-wrapper', reset)]);
    should(r.recorded.withdrawn).have.length(1);
  });

  it('should draw nothing once more when the ferret is on another login at the moment of the draw', async () => {
    const r = await pickFails(
      { resetAt: NOW + 3 * HOUR },
      { landsThenFails: 'the claude of the login ended at its start', landsCode: 'ended_at_start' },
    );
    const cards = r.recorded.proposed.length;
    r.recorded.agents.set('s1', 'claude-c-wrapper');

    await r.sweep(NOW + 3 * HOUR + MINUTE, config(), onB);

    should(r.recorded.proposed.length).equal(cards);
  });

  it('should not draw the question once more, and say why in the journal, when the ferret cannot be read after a restart', async () => {
    const r = await pickFails(
      { resetAt: NOW + 3 * HOUR },
      { landsThenFails: 'the claude of the login ended at its start', landsCode: 'ended_at_start' },
    );
    const restarted = subject({ withdraws: true, holdAfter: true, facts: async () => logins(60, 40, false) });
    restarted.recorded.ledger = r.recorded.ledger;
    restarted.recorded.agents.set('s1', 'claude-b-wrapper');
    const view = limited('s1', 'running', 'claude-b-wrapper');
    const unreadable = { ...view, config: { ...view.config, harness: undefined } } as unknown as typeof view;

    await restarted.sweep(NOW + 3 * HOUR + MINUTE, config(), [unreadable]);

    should(restarted.recorded.journal).containEql('fleet.warden_card_back_gave_up');
  });

  it('should not count a ferret that does not work (stopped, waiting for a person) as proof that its limit is over', async () => {
    const r = subject({ withdraws: true, holdAfter: true, facts: async () => roomFor(100) });
    const reset = NOW + 180 * MINUTE;
    await r.sweep(NOW, config(), [limited('s1', 'rate_limited', 'claude-a-wrapper', reset)]);

    for (const look of [1, 2, 3, 4, 5, 6, 7, 8])
      await r.sweep(NOW + look * MINUTE, config(), [limited('s1', 'stopped', 'claude-a-wrapper', reset)]);

    should(r.recorded.withdrawn).have.length(0);
  });

  it('should draw the card after a failure once more, with "put it back" as a pick, after the login it left has filled again', async () => {
    const r = await pickFails(
      { resetAt: NOW + 3 * HOUR },
      { landsThenFails: 'the claude of the login ended at its start', landsCode: 'ended_at_start' },
    );
    const before = r.recorded.logins.at(-1)?.find(login => login.back === true);
    const cards = r.recorded.proposed.length;
    should(before?.full).equal(true);

    await r.sweep(NOW + 3 * HOUR + MINUTE, config(), onB);

    const after = r.recorded.logins.at(-1)?.find(login => login.back === true);
    should(r.recorded.proposed.length).be.above(cards);
    should(after?.wrapper).equal('claude-a-wrapper');
    should(after?.full).equal(undefined);
    // ONE card stands: the one it replaces was taken away, by the login it was asked from
    should(r.open()).equal(1);
    // Once: a look after that draws nothing more
    const drawn = r.recorded.proposed.length;
    await r.sweep(NOW + 3 * HOUR + 2 * MINUTE, config(), onB);
    should(r.recorded.proposed.length).equal(drawn);
  });

  it('should draw that card once more also after Ferretry started again, when the card drawn last is no longer in memory', async () => {
    const r = await pickFails(
      { resetAt: NOW + 3 * HOUR },
      { landsThenFails: 'the claude of the login ended at its start', landsCode: 'ended_at_start' },
    );
    // A new service on the same file: what was kept in memory (the card drawn last) is gone, the ledger and the ferret stand
    const restarted = subject({ withdraws: true, holdAfter: true, facts: async () => logins(60, 40, false) });
    restarted.recorded.ledger = r.recorded.ledger;
    restarted.recorded.agents.set('s1', 'claude-b-wrapper');

    await restarted.sweep(NOW + 3 * HOUR + MINUTE, config(), onB);

    const back = restarted.recorded.logins.at(-1)?.find(login => login.back === true);
    should(back?.wrapper).equal('claude-a-wrapper');
    should(back?.full).equal(undefined);
  });

  it('should keep the answer an owner gives in the very moment the question is taken back', async () => {
    const r = subject({ withdraws: true, holdAfter: true, answerAtWithdraw: true, facts: async () => nearlyFull() });
    const set = config({ minHeadroomPercent: 20 });
    const reset = NOW + 10 * MINUTE;
    await r.sweep(NOW, set, [limited('s1', 'rate_limited', 'claude-a-wrapper', reset)]);

    await r.sweep(reset + MINUTE, set, [limited('s1', 'running', 'claude-a-wrapper')]);

    should(r.recorded.withdrawn).have.length(1);
    should((r.recorded.ledger as AutoMoveMemory).sessions.s1?.proposed?.askId).not.equal(undefined);
  });

  it('should count a card that Asks did not take as a miss, not as drawn', async () => {
    const hold = { now: false };
    const r = await pickFails({ hold });

    await r.sweep(NOW + MINUTE, config(), onB);

    should(r.recorded.journal).containEql('fleet.warden_landed_card_missed');
    should((r.recorded.ledger as AutoMoveMemory).sessions.s1?.landed?.tries).be.aboveOrEqual(1);
  });

  it('should ask for a fresh number of a marked login whose number is old, once a minute, before it draws the card', async () => {
    // Arrange: a question with the card is asked (B and C not allowed); then C is marked as allowed, and its number is five minutes old
    const asked: (readonly string[])[] = [];
    const stale = () =>
      facts({
        now: new Date(NOW).toISOString(),
        runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
        credentials: [
          credential('claude-a-login', { allowAutoMove: true }),
          credential('claude-b-login', { usage: { fiveHour: { usedPercent: 40 }, weekly: {} } }),
          credential('claude-c-login', {
            allowAutoMove: true,
            usage: { at: new Date(NOW - 5 * MINUTE).toISOString(), fiveHour: { usedPercent: 60 }, weekly: {} },
          }),
        ],
        tools: [tool('claude', true)],
      });
    const world = { later: false };
    const r = subject({
      withdraws: true,
      holdAfter: true,
      facts: async () => (world.later ? stale() : logins(60, 40, false)),
      refresh: ids => void asked.push(ids),
      landsThenFails: 'its new turn could not be typed into its pane',
    });
    await r.sweep();
    const [first] = r.recorded.proposed;
    if (first === undefined) throw new Error('nothing was asked');
    r.recorded.afters.length = 0;
    world.later = true;
    const before = asked.length;

    // Act: two minutes on the pick of B fails, and the card is drawn again at once
    await r.service.approve(first, config(), NOW + 2 * MINUTE, 'A1', 'claude-b-wrapper');
    await settle(r);

    // Assert: the marked login with the old number was asked about once more, and never the one the owner took out
    should(asked.length).equal(before + 1);
    // A number read five minutes ago still says how much is left, with its age (an old one would say "no fresh number")
    should(r.recorded.logins.at(-1)?.find(login => login.wrapper === 'claude-c-wrapper')?.room).match(
      /^40% left \(read /u,
    );
    should(asked.at(-1)).containEql('claude-c-login');
    should(asked.flat().every(id => id !== 'claude-b-login')).equal(true);
  });

  /** A is full; B was read 25 hours ago (a big number, too old to count); C was read now. */
  const oldAndFresh = () =>
    facts({
      now: new Date(NOW).toISOString(),
      runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
      credentials: [
        credential('claude-a-login', { allowAutoMove: true }),
        credential('claude-b-login', {
          usage: { at: new Date(NOW - 25 * HOUR).toISOString(), fiveHour: { usedPercent: 2 }, weekly: {} },
        }),
        credential('claude-c-login', { usage: { fiveHour: { usedPercent: 60 }, weekly: {} } }),
      ],
      tools: [tool('claude', true)],
    });

  it('should recommend and mark as most room the login with a FRESH number, never the one whose bigger number was read a day ago, and say its age', async () => {
    const r = subject({ withdraws: true, holdAfter: true, facts: async () => oldAndFresh() });

    await r.sweep();

    const card = r.recorded.logins[0] ?? [];
    should(card.find(login => login.best === true)?.wrapper).equal('claude-c-wrapper');
    should(card.find(login => login.mostRoom === true)?.wrapper).equal('claude-c-wrapper');
    should(card.find(login => login.wrapper === 'claude-b-wrapper')?.room).containEql('last read');
  });

  it('should press a card that is older than what the Warden knows now: a refused sentence, no move, and the second press hears what became of the first', async () => {
    // Arrange: two devices hold the same card; the first picks B, which lands and fails; the second picks C a moment later
    const r = subject({
      withdraws: true,
      holdAfter: true,
      facts: async () => logins(60, 40, false),
      landsThenFails: 'its new turn could not be typed into its pane',
    });
    await r.sweep();
    const [first] = r.recorded.proposed;
    if (first === undefined) throw new Error('nothing was asked');
    r.recorded.afters.length = 0;

    // Act
    const one = await r.service.approve(first, config(), NOW, 'A1', 'claude-b-wrapper');
    await settle(r);
    const two = await r.service.approve(first, config(), NOW + 1_000, 'A1', 'claude-c-wrapper');

    // Assert: the first did not take; the second is told in a sentence where the ferret stands now, and nothing moved it by the old list
    should((one as { refused: string }).refused).equal(
      'The move to claude-b-wrapper did not take: its new turn could not be typed into its pane. The list comes back in a moment.',
    );
    should((one as { refused: string }).refused).not.containEql('resume');
    should(two).have.property('refused');
    should((two as { refused: string }).refused).containEql('no longer on');
    should(r.recorded.agents.get('s1')).equal('claude-b-wrapper');
  });

  it('should treat a pick as an ordinary limit again once the login it failed on has worked for hours and runs out (after a restart too)', async () => {
    // Arrange: the pick of B failed at NOW (B is struck for an hour); three hours later the ferret stands on B and B is at its limit
    const r = subject({
      withdraws: true,
      holdAfter: true,
      facts: async () => logins(60, 40, false),
      landsThenFails: 'its new turn could not be typed into its pane',
    });
    await r.sweep();
    const [first] = r.recorded.proposed;
    if (first === undefined) throw new Error('nothing was asked');
    r.recorded.afters.length = 0;
    await r.service.approve(first, config(), NOW, 'A1', 'claude-b-wrapper');
    await settle(r);

    // Act: a new service over the ledger as the file keeps it (a restart), three hours on, with B cut at its limit
    const file = parseAutoMoveMemory(JSON.parse(JSON.stringify(r.recorded.ledger)));
    const later = subject({
      withdraws: true,
      facts: async () => logins(60, 40, false),
      ...(file === undefined ? {} : { ledger: file }),
      approvals: async () => ({ open: 0, rejected: false }),
    });
    later.recorded.agents.set('s1', 'claude-b-wrapper');
    await later.sweep(NOW + 3 * HOUR, config(), [limited('s1', 'rate_limited', 'claude-b-wrapper', NOW + 8 * HOUR)]);

    // Assert: an ordinary card about B's limit: no login is marked "just failed" any more
    const card = later.recorded.logins[0] ?? [];
    should(card.length).be.above(0);
    should(card.some(login => login.mark === 'just failed')).equal(false);
  });

  it('should name the others still on the limit login on the new card, and leave them no card of their own', async () => {
    const r = subject({
      withdraws: true,
      holdAfter: true,
      facts: async () => logins(60, 40, false),
      landsThenFails: 'its new turn could not be typed into its pane',
    });
    r.recorded.agents.set('s2', 'claude-a-wrapper');
    const both = () => [
      limited('s1', 'rate_limited', 'claude-a-wrapper', NOW + 5 * HOUR),
      limited('s2', 'rate_limited', 'claude-a-wrapper', NOW + 5 * HOUR),
    ];
    await r.sweep(NOW, config(), both());
    const [first] = r.recorded.proposed;
    if (first === undefined) throw new Error('nothing was asked');
    r.recorded.afters.length = 0;

    await r.service.approve(first, config(), NOW, 'A1', 'claude-b-wrapper');
    await settle(r);
    const later = () => [
      limited('s1', 'running', 'claude-b-wrapper'),
      limited('s2', 'rate_limited', 'claude-a-wrapper', NOW + 5 * HOUR),
    ];
    await r.sweep(NOW + MINUTE, config(), later());
    await r.sweep(NOW + 2 * MINUTE, config(), later());

    // The new card for s1 names ONE other ferret; s2 was asked nothing of its own
    should(r.recorded.standings[1]).equal(1);
    should(r.recorded.proposed.filter(each => each.sessionId === 's2')).have.length(0);
  });

  it('should move the ferret on from where it stands when the person picks another login on the new card', async () => {
    const landed = { n: 0 };
    const r = subject({
      withdraws: true,
      holdAfter: true,
      facts: async () => logins(60, 40, false),
      // Only the first move lands and fails; the second, from B, goes through.
      landsThenFails: () => {
        landed.n += 1;
        return landed.n === 1 ? 'its new turn could not be typed into its pane' : undefined;
      },
    });
    await r.sweep();
    const [first] = r.recorded.proposed;
    if (first === undefined) throw new Error('nothing was asked');
    r.recorded.afters.length = 0;
    // The first pick lands on B and fails there.
    await r.service.approve(first, config(), NOW, 'A1', 'claude-b-wrapper');
    await settle(r);
    const second = r.recorded.proposed[1];
    if (second === undefined) throw new Error('no card came back');

    const answer = await r.service.approve(second, config(), NOW + MINUTE, 'A2', 'claude-c-wrapper');

    should(answer).equal('moved');
    should(r.recorded.moves.at(-1)?.agent).equal('claude-c-wrapper');
    should(r.recorded.agents.get('s1')).equal('claude-c-wrapper');
  });

  it("should NOT draw the card when the Warden itself made the move that landed and failed: 69.17 holds (the login's one item, the lead first)", async () => {
    const r = subject({
      withdraws: true,
      holdAfter: true,
      facts: async () => logins(60, 40),
      landsThenFails: 'the claude of the login ended at its start',
      landsCode: 'ended_at_start',
    });

    await r.sweep();
    await settle(r);

    // The card is for a pick of the OWNER that failed; a move the Warden made itself keeps the login's own item and asks nobody
    should(r.recorded.agents.get('s1')).equal('claude-b-wrapper');
    should(r.recorded.proposed).have.length(0);
    should(r.recorded.brokenRaised).have.length(1);
  });
});

describe('WardenAutoMoveService: a dead-end card nobody answers', () => {
  const nearlyFull = () =>
    facts({
      runtimes: [runtime('claude-a'), runtime('claude-b')],
      credentials: ['claude-a-login', 'claude-b-login'].map(id =>
        credential(id, {
          allowAutoMove: true,
          ...(id === 'claude-a-login' ? {} : { usage: { fiveHour: { usedPercent: 92 }, weekly: {} } }),
        }),
      ),
      tools: [tool('claude', true)],
    });

  it('should stay ONE card, with the same id, over ten looks while the login still has too little room', async () => {
    // Arrange: 8 percent left, 20 asked for, both logins allowed: the card is a dead end (the old reading of the pair says "allowed")
    const settings = config({ minHeadroomPercent: 20 });
    const r = subject({ withdraws: true, holdAfter: true, facts: async () => nearlyFull() });

    // Act
    for (let look = 0; look < 10; look += 1) await r.sweep(NOW + look * MINUTE, settings);

    // Assert: asked once, taken back never
    should(r.recorded.proposed).have.length(1);
    should(r.recorded.withdrawn).have.length(0);
  });

  it('should stay ONE card over ten looks while the number is too old to say how much is left', async () => {
    // Arrange: both logins allowed, the other one's number was read 5 minutes ago
    const stale = () =>
      facts({
        runtimes: [runtime('claude-a'), runtime('claude-b')],
        credentials: [
          credential('claude-a-login', { allowAutoMove: true }),
          credential('claude-b-login', {
            allowAutoMove: true,
            usage: { at: new Date(NOW - 5 * MINUTE).toISOString(), fiveHour: { usedPercent: 10 }, weekly: {} },
          }),
        ],
        tools: [tool('claude', true)],
        now: new Date(NOW).toISOString(),
      });
    const r = subject({ withdraws: true, holdAfter: true, facts: async () => stale() });

    // Act
    for (let look = 0; look < 10; look += 1) await r.sweep(NOW + look * 1_000);

    // Assert
    should(r.recorded.proposed).have.length(1);
    should(r.recorded.withdrawn).have.length(0);
  });

  it('should stay ONE card over ten looks while the two logins go to different addresses', async () => {
    const apart = () =>
      facts({
        runtimes: [runtime('claude-a'), runtime('claude-b')],
        credentials: [
          credential('claude-a-login', { allowAutoMove: true, goesTo: { address: 'one.example' } }),
          credential('claude-b-login', {
            allowAutoMove: true,
            goesTo: { address: 'two.example' },
            usage: { fiveHour: { usedPercent: 10 }, weekly: {} },
          }),
        ],
        tools: [tool('claude', true)],
      });
    const r = subject({ withdraws: true, holdAfter: true, facts: async () => apart() });

    for (let look = 0; look < 10; look += 1) await r.sweep(NOW + look * MINUTE);

    should(r.recorded.whys[0]).deepEqual({ code: 'address' });
    should(r.recorded.proposed).have.length(1);
    should(r.recorded.withdrawn).have.length(0);
  });
});
