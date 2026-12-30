import type { AskRow, AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { findAll, QUESTION_TYPES } from './ask-reads.ts';
import {
  type FerretEndCause,
  type FerretId,
  type FerretsApi,
  type FerretSummary,
  recordedFamilyOfKey,
} from '@ferretry/core-ferrets/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import {
  type ExchangeSend,
  type LivenessTarget,
  textFingerprint,
  type ReviveEvent,
  WARDEN_LABEL,
  type WardenFleetSession,
  type WardenLivenessMonitor,
  type WardenSessionStatus,
  isTerminalStatus,
  withBatchMembers,
  withLivenessLedger,
} from './lib/index.ts';

interface TurnMemory {
  /** The conversation's own turn id last seen, and the ordinal the sweep counts it as. */
  readonly id: string | undefined;
  readonly ordinal: number;
  readonly endedAt?: string;
}

/**
 * The sweep counts turns (`turn: 3`); Conversation names them (`turn_k3…`). The ordinal is the number of distinct turn
 * ids this daemon has seen for a ferret since it began watching, which is all the liveness track needs: "a new turn
 * starts every clock again".
 */
export class TurnOrdinals {
  private readonly seen = new Map<string, TurnMemory>();

  see(ferret: string, id: string | undefined): number {
    const before = this.seen.get(ferret);
    if (id === undefined || before?.id === id) return before?.ordinal ?? 0;
    const ordinal = (before?.ordinal ?? 0) + 1;
    this.seen.set(ferret, { id, ordinal });
    return ordinal;
  }

  ended(ferret: string, id: string, endedAt: string): void {
    const ordinal = this.see(ferret, id);
    this.seen.set(ferret, { id, ordinal, endedAt });
  }

  endedAt(ferret: string): string | undefined {
    return this.seen.get(ferret)?.endedAt;
  }
}

/**
 * Whether a stopped ferret's end is one the Warden counts as a failure (today's session status `failed`): the terminal
 * vanished, a signal killed the agent, it exited non-zero, or it never started. A stop, a `signal done` and a clean
 * exit are somebody's decision (or a plain finish), and a stopped ferret that records no cause is read as stopped.
 */
const FAILED_ENDS: ReadonlySet<FerretEndCause['kind']> = new Set([
  'tmux_crashed',
  'terminal_gone',
  'signal',
  'agent_crashed',
  'start_failed',
]);

// A harness that exited because its login ended (end cause `login_ended`, written by Ferrets) reads `login_ended`: NOT failed and
// NOT terminal, so the ferret stays a subject — it is moved or parked, and never revived in place (`classifyEnd`). A ferret still
// RUNNING on a login that ended is a subject because its LOGIN reads `ended` (`loginEndedSubjects`); `FerretSummary` has no status word.
export const statusOf = (ferret: FerretSummary): WardenSessionStatus => {
  if (ferret.state === 'stopped' && ferret.cause !== undefined) {
    if (FAILED_ENDS.has(ferret.cause.kind)) return 'failed';
    if (ferret.cause.kind === 'completed') return 'completed';
    if (ferret.cause.kind === 'login_ended') return 'login_ended';
  }
  switch (ferret.state) {
    case 'starting':
      return 'starting';
    case 'working':
    case 'idle':
      return 'running';
    case 'stopped':
      return 'stopped';
  }
};

/**
 * The one terminal event a stopped ferret's end is, in the shape today's session journal gave the revive
 * (`classifyEnd` reads only the LAST one): Ferrets records WHY it ended (`FerretSummary.cause`), so the journal the
 * revive used to read is rebuilt from that single fact. A ferret that has not ended, or records no cause, has none.
 * Ferrets tells a vanished terminal from a crashed tmux server; the revive planner makes that call itself from a
 * fleet-wide death, as today, so both read as the pane gone.
 */
