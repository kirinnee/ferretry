import { OfflineRefusedError } from '../../daemon/lib/offline-guard.ts';
import type { WardenJevCheck } from '../../daemon/lib/protocol.ts';
import {
  type JevJudgement,
  type JevQuestionSet,
  type JevYesNo,
  NUDGE_MESSAGES,
  type NudgeMessageId,
  type TriageFailure,
  type TriageSnapshot,
} from '../../daemon/lib/jev.ts';
import {
  type AgendaBoardInput,
  defaultWardenConfig,
  type JevJudgementNode,
  type LadderLook,
  type WardenAgendaWrite,
  WardenAutoMoveService,
  type WardenAnomalyKind,
  type WardenBoardPort,
  type OrphanItem,
  type WardenConfig,
  type WardenEscalationBoardItem,
  type WardenEscalationRaise,
  type WardenEscalationVerdict,
  type WardenExchangeReader,
  type WardenLeftoverClose,
  type WardenStuckInboxPort,
  WardenStuckLadder,
  type WardenStuckInputPort,
  type WardenFleetSession,
  WardenReviveService,
  type WardenRuntimeState,
  type WardenSpawnFacts,
  type WardenSpawnProvenance,
  type WardenSpawnRequest,
  type WardenSweepPorts,
  WardenSweepService,
  type WardenSweepSettings,
  wardenEscalationSourceRef,
} from '../../daemon/lib/index.ts';
import type { WardenInboxFix } from '../../daemon/lib/inbox-fix.ts';
import { type AutoMoveBasePorts, OwnerSink, type ReviveBasePorts, type SweepTally } from './proof/owner-sink.ts';

/**
 * The sweep, over fakes for every port: shared by the sweep's own tests and the triage tests.
 */

export const NOW = Date.parse('2026-07-31T12:00:00.000Z');

/**
 * How the fake Jev answers the decision tree's yes/no questions (`jev-tree.ts`): each question it is asked
 * gets the answer named for its node, or `otherwise`. Only the questions the sweep actually asks are
 * answered, so a test sees exactly what the facts left open.
 */
export interface JevScript {
  readonly answers?: Partial<Record<JevJudgementNode, JevYesNo>>;
  /** The answer to any question not named in `answers`. */
  readonly otherwise?: JevYesNo;
  /** The nudge message, when the sweep offers one to choose. */
  readonly nudge?: { readonly id: NudgeMessageId; readonly confidence: number };
  readonly costUsd?: number;
  readonly failure?: TriageFailure;
}

export const yes = (confidence: number): JevYesNo => ({ answer: 'yes', confidence });
export const no = (confidence: number): JevYesNo => ({ answer: 'no', confidence });

/** Jev, sure the ferret is healthy: yes to every question — every path's yes ends in a leave. */
export const JEV_SKIP: JevScript = { otherwise: yes(0.96), costUsd: 0.001 };
/** Jev, not sure of anything: the flag is handed on, naming the first question. */
export const JEV_INVESTIGATE: JevScript = { otherwise: yes(0.5), costUsd: 0.001 };

/** The fake guard's reply to one question set. */
function scriptedJudgement(script: JevScript, set: JevQuestionSet): JevJudgement {
  const base = { model: 'jev-latest', inputTokens: 500, latencyMs: 90, costUsd: script.costUsd ?? 0.001 };
  if (script.failure !== undefined) return { ...base, answers: {}, failure: script.failure };
  const fallback = script.otherwise ?? yes(0.96);
  const answers = Object.fromEntries(
    set.questions.map(question => [question.id, script.answers?.[question.id as JevJudgementNode] ?? fallback]),
  );
  const nudge =
    script.nudge !== undefined && (set.nudgeMessages ?? []).includes(script.nudge.id)
      ? { id: script.nudge.id, message: NUDGE_MESSAGES[script.nudge.id], confidence: script.nudge.confidence }
      : undefined;
  return { ...base, answers, ...(nudge === undefined ? {} : { nudge }) };
}
export const at = (minutes: number): string => new Date(NOW + minutes * 60_000).toISOString();

