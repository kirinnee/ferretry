/**
 * IDLE ALONE, the sweep's half (`idle-alone.ts` is the rule): read the few candidates, plan, push once, and take the case up when the
 * push woke nothing. Every read that cannot be made means "do nothing" for that ferret. Off, offline, a computer under load: nothing.
 */
import {
  afterComputerRestart,
  type IdleAloneAct,
  type IdleAloneMemory,
  type IdleAloneReads,
  type IdleAloneRow,
  type IdleAloneTold,
  idleAloneCandidates,
  lastInputOf,
  planIdleAlone,
} from './idle-alone.ts';
import { OfflineRefusedError } from './offline-guard.ts';
import { isoFromMs } from './time.ts';
import type { ExchangeSend } from './report-overdue.ts';
import type { WardenSessionView } from './types.ts';

/** The cheap reads and the one act this rule needs beyond the send ledgers and the nudge. */
export interface WardenIdleAlonePort {
  /** Messages waiting in the ferret's queue. */
  readonly queued: (ferret: string) => Promise<number>;
  /** Open questions and agenda items it raised. */
  readonly openItems: (ferret: string) => Promise<number>;
  /** Whether the last turn of its transcript ended in an error of the service (the last event only). */
  readonly endedInError: (ferret: string) => Promise<boolean>;
  /**
   * The way up: its lead, then the next above (the stops ladder's one `report`). Absent: the lead is told once, the old way.
   * A call that throws means do not act.
   */
  /**
   * What says this daemon start was a computer restart, and who was handed to the core's auto-resume: the boot id now, and the ferrets
   * StateBootRecovery was asked about. A call that throws reads as a restart with nobody known.
   */
  readonly restart?: () => Promise<{ readonly bootId: string | undefined; readonly broughtBack: ReadonlySet<string> }>;
  readonly wayUp?: (stop: {
    readonly key: string;
    readonly ferret: string;
    readonly lead: string;
    readonly sentence: string;
    readonly canDo: readonly string[];
  }) => Promise<void>;
}

/** What the run reads and writes of the Warden's state document. */
export interface IdleAloneState {
  readonly idleAlone?: IdleAloneMemory;
  /** The instants of the pushes of the last hour (ISO), kept beside the memory so that a restart does not empty the hour's cap. */
  readonly idleAlonePushes?: readonly string[];
  /** The boot id the Warden saw at its last daemon start: a different one now means the computer restarted. */
  readonly bootSeen?: string;
  /** The Warden's own memory of the ferrets it revived. */
  readonly revive?: { readonly sessions: Readonly<Record<string, { readonly revivedAt: string }>> };
}

export interface IdleAloneRunInput<S extends IdleAloneState> {
  readonly idleAlone: WardenIdleAlonePort | undefined;
  readonly sends: ((ferret: string) => Promise<readonly ExchangeSend[]>) | undefined;
  readonly nudge: (ferret: string, message: string) => Promise<unknown>;
  readonly journal: (type: string, data: Record<string, unknown>) => void;
  readonly fleet: readonly WardenSessionView[];
  readonly state: S;
  /** The Warden is on, or this sweep was asked for. */
  readonly enabled: boolean;
  /** The owner lets the Warden nudge alone. */
  readonly mayNudge: boolean;
  /** Ferrets already flagged `report_overdue` this sweep: that rule tells their lead, so this one does not repeat it. */
  readonly overdue: ReadonlySet<string>;
  readonly watchSinceMs: number;
  readonly cli: string;
  readonly at: string;
  /** Whether the internet is down right now. */
  readonly down: () => Promise<boolean>;
  /** How loaded the computer is (1 = usual): from 2 up nothing is pushed. */
  readonly stretch: number;
  /** The last sweep held this rule back for load: said once when it starts, and once when it goes on. */
  readonly heldForLoad?: boolean;
  /** The last sweep held a push back for the hour's cap: said once when it starts, and once when it goes on. */
  readonly heldForHour?: boolean;
  /** The rows of the last look: kept while the rule is held back, so an item does not leave "Stuck work" and come back as new. */
  readonly lastRows?: readonly IdleAloneRow[];
  /**
   * Decided ONCE per daemon start, at the first look: when this start came after a computer restart, the instant of the start (the
   * service keeps this object between looks).
   */
  readonly restartLatch?: { decided: boolean; atMs?: number | undefined };
}