export function reviveEventsOf(ferret: FerretSummary | undefined): readonly ReviveEvent[] {
  if (ferret === undefined || ferret.state !== 'stopped' || ferret.cause === undefined) return [];
  const time = ferret.stateAt;
  const cause = ferret.cause;
  switch (cause.kind) {
    case 'tmux_crashed':
    case 'terminal_gone':
      return [{ type: 'session.exited', time, data: { status: 'failed', pane: 'gone' } }];
    case 'signal':
      return [{ type: 'session.exited', time, data: { status: 'failed', signal: cause.signal } }];
    case 'agent_crashed':
      return [{ type: 'session.exited', time, data: { status: 'failed', exitCode: cause.exitCode } }];
    case 'clean_exit':
      return [{ type: 'session.exited', time, data: { status: 'stopped', exitCode: 0 } }];
    case 'stopped':
      return [{ type: 'session.stopped', time, data: {} }];
    case 'completed':
      return [{ type: 'session.completed', time, data: {} }];
    case 'start_failed':
      return [{ type: 'session.failed', time, data: {} }];
    case 'login_ended':
      // Nothing to revive: the agent died of its sign-in, and the login's restore is what resumes it (never the journal).
      return [];
  }
}

/**
 * One ferret as the sweep reads it. Ferrets knows who it is and which of four states it is in; the finer facts today's
 * detector measures (pane frames, token counters, tool processes) come from the liveness monitor, laid over this by
 * {@link withLiveness} while Terminals is on. Without it they are absent and the classifiers that need them stay quiet.
 */
export function wardenFleetSession(
  ferret: FerretSummary,
  turn: number,
  turnEndedAt: string | undefined,
  directory: string,
  questionSince?: string,
): WardenFleetSession {
  const stoppedAt = ferret.state === 'stopped' ? ferret.stateAt : undefined;
  // A harness the table has no family for is read as none: the auto-move leaves it alone, it is never taken for Claude.
  const family = recordedFamilyOfKey(ferret.harness);
  return {
    // Today's mapping (`fyd.ts` wardenFleetSession), field for field from what Ferrets records: the start's own mode,
    // its label (a warden is `label === WARDEN_LABEL`), the spawn stamp's lineage and the model. Nothing is read off
    // the name, so a ferret the owner called `warden-0000aa` is supervised like any other.
    config: {
      id: ferret.id,
      // A record without a mode is read as a person's terminal: never swept for silence, never acted on alone.
      mode: ferret.mode ?? 'interactive',
      createdAt: ferret.createdAt,
      updatedAt: ferret.stateAt,
      teammate: ferret.name,
      ...(ferret.label === undefined ? {} : { label: ferret.label }),
      ...(ferret.parent === undefined ? {} : { parent: ferret.parent }),
      // A projection of the spawn stamp: the detector's lineage shield survives the warden being pruned first.
      ...(ferret.provenance === undefined ? {} : { wardenLineage: ferret.provenance.wardenLineage }),
      agent: ferret.runtime ?? ferret.harness,
      ...(family === undefined ? {} : { harness: family }),
      ...(ferret.model === undefined ? {} : { model: ferret.model }),
      // The supervision times it was started with: the liveness reflex times each ferret by its own.
      ...(ferret.nudgeAfterSeconds === undefined ? {} : { nudgeAfterSeconds: ferret.nudgeAfterSeconds }),
      ...(ferret.killAfterSeconds === undefined ? {} : { killAfterSeconds: ferret.killAfterSeconds }),
    },
    state: {
      // A ferret with a question open on its board is waiting on someone (`unattended_question` measures how long).
      status: questionSince !== undefined && ferret.state !== 'stopped' ? 'awaiting_question' : statusOf(ferret),
      startedAt: ferret.createdAt,
      ...(stoppedAt === undefined ? { lastActivityAt: questionSince ?? ferret.stateAt } : { finishedAt: stoppedAt }),
      ...(questionSince !== undefined && ferret.state !== 'stopped'
        ? { turnState: 'needs-input' as const, turnStateAt: questionSince }
        : {}),
      turn,
      // A wait the ferret declared (`fy signal waiting`): it is parked, not stuck, so nothing nudges it for silence.
      // (A ferret still `starting` carries the machine's start line's words in `waiting`, not a wait it declared: nothing to watch.)
      ...(ferret.waiting === undefined || ferret.state === 'stopped' || ferret.state === 'starting'
        ? {}
        : { waiting: { ...ferret.waiting } }),
      // Long work it declared (`fy signal working --for`): not parked, but its silence is expected until then.
      ...(ferret.working === undefined || ferret.state === 'stopped' ? {} : { working: { ...ferret.working } }),
      ...(questionSince === undefined && ferret.state === 'working'
        ? { turnState: 'working' as const, turnStateAt: ferret.stateAt }
        : {}),
      ...(questionSince === undefined && ferret.state === 'idle'
        ? { turnState: 'your-turn' as const, turnStateAt: turnEndedAt ?? ferret.stateAt }
        : {}),
    },
    directory,
    cwd: ferret.folder,
    turn,
    // Without the liveness monitor (Terminals off), Ferrets' own account: a ferret it calls running has a live handle,
    // so `dead_monitor` does not run. With it, {@link withLiveness} says whether the monitor is really watching.
    hasLiveMonitor: ferret.state !== 'stopped',
    observedSince: ferret.stateAt,
    // It said `signal done`: finished, never resumable wreckage and never overdue on a report.
    ...(ferret.finishedAt === undefined ? {} : { hasDoneMarker: true }),
  };
}