const settings = (overrides: Partial<WardenSweepSettings> = {}): WardenSweepSettings => ({
  clientName: 'fy',
  wardenCwd: '/state',
  supervisesMonitors: true,
  mayAct: false,
  ...overrides,
});

export const session = (overrides: {
  readonly id: string;
  readonly status?: WardenFleetSession['state']['status'];
  readonly label?: string;
  readonly mode?: 'auto' | 'interactive';
  readonly state?: Partial<WardenFleetSession['state']>;
  readonly hasLiveMonitor?: boolean;
}): WardenFleetSession => ({
  config: {
    id: overrides.id,
    mode: overrides.mode ?? 'auto',
    agent: 'claude-auto-a',
    intervalSeconds: 30,
    ...(overrides.label === undefined ? {} : { label: overrides.label }),
  },
  state: { status: overrides.status ?? 'running', ...overrides.state },
  directory: `/state/sessions/${overrides.id}`,
  cwd: '/home/dev/repo',
  turn: 1,
  hasLiveMonitor: overrides.hasLiveMonitor ?? true,
});

/** A session the detector will flag as an unanswered question: waiting, idle, no declared wait. */
export const unattended = (id: string): WardenFleetSession =>
  session({ id, status: 'awaiting_user', state: { lastActivityAt: at(-600) } });

/**
 * A session the detector will flag for the shared fleet triage rather than an assigned warden.
 *
 * A rate-limited session whose reset time has passed and which was never resumed. It is used instead
 * of the more obvious `abandoned_wreckage` because that class is unreachable from a sweep in both
 * this daemon and kteam: the sweep scans only `WARDEN_SCANNABLE_STATUSES`, which excludes the very
 * `failed` and `stalled` statuses wreckage is made of.
 */
export const triageable = (id: string): WardenFleetSession =>
  session({ id, status: 'rate_limited', state: { quota: { resetAt: NOW - 60_000 } } });

/** The sweep, reporting to the sink that a sweep ran under it: the sink was wired in, whether or not anyone was told. */
class ObservedSweep extends WardenSweepService {
  constructor(
    ports: WardenSweepPorts,
    settings: WardenSweepSettings,
    private readonly sink: OwnerSink,
    private readonly tally: SweepTally,
  ) {
    super(ports, settings);
  }

  override async run(options: { readonly force: boolean }): ReturnType<WardenSweepService['run']> {
    this.sink.sweepStarted();
    this.tally.sweeps += 1;
    try {
      return await super.run(options);
    } finally {
      this.sink.sweepEnded();
    }
  }
}

export interface Harness {
  readonly service: WardenSweepService;
  /** The ports the service was built over: another reader of the same state, guard and journal (the stuck ladder's model step). */
  readonly ports: WardenSweepPorts;
  /**
   * Who the owner heard from, as the sweep's own owner-facing ports report it (`attention.raise`, `orphans.sync`). The
   * proof suite asserts on it with `expectOwnerHeard(harness, ...)`; a second harness over the same ferrets passes
   * `sink` to share it.
   */
  readonly sink: OwnerSink;
  /** The sweeps THIS harness ran, against the ones an assertion has answered for (`expectOwnerHeard` needs a new one each time). */
  readonly tally: SweepTally;
  readonly journal: { readonly type: string; readonly data: Record<string, unknown> }[];
  readonly spawns: WardenSpawnRequest[];
  readonly provenance: Map<string, WardenSpawnProvenance>;
  /** Every escalation write the sweep attempted, in order. */
  readonly raises: { readonly sessionId: string; readonly request: WardenEscalationRaise }[];
  readonly resolved: { readonly sessionId: string; readonly sourceRef: string; readonly note: string }[];
  /**
   * The ONE machine item of orphaned tasks, as a board holds it: what it says now, how often the sweep asked
   * (`syncs`, landed or refused), how often the board was written (`writes`: a changed wording, an item opened or
   * closed) and how many times an item was OPENED (`opened`: a recreated item is a new id).
   */
  readonly orphanItem: { current: OrphanItem | undefined; syncs: number; writes: number; opened: number };
  /** Every snapshot the Jev guard was shown, after redaction. */
  readonly guarded: readonly TriageSnapshot[];
  /** Every question set the Jev guard was asked, in order. */
  readonly judged: readonly JevQuestionSet[];
  readonly guardSettings: readonly unknown[];
  /** Every Jev check the sweep wrote down, oldest first. */
  readonly jevChecks: readonly WardenJevCheck[];
  /** Every act a verdict carried out. */
  readonly remedies: readonly { readonly action: string; readonly sessionId: string; readonly detail: string }[];
  /** The live rows of one node's board, as the fake store now holds them. */
  board(sessionId: string): readonly WardenEscalationBoardItem[];
  seedBoard(sessionId: string, items: readonly WardenEscalationBoardItem[]): void;
  state(): WardenRuntimeState;
  setState(value: unknown): void;
  setFleet(fleet: readonly WardenFleetSession[]): void;
  storedConfig(): unknown;
}