export interface IdleAloneRunResult<S> {
  readonly state: S;
  readonly rows: readonly IdleAloneRow[];
  /** This sweep held the rule back for load (the next sweep passes it back as `heldForLoad`). */
  readonly heldForLoad: boolean;
  /** This sweep held a push back for the hour's cap (the next sweep passes it back as `heldForHour`). */
  readonly heldForHour: boolean;
}

const OVERLOADED = 2;

/** The last rows, kept while the rule is held back: only a ferret that still stands there (one that ended meanwhile has no row). */
function stillLive(input: IdleAloneRunInput<IdleAloneState>): readonly IdleAloneRow[] {
  const live = new Set(
    idleAloneCandidates(input.fleet, Date.parse(input.at), { watchSinceMs: input.watchSinceMs }).map(
      ({ child }) => `idle:${child.config.id}`,
    ),
  );
  return (input.lastRows ?? []).filter(row => live.has(row.key));
}

/** One candidate's reads, or `undefined` when any of them could not be made. */
async function readOne(
  input: IdleAloneRunInput<IdleAloneState>,
  port: WardenIdleAlonePort,
  sends: (ferret: string) => Promise<readonly ExchangeSend[]>,
  child: WardenSessionView,
  lead: WardenSessionView | undefined,
  told: IdleAloneTold | undefined,
): Promise<IdleAloneReads | undefined> {
  try {
    const id = child.config.id;
    const inbox = await sends(id);
    const pushedMs = told?.pushedAt === undefined ? undefined : Date.parse(told.pushedAt);
    const given = lastInputOf(inbox, pushedMs);
    // Where an answer of this ferret would show: its lead's ledger AND the ledger of the ferret that gave the last input (a helper
    // asked by another ferret answers THAT one). Answered = it sent to either.
    const giverId =
      given?.from !== undefined &&
      given.from !== lead?.config.id &&
      input.fleet.some(view => view.config.id === given.from)
        ? given.from
        : undefined;
    const readFrom = [lead?.config.id, giverId].filter((who): who is string => who !== undefined);
    const giverSends = readFrom.length === 0 ? undefined : (await Promise.all(readFrom.map(sends))).flat();
    const [queued, openItems, endedInError] = await Promise.all([
      port.queued(id),
      port.openItems(id),
      port.endedInError(id),
    ]);
    return { inbox, ...(giverSends === undefined ? {} : { giverSends }), queued, openItems, endedInError };
  } catch {
    return undefined;
  }
}