export async function readFleet(
  ferrets: FerretsApi,
  conversation: ConversationApi,
  asks: AsksApiV2,
  turns: TurnOrdinals,
  directoryOf: (ferret: string) => string,
): Promise<readonly WardenFleetSession[]> {
  const all = await ferrets.list();
  const questions = await openQuestions(asks);
  return await Promise.all(
    all.map(async ferret => {
      const current =
        ferret.state === 'stopped' ? undefined : await conversation.currentTurn(ferret.id).catch(() => undefined);
      const ordinal = turns.see(ferret.id, current);
      return wardenFleetSession(
        ferret,
        ordinal,
        turns.endedAt(ferret.id),
        directoryOf(ferret.id),
        questions.get(ferret.id),
      );
    }),
  );
}

/** A ferret's own ask that wants an answer: raised by a ferret, and not a notice or a task. */
const isQuestion = (ask: AskRow): boolean => ask.raisedBy === 'agent';

/**
 * Whether one ferret has a question of its own open (today's `pendingQuestion`). An Asks that cannot be read throws:
 * the caller is a refusal check, and an unknown answer must not read as "no question".
 */
export async function hasOpenQuestion(asks: AsksApiV2, ferret: FerretId): Promise<boolean> {
  const open = await findAll(asks, { in: `ferret:${ferret}`, state: ['open'], type: [...QUESTION_TYPES] });
  return open.some(ask => isQuestion(ask) && ask.from === ferret);
}

/**
 * Whether one ferret has something open the owner can answer: a question, or an item on a topic it made (type `agenda`). The
 * coach counts both, so a ferret that raised its ask with `fy topic agenda new` is not told to raise it again. The fleet's
 * "waiting on a question" reading (`openQuestions`) stays questions only: a ferret with just a got-it item is not waiting.
 * One that is asked with another ferret's open one counts: the owner is asked it there.
 */
export async function hasOpenAskOrItem(asks: AsksApiV2, ferret: FerretId): Promise<boolean> {
  const open = await findAll(asks, { in: `ferret:${ferret}`, state: ['open'], type: [...QUESTION_TYPES, 'agenda'] });
  return (
    open.some(ask => isQuestion(ask) && ask.from === ferret) || ((await asks.standingItems?.(ferret)) ?? []).length > 0
  );
}

/** The oldest open question each ferret has raised itself (a ferret's own ask that wants an answer, not a notice). */
async function openQuestions(asks: AsksApiV2): Promise<ReadonlyMap<string, string>> {
  const since = new Map<string, string>();
  try {
    for (const ask of await findAll(asks, { in: 'machine', state: ['open'], type: [...QUESTION_TYPES] }))
      if (ask.from !== undefined && isQuestion(ask) && (since.get(ask.from) ?? '￿') > ask.at)
        since.set(ask.from, ask.at);
  } catch {
    // Asks unreadable: no ferret is thought to be waiting, which is the quiet reading.
  }
  return since;
}

/** At most this many pages of one ferret's send ledger are read in one look (a ledger is bounded; a loop is a bug). */
const SEND_PAGES = 64;

/**
 * Every send one ferret was sent, the latest line of each, as the overdue-report check reads it (today's
 * `exchanges.sends`: the send ledger with the batch members its queue says rode one turn). Throws when Conversation
 * cannot be read: the sweep treats an unreadable ledger as proving nothing this sweep.
 */