/** A fake of the additive core door; the production adapter has its own integration proof. */
export function withGuardedRestart(subject: Harness): void {
  const ports = subject.ports;
  const launches = new Map<string, number>();
  ports.remedies.handle = async id => `L${launches.get(id) ?? 1}`;
  Object.assign(ports, {
    ladder: new WardenStuckLadder({
      stopBaseline: async () => ({ count: 0, last: 'null' }),
      monotonicMs: ports.nowMs,
      remedies: ports.remedies,
      present: async () => true,
      stop: async (id, _reason, episode, act) =>
        act === 'restart' && episode.launch === (await ports.remedies.handle!(id)),
      startCheck: async () => undefined,
      stopped: async () => ({ state: 'stopped', cause: 'own-stop' }),
      start: async (id, message) => {
        await ports.remedies.restart(id, message, { kind: 'agent' } as never);
        launches.set(id, (launches.get(id) ?? 1) + 1);
        return { kind: 'started' };
      },
      gate: async (id, _act, episode) =>
        episode?.launch === (await ports.remedies.handle?.(id)) ? undefined : 'the launch changed',
      launch: async id => await ports.remedies.handle?.(id),

      lead: async () => 'pending',
      journal: ports.journal,
      nowMs: ports.nowMs,
    }),
  });
}

/** A live warden escalation already on a node's board. */
export const escalated = (kind: WardenAnomalyKind): WardenEscalationBoardItem => ({
  source: 'agent-raised',
  sourceRef: wardenEscalationSourceRef(kind),
  raisedBy: 'daemon',
});

/**
 * A stuck-notice port whose `add` also tells the sink, after the port's own `add` succeeded (the real lists throw when
 * they cannot write, and then nobody hears). A scenario copying a fake whose `add` is a map write still gets the
 * notice heard: both real lists ping.
 */