export async function runIdleAlone<S extends IdleAloneState>(
  input: IdleAloneRunInput<S>,
): Promise<IdleAloneRunResult<S>> {
  const port = input.idleAlone;
  const sends = input.sends;
  const nothing = { state: input.state, rows: [] as readonly IdleAloneRow[], heldForLoad: false, heldForHour: false };
  if (port === undefined || sends === undefined || !input.enabled) return nothing;
  // Held for load: ONE line when it starts, so nobody searches for hours why nothing is pushed, and one when it goes on.
  if (input.stretch >= OVERLOADED) {
    if (input.heldForLoad !== true)
      input.journal('fleet.warden_idle_alone_held', { reason: 'load', stretch: input.stretch });
    return { ...nothing, rows: stillLive(input), heldForLoad: true };
  }
  if (input.heldForLoad === true) input.journal('fleet.warden_idle_alone_resumed', { reason: 'load' });
  if (await input.down()) return { ...nothing, rows: stillLive(input) };
  const nowMs = Date.parse(input.at);
  const memory = input.state.idleAlone ?? {};
  const candidates = idleAloneCandidates(input.fleet, nowMs, { watchSinceMs: input.watchSinceMs });
  const reads = new Map<string, IdleAloneReads>();
  for (const { child, lead } of candidates) {
    const read = await readOne(input, port, sends, child, lead, memory[child.config.id]);
    if (read !== undefined) reads.set(child.config.id, read);
  }
  // WHO WAS BROUGHT BACK, by any road: decided once at the first look (silence is the cheap mistake).
  const latch = input.restartLatch;
  const seen = await port.restart?.().catch(() => undefined);
  if (latch !== undefined && !latch.decided) {
    latch.decided = true;
    latch.atMs = afterComputerRestart(seen?.bootId, input.state.bootSeen) ? input.watchSinceMs : undefined;
  }
  const revivedAt: Record<string, string> = Object.fromEntries(
    Object.entries(input.state.revive?.sessions ?? {}).map(([id, record]) => [id, record.revivedAt]),
  );
  // Handed to the core at this start: brought back NOW, or when the Warden revived it, whichever is LATER (an old revive record must
  // not make a ferret the core brings back today look as if it was brought back days ago).
  for (const id of seen?.broughtBack ?? []) {
    const before = Date.parse(revivedAt[id] ?? '');
    revivedAt[id] =
      Number.isFinite(before) && before > input.watchSinceMs
        ? (revivedAt[id] as string)
        : isoFromMs(input.watchSinceMs);
  }
  const plan = planIdleAlone({
    candidates,
    reads,
    fleet: input.fleet,
    memory,
    overdue: input.overdue,
    mayPush: input.mayNudge,
    cli: input.cli,
    nowMs,
    revivedAt,
    restartAtMs: latch?.atMs,
    recentPushes: (input.state.idleAlonePushes ?? []).map(at => Date.parse(at)).filter(Number.isFinite),
  });
  // The hour's cap: ONE line when it starts to hold a push back, and one when it lets go.
  if (plan.heldForHour && input.heldForHour !== true) input.journal('fleet.warden_idle_alone_held', { reason: 'hour' });
  if (!plan.heldForHour && input.heldForHour === true)
    input.journal('fleet.warden_idle_alone_resumed', { reason: 'hour' });
  const kept: Record<string, IdleAloneTold> = { ...plan.memory };
  for (const act of plan.acts) await carryOut(input, port, act, kept);
  const { idleAlone: _before, idleAlonePushes: _pushes, bootSeen: _boot, ...rest } = input.state;
  const bootNow = seen?.bootId;
  // The service's own list of push instants: the last hour only, so it stays small.
  const hourOf = [
    ...(input.state.idleAlonePushes ?? []).filter(at => nowMs - Date.parse(at) < 60 * 60_000),
    ...plan.pushedAtMs.map(isoFromMs),
  ];
  const state = {
    ...rest,
    ...(Object.keys(kept).length === 0 ? {} : { idleAlone: kept }),
    ...(hourOf.length === 0 ? {} : { idleAlonePushes: hourOf }),
    // The boot this daemon saw, for the next start to compare with (never an unknown one).
    ...(bootNow === undefined || bootNow === '' || bootNow === 'unknown' ? {} : { bootSeen: bootNow }),
  } as S;
  return { state, rows: plan.rows, heldForLoad: false, heldForHour: plan.heldForHour };
}

/** Do one act and record what happened: a refusal because the link went is forgotten, any other failure is tried no more this episode. */
async function carryOut(
  input: IdleAloneRunInput<IdleAloneState>,
  port: WardenIdleAlonePort,
  act: IdleAloneAct,
  kept: Record<string, IdleAloneTold>,
): Promise<void> {
  const before = kept[act.ferret] ?? { episode: act.episode };
  const forget = (): void => {
    const old = input.state.idleAlone?.[act.ferret];
    if (old === undefined) delete kept[act.ferret];
    else kept[act.ferret] = old;
  };
  try {
    if (act.kind === 'push') {
      await input.nudge(act.ferret, act.message);
      kept[act.ferret] = { ...before, episode: act.episode, pushedAt: input.at };
      input.journal('fleet.warden_idle_alone_told', { sessionId: act.ferret, via: 'push' });
      return;
    }
    // The way up, before anything is told. A call that throws: nothing is told this way, and it is not tried again this episode.
    if (port.wayUp !== undefined) {
      await port.wayUp({
        key: `idle-alone:${act.episode}`,
        ferret: act.ferret,
        lead: act.lead,
        sentence: act.sentence,
        canDo: act.canDo,
      });
    } else {
      await input.nudge(act.lead, `${act.sentence} ${act.canDo.join('; ')}.`);
    }
    kept[act.ferret] = { ...before, episode: act.episode, wayUpAt: input.at, wayUpTo: act.lead };
    input.journal('fleet.warden_idle_alone_told', { sessionId: act.ferret, via: 'way-up', to: act.lead });
  } catch (error) {
    if (error instanceof OfflineRefusedError) return forget();
    kept[act.ferret] =
      act.kind === 'push'
        ? { ...before, episode: act.episode, pushFailedAt: input.at }
        : { ...before, episode: act.episode, wayUpFailedAt: input.at };
    input.journal('fleet.warden_idle_alone_failed', {
      sessionId: act.ferret,
      via: act.kind === 'push' ? 'push' : 'way-up',
    });
  }
}