export async function exchangeSends(conversation: ConversationApi, ferret: FerretId): Promise<readonly ExchangeSend[]> {
  const sends: ExchangeSend[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < SEND_PAGES; page++) {
    const listed = await conversation.sends(ferret, cursor);
    for (const send of listed.sends)
      sends.push({
        sendId: send.sendId,
        from: send.from,
        acceptedAt: send.acceptedAt,
        turn: send.turn,
        replyExpected: send.replyExpected,
        fate: send.fate,
      });
    if (listed.nextCursor === undefined || listed.nextCursor === null) break;
    cursor = listed.nextCursor;
  }
  const queued = (await conversation.queue(ferret)).messages;
  // The label a message was sent with lives on the queue's copy of it (the ledger does not hold it).
  const labels = new Map(
    queued.flatMap(message => (message.label === undefined ? [] : [[message.id, message.label] as const])),
  );
  return withBatchMembers(
    sends.map(send => {
      const label = send.sendId === undefined ? undefined : labels.get(send.sendId);
      return label === undefined ? send : { ...send, label };
    }),
    queued,
  );
}

/** What the sweep reads of the liveness monitor for one ferret (today's `wardenFleetSession` overlay, `fyd.ts`). */
export type LivenessOverlay = Pick<
  WardenLivenessMonitor,
  'ledger' | 'watching' | 'frozenAt' | 'observedSince' | 'leftoverBrowserSince'
>;

/**
 * A ferret with what the liveness monitor saw laid over it, as today: its ledger over its own state, watched only
 * while the monitor has looked at it recently (a working ferret it cannot look at is a `dead_monitor`), frozen when
 * the reflex confirmed it, silence measured from when this daemon began watching (now, for one no tick has reached),
 * and since when a browser it launched has outlived its turn. `leftovers: false` (Browsers off) leaves that last
 * fact out, so the leftover check does not run: nothing could close what it found.
 */
export function withLiveness(
  session: WardenFleetSession,
  monitor: LivenessOverlay,
  nowIso: string,
  leftovers: boolean,
): WardenFleetSession {
  const id = session.config.id;
  const { frozenAt: _frozen, leftoverBrowserSince: _leftover, ...rest } = session;
  const frozenAt = monitor.frozenAt(id);
  const leftoverBrowserSince = leftovers ? monitor.leftoverBrowserSince(id) : undefined;
  return {
    ...rest,
    state: withLivenessLedger(session.state, monitor.ledger(id)),
    hasLiveMonitor: monitor.watching(id),
    ...(frozenAt === undefined ? {} : { frozenAt }),
    observedSince: monitor.observedSince(id) ?? nowIso,
    ...(leftoverBrowserSince === undefined ? {} : { leftoverBrowserSince }),
  };
}

/**
 * The ferrets the liveness monitor may look at (today's `targets`): every ferret the sweep reads, wardens excluded.
 * A ferret that declared a wait is parked, one that declared long work (`workingUntil`) is held back until then,
 * and each is timed by its own `nudgeAfterSeconds` / `killAfterSeconds`, both
 * read from Ferrets' summary (the defaults apply where it names none).
 */
export function livenessTargets(fleet: readonly WardenFleetSession[]): readonly LivenessTarget[] {
  return fleet
    .filter(session => session.config.label !== WARDEN_LABEL)
    .map(session => ({
      id: session.config.id,
      status: session.state.status,
      turn: session.turn ?? 0,
      mode: session.config.mode,
      waiting: session.state.waiting !== undefined,
      ...(session.state.working === undefined ? {} : { workingUntil: session.state.working.until }),
      ...(session.state.turnState === undefined ? {} : { turnState: session.state.turnState }),
      ...(session.config.nudgeAfterSeconds === undefined
        ? {}
        : { nudgeAfterSeconds: session.config.nudgeAfterSeconds }),
      ...(session.config.killAfterSeconds === undefined ? {} : { killAfterSeconds: session.config.killAfterSeconds }),
    }));
}

/** How many of the newest transcript events the liveness digest covers: enough that a new one always changes it. */
export const LIVENESS_TAIL_EVENTS = 20;

/**
 * A fingerprint of the ferret's transcript tail, from Conversation (the transcript's owner): it moves when the
 * conversation grows. Its input is today's (`operatorReads.logs(id, 20)`): the masked log text of the newest events of
 * EVERY kind — reasoning, usage, turn markers and compactions as well as messages and tool calls — so a long think
 * that writes only reasoning still moves it. Total: a transcript that cannot be read, or a Conversation without that
 * read, is `undefined`, no evidence this tick. Only the fingerprint is kept, never the text.
 */