function noticed<Port extends { add(notice: { readonly sessionId: string }): Promise<void> }>(
  port: Port,
  ref: 'warden:input-stuck' | 'warden:inbox-stuck',
  sink: OwnerSink,
): Port {
  return new Proxy(port, {
    get: (target, key) => {
      if (key === 'add')
        return async (notice: { readonly sessionId: string }): Promise<void> => {
          await target.add(notice);
          sink.stuckNoticed(ref, notice.sessionId);
        };
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export function harness(
  options: {
    readonly investigationsHeld?: () => boolean;
    /** Jev's one small question: held for the daemon's own lateness or memory only. Unset: it follows `investigationsHeld`. */
    readonly jevHeld?: () => boolean;
    readonly config?: unknown;
    readonly state?: unknown;
    readonly fleet?: readonly WardenFleetSession[];
    readonly settings?: Partial<WardenSweepSettings>;
    readonly installed?: () => Promise<readonly string[]>;
    /** What the settings store answers a write with: the sentences of an edit held for the owner. */
    readonly held?: (patch: unknown) => readonly string[];
    readonly currentName?: (reference: string) => Promise<string | undefined>;
    /** The sign-in a runtime runs on (Runtimes' credential); absent: unknown, so runtimes compare by name. */
    readonly loginOf?: (runtime: string) => Promise<string | undefined>;
    /** The machine's default runtime; `claude-default`, which is installed, unless a test says otherwise. */
    readonly defaultRuntime?: () => Promise<string | undefined>;
    readonly usage?: () => Promise<readonly { readonly agent: string; readonly atLimit?: boolean }[]>;
    /** The zone the owner's device reported (Usage's `reportedTimeZone`); absent: none, so a time is said in UTC. */
    readonly reportedZone?: () => string | undefined;
    readonly spawn?: (request: WardenSpawnRequest, call: number) => Promise<WardenSpawnFacts>;
    readonly reports?: Readonly<Record<string, string | undefined>>;
    readonly latest?: () => Promise<{ readonly reportId: string; readonly head: string } | undefined>;
    readonly writeProvenance?: () => Promise<void>;
    readonly verdicts?: () => Promise<readonly WardenEscalationVerdict[] | undefined>;
    /** Nodes whose agenda board cannot be read this sweep. */
    readonly unreadableBoards?: readonly string[];
    /** The sentence the config store gives while warden.yaml cannot be read and no good copy is in effect. */
    readonly unread?: string;
    /** Awaited by every board read, so a test can hold reads open and count how many are in flight. */
    readonly boardRead?: (sessionId: string) => Promise<void>;
    /** Where a ferret's notification sits (its agenda home); absent, the port has no `homeOf`. */
    readonly homeOf?: (sessionId: string) => Promise<string>;
    /**
     * Auto-revive, when a test is about it: the BASE ports. The harness builds the service over the sink's own
     * `notifyOwner`, so what it tells the owner is recorded and a scenario cannot hand a silent one.
     */
    readonly revive?: ReviveBasePorts;
    /** Moving a ferret that hit a limit, when a test is about it: the BASE ports; the sink supplies `propose`, `notifyOwner` and `failed`. */
    readonly autoMove?: AutoMoveBasePorts;
    /**
     * NON-PROOF escape hatch: a revive service built by the test, over its own (silent) owner port. Only the sweep's own
     * tests use it. It marks the sink bypassed, so `expectOwnerHeard` (hence every proof scenario) refuses it.
     */
    readonly unobservedRevive?: WardenReviveService;
    /** NON-PROOF escape hatch: an auto-move service built by the test (or a stub of one). Marks the sink bypassed, like `unobservedRevive`. */
    readonly unobservedAutoMove?: WardenAutoMoveService;
    /** The project boards, when a test is about tasks. */
    readonly board?: WardenBoardPort;
    /** The send ledgers, when a test is about who answered whom. */
    readonly exchanges?: WardenExchangeReader;
    /** A ferret stuck on an unsent message of ours, when a test is about one. The harness wraps its `add`: the notice reaches the owner (it pings) once the port took it. */
    readonly stuckInput?: WardenStuckInputPort;
    /** What the sweep hands over about the ferrets the owner drives, when a test is about them. */
    readonly driven?: WardenSweepPorts['driven'];
    /** A ferret whose messages wait in Ferretry's queue far past due, when a test is about one. The harness wraps its `add` like `stuckInput`'s. */
    readonly stuckInbox?: WardenStuckInboxPort;
    /** The fix for the screen behind a stuck queue (`inbox-fix.ts`), built over fake ports by the test. */
    readonly inboxFix?: WardenInboxFix;
    /** Why the machine board refuses the orphan item, as the Agenda says it, read at each sync; `undefined`: it takes it. */
    readonly itemRefusal?: () => string | undefined;
    /** Make the Agenda refuse to close a per-card ask an earlier Warden left on a ferret's board. */
    readonly removeFails?: boolean;
    /** Force every raise to one outcome, for the paths a real store reaches rarely. */
    readonly raiseWrite?: WardenAgendaWrite;
    /** The Jev guard's answer to each question set, in order; the last one repeats. */
    readonly guard?: readonly (JevScript | Error)[];
    /** The REAL guard factory of a feature's wiring in place of the scripted one (a test about what a real call is charged). */
    readonly guardPort?: WardenSweepPorts['guard'];
    /** The one dollar stop for every Jev ask, bound to the sweep as the feature binds it. */
    readonly spend?: WardenSweepPorts['spend'];
    readonly evidence?: (
      sessionId: string,
    ) => Promise<{ readonly recentTurns: readonly string[]; readonly paneTail?: string }>;
    readonly redact?: (text: string) => string;
    /** The stuck ladder (steps 3 and 4), when a test is about one. */
    readonly ladder?: WardenStuckLadder;
    /** The outage gate: whether the internet is down. The port is absent unless a test sets it. */
    readonly offline?: (fresh?: true) => Promise<boolean>;
    /** The same verdict read synchronously, with no test (the recheck right before an act). */
    readonly offlineKnown?: () => boolean;
    /** Called each time the sweep reads the fleet. */
    readonly onFleetRead?: () => void;
    /** Make one remedy throw. */
    readonly remedyFails?: string;
    /** The action a gated port refuses at the call because the internet went (an OfflineRefusedError, not a failure). */
    readonly remedyRefusedOffline?: string | (() => string | undefined);
    /** What Mailbox says of a reflex nudge; `false`: the remedy has no receipt to give (the plain nudge is used). */
    readonly receipt?: { readonly delivered: boolean; readonly sendId?: string } | false;
    /** What a leftover close does; one closed, none left alone, by default. */
    readonly closeLeftoverBrowsers?: (sessionId: string) => Promise<WardenLeftoverClose>;
    readonly cost?: (wardenId: string) => Promise<number | undefined>;
    readonly feedBoards?: Readonly<Record<string, AgendaBoardInput | undefined>>;
    /** The clock, for the tests that let time pass. Fixed at noon otherwise. */
    readonly now?: () => number;
    /** Make the Jev check record refuse writes, or reads. */
    readonly jevChecksFail?: 'append' | 'recent';
    /** Whether the liveness monitor has stopped seeing. The port is absent unless a test sets it. */
    readonly monitorStalled?: () => boolean;
    /** Where the reflex stands with one ferret, as the status route reads it. */
    readonly ladderStep?: (sessionId: string) => LadderLook | undefined;
    /** The owner-path sink to record into, when a second harness continues a scenario; a new one otherwise. */
    readonly sink?: OwnerSink;
  } = {},
): Harness {
  const sink = options.sink ?? new OwnerSink();
  const tally: SweepTally = { sweeps: 0, asserted: 0 };
  if (options.revive !== undefined && options.unobservedRevive !== undefined)
    throw new Error('a harness takes the revive base ports or an unobserved service, not both');
  if (options.autoMove !== undefined && options.unobservedAutoMove !== undefined)
    throw new Error('a harness takes the auto-move base ports or an unobserved service, not both');
  if (options.unobservedRevive !== undefined) sink.handedPast('revive');
  if (options.unobservedAutoMove !== undefined) sink.handedPast('auto-move');
  const revive =
    options.revive === undefined ? options.unobservedRevive : new WardenReviveService(sink.revivePorts(options.revive));
  const autoMove =
    options.autoMove === undefined
      ? options.unobservedAutoMove
      : new WardenAutoMoveService(sink.autoMovePorts(options.autoMove));
  let configDocument: unknown = options.config ?? defaultWardenConfig;
  let stateDocument: unknown = options.state ?? {};
  let fleet: readonly WardenFleetSession[] = options.fleet ?? [];
  const journal: { readonly type: string; readonly data: Record<string, unknown> }[] = [];
  const spawns: WardenSpawnRequest[] = [];
  const provenance = new Map<string, WardenSpawnProvenance>();
  const boards = new Map<string, readonly WardenEscalationBoardItem[]>();
  const raises: { readonly sessionId: string; readonly request: WardenEscalationRaise }[] = [];
  /** The newest task text raised per `[sessionId, sourceRef]`. */
  const tasks = new Map<string, WardenEscalationRaise>();
  const resolved: { readonly sessionId: string; readonly sourceRef: string; readonly note: string }[] = [];
  const orphanItem: { current: OrphanItem | undefined; syncs: number; writes: number; opened: number } = {
    current: undefined,
    syncs: 0,
    writes: 0,
    opened: 0,
  };
  let spawnCall = 0;
  let capability = 0;
  const guarded: TriageSnapshot[] = [];
  const judged: JevQuestionSet[] = [];
  const guardSettings: unknown[] = [];
  const jevChecks: WardenJevCheck[] = [];
  const remedies: { readonly action: string; readonly sessionId: string; readonly detail: string }[] = [];
  let guardCall = 0;
  const receipt = options.receipt;
  const remedy = (action: string, sessionId: string, detail: string): void => {
    const refusedNow =
      typeof options.remedyRefusedOffline === 'function'
        ? options.remedyRefusedOffline()
        : options.remedyRefusedOffline;
    if (refusedNow === action) throw new OfflineRefusedError();
    if (options.remedyFails === action) throw new Error(`${action} refused`);
    remedies.push({ action, sessionId, detail });
  };

  const ports: WardenSweepPorts = {
    ...(options.investigationsHeld === undefined ? {} : { investigationsHeld: options.investigationsHeld }),
    ...(options.jevHeld === undefined ? {} : { jevHeld: options.jevHeld }),
    ...(options.spend === undefined ? {} : { spend: options.spend }),
    guard:
      options.guardPort ??
      (settings => {
        guardSettings.push(settings);
        return {
          decide: async () => {
            throw new Error('the sweep asks the decision tree, never one choice');
          },
          judge: async set => {
            guarded.push(set.snapshot);
            judged.push(set);
            const script = options.guard ?? [JEV_SKIP];
            const next = script[Math.min(guardCall, script.length - 1)] as JevScript | Error;
            guardCall += 1;
            if (next instanceof Error) throw next;
            return scriptedJudgement(next, set);
          },
        };
      }),
    evidence: {
      evidence: async sessionId =>
        await (options.evidence?.(sessionId) ?? Promise.resolve({ recentTurns: ['turn one'], paneTail: 'screen' })),
    },
    redactor: {
      batch: async work => await work({ text: async text => (options.redact ?? ((plain: string) => plain))(text) }),
    },
    remedies: {
      nudge: async (sessionId, message) => remedy('nudge', sessionId, message),
      ...(receipt === false
        ? {}
        : {
            nudgeReceipt: async (sessionId: string, message: string) => {
              await remedy('nudge', sessionId, message);
              return receipt ?? { delivered: true, sendId: 'send-1' };
            },
          }),
      resume: async (sessionId, message) => remedy('resume', sessionId, message ?? ''),
      restart: async (sessionId, message) => remedy('restart', sessionId, message ?? ''),
      stop: async (sessionId, reason) => remedy('stop', sessionId, reason),
      interrupt: async sessionId => {
        await remedy('interrupt', sessionId, '');
        return { pressed: true };
      },
      closeLeftoverBrowsers: async sessionId => {
        remedy('close_leftover', sessionId, '');
        return await (options.closeLeftoverBrowsers?.(sessionId) ?? Promise.resolve({ closed: 1, leftAlone: [] }));
      },
    },
    costs: { costUsd: async wardenId => await (options.cost?.(wardenId) ?? Promise.resolve(undefined)) },
    // By default the feed reads the SAME fake board the escalation writes: the Warden page is a thin read
    // of the Warden's own tasks.
    feed: {
      board: async sessionId =>
        options.feedBoards === undefined
          ? {
              sessionId,
              parseErrors: 0,
              items: (boards.get(sessionId) ?? []).map((item, index) => {
                const task =
                  item.sourceRef === null ? undefined : tasks.get(JSON.stringify([sessionId, item.sourceRef]));
                return {
                  id: `A${index + 1}`,
                  source: item.source,
                  raisedBy: item.raisedBy,
                  ...(item.sourceRef === null ? {} : { sourceRef: item.sourceRef }),
                  subject: task?.subject ?? 'A seeded card',
                  why: task?.why ?? 'seeded',
                  waitingSince: task?.waitingSince ?? at(0),
                  howToResolve: task?.howToResolve ?? 'seeded',
                };
              }),
            }
          : options.feedBoards[sessionId],
    },
    fleet: {
      fleet: async () => {
        options.onFleetRead?.();
        return fleet;
      },
      ...(options.monitorStalled === undefined ? {} : { monitorStalled: options.monitorStalled }),
      ...(options.ladderStep === undefined ? {} : { ladderStep: options.ladderStep }),
    },
    spawner: {
      spawn: async request => {
        spawns.push(request);
        const call = spawnCall;
        spawnCall += 1;
        return await (options.spawn?.(request, call) ??
          Promise.resolve({
            sessionId: `w${call}`,
            createdAt: at(0),
            agent: request.agent,
            harness: 'claude' as const,
            model: request.model ?? 'glm-5.2',
            modelSource: 'configured' as const,
          }));
      },
    },
    artifacts: {
      writeProvenance: async (path, value) => {
        if (options.writeProvenance !== undefined) return await options.writeProvenance();
        provenance.set(path, value);
      },
      readReport: async path => (options.reports ?? {})[path],
      latest: async () => await (options.latest?.() ?? Promise.resolve(undefined)),
      reportPath: (instant, targetId) =>
        `/state/warden/reports/${instant.replaceAll(/[:.]/gu, '-')}${targetId === undefined ? '' : `-${targetId}`}.md`,
    },
    state: {
      read: async () => stateDocument,
      write: async value => {
        stateDocument = JSON.parse(JSON.stringify(value));
      },
    },
    config: {
      ...(options.unread === undefined ? {} : { unread: () => options.unread }),
      read: async () => configDocument,
      write: async (value, patch) => {
        configDocument = JSON.parse(JSON.stringify(value));
        return options.held?.(patch) ?? [];
      },
    },
    agents: {
      installed: async () => await (options.installed?.() ?? Promise.resolve(['claude-default'])),
      currentName: async reference => await (options.currentName?.(reference) ?? Promise.resolve(undefined)),
      ...(options.loginOf === undefined ? {} : { loginOf: options.loginOf }),
      defaultRuntime: async () => await (options.defaultRuntime ?? (async () => 'claude-default'))(),
    },
    usage: { accounts: async () => await (options.usage?.() ?? Promise.resolve([])) },
    reportedZone: options.reportedZone ?? (() => undefined),
    verdicts: { recent: async () => await (options.verdicts?.() ?? Promise.resolve([])) },
    orphans: {
      sync: async (item, announce) => {
        orphanItem.syncs += 1;
        const refusal = options.itemRefusal?.();
        if (refusal !== undefined) throw new Error(refusal);
        // As the port does: an item that is not open stays closed unless a task joined the list.
        if (item !== undefined && !announce && orphanItem.current === undefined) return;
        if (JSON.stringify(item) === JSON.stringify(orphanItem.current)) return;
        orphanItem.writes += 1;
        if (orphanItem.current === undefined) orphanItem.opened += 1;
        orphanItem.current = item;
        sink.orphansSynced(item);
      },
      remove: async resolution => {
        if (options.removeFails === true) throw new Error('the Agenda refused');
        resolved.push({ sessionId: resolution.sessionId, sourceRef: resolution.sourceRef, note: resolution.note });
      },
    },
    attention: {
      ...(options.homeOf === undefined ? {} : { homeOf: options.homeOf }),
      board: async sessionId => {
        await options.boardRead?.(sessionId);
        if (options.unreadableBoards?.includes(sessionId) === true) return undefined;
        return { sessionId, items: boards.get(sessionId) ?? [] };
      },
      raise: async (sessionId, request) => {
        raises.push({ sessionId, request });
        if (options.raiseWrite !== undefined) {
          sink.raised(sessionId, request, options.raiseWrite);
          return options.raiseWrite;
        }
        tasks.set(JSON.stringify([sessionId, request.sourceRef]), request);
        const existing = boards.get(sessionId) ?? [];
        if (existing.some(item => item.sourceRef === request.sourceRef)) {
          sink.raised(sessionId, request, 'unchanged');
          return 'unchanged';
        }
        sink.raised(sessionId, request, 'created');
        boards.set(sessionId, [
          ...existing,
          { source: request.source, sourceRef: request.sourceRef, raisedBy: 'daemon' as const },
        ]);
        return 'created';
      },
      resolveSource: async (sessionId, _source, sourceRef, note) => {
        resolved.push({ sessionId, sourceRef, note });
        const existing = boards.get(sessionId) ?? [];
        const remaining = existing.filter(item => item.sourceRef !== sourceRef);
        boards.set(sessionId, remaining);
        return remaining.length !== existing.length;
      },
    },
    journal: { record: (type, data) => void journal.push({ type, data: { ...data } }) },
    ...(revive === undefined ? {} : { revive }),
    ...(autoMove === undefined ? {} : { autoMove }),
    ...(options.board === undefined ? {} : { board: () => options.board }),
    ...(options.exchanges === undefined ? {} : { exchanges: options.exchanges }),
    ...(options.driven === undefined ? {} : { driven: options.driven }),
    ...(options.stuckInput === undefined
      ? {}
      : { stuckInput: noticed(options.stuckInput, 'warden:input-stuck', sink) }),
    ...(options.inboxFix === undefined ? {} : { inboxFix: options.inboxFix }),
    ...(options.stuckInbox === undefined
      ? {}
      : { stuckInbox: noticed(options.stuckInbox, 'warden:inbox-stuck', sink) }),
    jevChecks: {
      append: async check => {
        if (options.jevChecksFail === 'append') throw new Error('disk full');
        jevChecks.push(check);
      },
      recent: async (limit, keep) => {
        if (options.jevChecksFail === 'recent') throw new Error('unreadable');
        return jevChecks
          .toReversed()
          .filter(check => keep === undefined || keep(check))
          .slice(0, limit);
      },
    },
    ...(options.ladder === undefined ? {} : { ladder: options.ladder }),
    ...(options.offline === undefined ? {} : { offline: options.offline }),
    ...(options.offlineKnown === undefined ? {} : { offlineKnown: options.offlineKnown }),
    after: (ms, action) => {
      const timer = setTimeout(action, ms);
      return () => clearTimeout(timer);
    },
    nowMs: () => options.now?.() ?? NOW,
    capabilities: () => {
      capability += 1;
      return `capability-${capability}`;
    },
  };

  let service: WardenSweepService | undefined;
  return {
    get service() {
      service ??= new ObservedSweep(ports, settings(options.settings), sink, tally);
      return service;
    },
    ports,
    sink,
    tally,
    journal,
    spawns,
    provenance,
    raises,
    resolved,
    orphanItem,
    guarded,
    judged,
    guardSettings,
    jevChecks,
    remedies,
    board: sessionId => boards.get(sessionId) ?? [],
    seedBoard: (sessionId, items) => void boards.set(sessionId, items),
    state: () => stateDocument as WardenRuntimeState,
    setState: value => {
      stateDocument = value;
    },
    setFleet: value => {
      fleet = value;
    },
    storedConfig: () => configDocument,
  };
}

/** The Warden on with the LLM layer alone — kteam's behaviour, which is what every "escalation on" test here pins. */
export const enabled = (overrides: Partial<WardenConfig> = {}): WardenConfig => ({
  ...defaultWardenConfig,
  enabled: true,
  layers: { jev: false, llm: true },
  minSpawnGapMinutes: 0,
  ...overrides,
});

/**
 * Caps with room for several unpriced looks: a look that is spawned and has no price yet counts as a dollar (the dearest ever seen,
 * at least $1.00), so with the default $2 a day (a $0.50 hour) the first one of an hour holds the next ones back. A test about
 * something else than that holds one with this.
 */
export const roomyCaps = { ...defaultWardenConfig.caps, investigationUsdPerDay: 100 };

export const journalTypes = (subject: Harness): string[] => subject.journal.map(entry => entry.type);