export async function transcriptDigest(conversation: ConversationApi, ferret: FerretId): Promise<string | undefined> {
  if (conversation.transcriptLog === undefined) return undefined;
  const tail = await conversation.transcriptLog(ferret, { limit: LIVENESS_TAIL_EVENTS }).catch(() => undefined);
  return tail?.ok === true ? textFingerprint(tail.value.log) : undefined;
}

/**
 * What the MODEL has written, from the transcript's structured tail by AUTHOR: when its newest assistant message or tool call
 * was written. The Warden's own message and the harness's "Request interrupted" echo are user-role events and are never read as
 * the ferret answering. Total: a tail that cannot be read, is empty, or whose newest model event carries no instant is
 * `undefined` — no evidence either way, and never counted as silence. A tail with no model event at all is `{}`.
 */
export async function modelEvidence(
  conversation: ConversationApi,
  ferret: FerretId,
): Promise<{ readonly at?: string } | undefined> {
  const tail = await conversation.transcriptEvents(ferret, { limit: LIVENESS_TAIL_EVENTS }).catch(() => undefined);
  if (tail?.ok !== true || tail.value.events.length === 0) return undefined;
  const newest = tail.value.events.findLast(
    event => event.role === 'assistant' && (event.kind === 'message' || event.kind === 'tool-call'),
  );
  if (newest === undefined) return {};
  return newest.timestamp === undefined ? undefined : { at: newest.timestamp };
}

/**
 * The fleet with every ferret that sits on a usage limit read as `rate_limited` (today's session status). Ferrets' own
 * summary has four states and none of them is a limit; the one place a limit is found is the pane limits it publishes
 * (`FerretsApi.paneLimits`, one row per live ferret whose session says it is parked on one). A ferret that has
 * stopped is never read as limited: there is nothing on that login to move. Pure.
 */
export function withRateLimited(
  fleet: readonly WardenFleetSession[],
  limited: LimitedFerrets,
): readonly WardenFleetSession[] {
  if (limited.size === 0) return fleet;
  return fleet.map(session => {
    if (!limited.has(session.config.id) || isTerminalStatus(session.state.status)) return session;
    // The reset time the harness showed rides along: it is what the auto-move waits for and resumes at.
    const resetAt = limited.get(session.config.id);
    return {
      ...session,
      state: {
        ...session.state,
        status: 'rate_limited' as const,
        ...(resetAt === undefined ? {} : { quota: { resetAt } }),
      },
    };
  });
}

/** The ferrets parked on a usage limit, each with when it resets (epoch ms; absent when the harness gave no time). */
export type LimitedFerrets = ReadonlyMap<string, number | undefined>;

/**
 * The ferrets Ferrets says are parked on a limit now, with their reset times; none when it cannot say (the move then sees
 * no limit). Ferrets stops publishing a limit the moment its reset passes, which is exactly when a ferret that waited
 * for it is due to be resumed: `waiting` names the ferrets the Warden remembers waiting, and each one whose limit is no
 * longer published is read again through its prompt, which still carries the limit (and its past reset time) while the
 * session document says it is parked on one. A ferret whose prompt cannot be read is simply not limited this sweep.
 * `strict`: a read of the pane limits that fails THROWS instead of answering "none" (the stop ladder reads "none" as "running", so it
 * would rather change nothing in that look).
 */
export async function limitedFerrets(
  ferrets: Pick<FerretsApi, 'paneLimits' | 'prompt'>,
  waiting: readonly string[] = [],
  strict = false,
): Promise<LimitedFerrets> {
  const limited = new Map<string, number | undefined>();
  try {
    for (const limit of (await ferrets.paneLimits?.()) ?? []) limited.set(limit.ferret, limit.retryAt);
  } catch (error) {
    if (strict) throw error;
    return new Map();
  }
  for (const id of waiting) {
    if (limited.has(id)) continue;
    const prompt = await ferrets.prompt?.(id as FerretId).catch(() => undefined);
    if (prompt?.limit !== undefined) limited.set(id, prompt.limit.retryAt);
  }
  return limited;
}
