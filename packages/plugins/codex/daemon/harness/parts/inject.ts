import { milliseconds, seconds, type Duration } from '@ferretry/std';
import type { FerretId } from '@ferretry/kernel/contract';
import type { HarnessProtocolSendResult } from '@ferretry/core-ferrets/contract';
import type { HarnessPart } from './context.ts';
import { z } from 'zod';
import type {
  CodexProtocolSend,
  CodexProtocolSendResult,
  CodexProtocolThread,
  CodexProtocolTurns,
} from '../../../contract/protocol-route.ts';
import type { ThreadQueueAddParams } from '../../../contract/app-server/generated/0.174.0/v2/ThreadQueueAddParams.ts';
import { parseQueueAddReply, parseTurnStartReply, type CodexEvent } from '../../lib/app-server/events.ts';
import { isBusy, isIdle, threadView, type CodexView } from '../../lib/app-server/view.ts';
import { CODEX_LAUNCH_SETTINGS } from '../../../contract/index.ts';
import { stopProtocol } from './stop.ts';

const deletedProof = z.object({ deleted: z.literal(true) });
/** Codex 0.170.0 rejects queue item 101; the P7 SIT measures the cap and a complete limit=100 snapshot. */
const MAX_QUEUED_SUBMISSIONS = 100;
const queueProof = z.object({ data: z.array(z.object({ id: z.string().min(1) })), nextCursor: z.string().nullable() });
const historyProof = z.object({
  thread: z.object({
    id: z.string(),
    turns: z.array(
      z.object({
        id: z.string().min(1),
        items: z.array(
          z
            .object({ type: z.string(), clientId: z.string().nullable().optional() })
            .refine(item => item.type !== 'userMessage' || item.clientId !== undefined),
        ),
      }),
    ),
  }),
});

/**
 * How long to wait between two reads of the history, and how many reads in all (the last one is not followed by a wait): about 7 s of
 * pauses, inside the 10 s abort of one hand-over. A turn the server is opening on a loaded box can take seconds to record its user
 * message, and a message that IS running must not be shown as unaccounted; this wait is paid only on an ambiguous start, never on a send
 * the server answered.
 */
const HISTORY_WAIT = milliseconds(300);
const HISTORY_READS = 25;

/** What a caller lends to wait between reads (the kernel clock's sleep); without one the history is read once. */
type Pause = (delay: Duration) => Promise<void>;

/**
 * Read the server after an ambiguous mutation. It ends in exactly three ways and NEVER in "not started": only our own
 * confirmed delete (`deleted: true`, in sendProtocol) proves the item was never run.
 *
 * Why not absence: the pinned server may start an item ITSELF while the thread is idle (measured by the P7 SIT under load:
 * queue/start then answers "queued submission not found", the delete says `deleted: false`). That item has left the queue
 * but its turn is not in the history yet, or is there with no user message yet (empty, or only the compaction that runs
 * before it). A history with no turn of ours is therefore NOT proof the item did not run, whatever the newest turn looks like.
 *
 *   - the item is still queued           -> queued (leave it for the TUI; never re-add it);
 *   - a turn holds our client message id -> started;
 *   - neither: with a pause, read again a few times (the turn may be opening); then unconfirmed, which the Mailbox keeps
 *     as unknown under this send's key and never types again.
 */
async function resolveSubmission(
  thread: CodexProtocolThread<CodexEvent, CodexView>,
  submissionId: string,
  clientUserMessageId: string,
  pause?: Pause,
): Promise<CodexProtocolSendResult> {
  const uncertain = { kind: 'unavailable', reason: 'unconfirmed' } as const;
  for (let read = 1; ; read += 1) {
    const listed = await thread.link.request(
      'thread/queue/list',
      { threadId: thread.threadId, limit: MAX_QUEUED_SUBMISSIONS },
      { timeoutMs: INJECT_TIMEOUT },
    );
    if (!listed.ok) return uncertain;
    const queue = queueProof.safeParse(listed.result);
    // Offsets race with deletions: a target can move into a page already read. Only ONE complete snapshot is trusted.
    if (!queue.success || queue.data.nextCursor !== null || queue.data.data.length > MAX_QUEUED_SUBMISSIONS)
      return uncertain;
    // Keep a surviving submission for the TUI to drain, even if the start/delete reply was lost. Never re-add it.
    if (queue.data.data.some(item => item.id === submissionId)) return { kind: 'queued', submissionId };
    // Queue first, history second: a TUI draining the item between reads must appear in the later history.
    const turns = await readTurns(thread);
    if (turns === undefined) return uncertain;
    const delivered = turns.find(turn =>
      turn.items.some(item => item.type === 'userMessage' && item.clientId === clientUserMessageId),
    );
    if (delivered !== undefined) return { kind: 'started', turnId: delivered.id };
    if (pause === undefined || read >= HISTORY_READS) return uncertain;
    await pause(HISTORY_WAIT);
  }
}

async function readTurns(thread: CodexProtocolThread<CodexEvent, CodexView>) {
  const read = await thread.link.request(
    'thread/read',
    { threadId: thread.threadId, includeTurns: true },
    { timeoutMs: INJECT_TIMEOUT },
  );
  if (!read.ok) return undefined;
  const history = historyProof.safeParse(read.result);
  return history.success && history.data.thread.id === thread.threadId ? history.data.thread.turns : undefined;
}

/** Both operations share the same thread owner and read its view afresh on each call. */
export function protocolTurns(thread: CodexProtocolThread<CodexEvent, CodexView>): CodexProtocolTurns {
  return {
    send: input => sendProtocol(thread, input),
    stop: expectedTurnId => stopProtocol(thread, expectedTurnId),
  };
}

/**
 * Queue, then start that exact item (D5/M15). Either view can be stale: turn/start would merge into another
 * client's turn, and queue/add alone would strand an item if the server is already idle. Queue/start refuses
 * an active/pending turn atomically on 0.170; that server proof means the item will run after it, never steer it.
 * Lost acknowledgements are resolved from the exact queue item and its client message id in turn history.
 * Only a delete the server CONFIRMED permits a typed fallback; failed reads stay unconfirmed without deleting anything.
 */
export async function sendProtocol(
  thread: CodexProtocolThread<CodexEvent, CodexView>,
  input: CodexProtocolSend,
  clientUserMessageId: string = crypto.randomUUID(),
  pause?: Pause,
): Promise<CodexProtocolSendResult> {
  if (thread.link.state !== 'ready') return { kind: 'unavailable', reason: 'link-down' };
  const view = threadView(thread.view(), thread.threadId);
  if (view === undefined || view.status === 'unknown' || view.status === 'notLoaded' || view.status === 'systemError')
    return { kind: 'unavailable', reason: 'unproved-view' };
  if (input.expectedTurnId !== undefined && input.expectedTurnId !== view.activeTurnId)
    return { kind: 'unavailable', reason: 'stale-turn' };
  const text = [{ type: 'text' as const, text: input.text, text_elements: [] }];
  if (!isIdle(view) && !isBusy(view)) return { kind: 'unavailable', reason: 'unproved-view' };
  const params = {
    threadId: thread.threadId,
    input: text,
    clientUserMessageId,
  } satisfies ThreadQueueAddParams;
  const answer = await thread.link.request('thread/queue/add', params, { timeoutMs: INJECT_TIMEOUT });
  if (!answer.ok) return { kind: 'unavailable', reason: answer.reason === 'refused' ? 'refused' : 'unconfirmed' };
  const proof = parseQueueAddReply(answer.result);
  if (proof.type !== 'queued' || proof.submissionId.length === 0) return { kind: 'unavailable', reason: 'unconfirmed' };
  // These parameters are generated by pinned 0.170's experimental API and measured by the P7 SIT.
  const queued = { threadId: thread.threadId, queuedSubmissionId: proof.submissionId };
  const started = await thread.link.request('thread/queue/start', queued, { timeoutMs: INJECT_TIMEOUT });
  if (started.ok) {
    const turn = parseTurnStartReply(started.result);
    return turn.type === 'turn-accepted' && turn.turnId.length > 0
      ? { kind: 'started', turnId: turn.turnId }
      : resolveSubmission(thread, proof.submissionId, proof.clientUserMessageId, pause);
  }
  if (started.reason !== 'refused')
    return resolveSubmission(thread, proof.submissionId, proof.clientUserMessageId, pause);
  // Only the pinned server's specific busy refusal proves a turn is pending; our local view proves nothing here.
  if (started.code === -32600 && started.message === 'thread already has an active or pending turn')
    return { kind: 'queued', submissionId: proof.submissionId };
  // An unsupported/refused start must not leave an idle item stranded. A lost delete reply can mean it committed:
  // read queue + history before deciding between leaving it to run or already delivered; otherwise it stays unconfirmed.
  const removed = await thread.link.request('thread/queue/delete', queued, { timeoutMs: INJECT_TIMEOUT });
  return removed.ok && deletedProof.safeParse(removed.result).success
    ? { kind: 'unavailable', reason: 'queue-not-started' }
    : resolveSubmission(thread, proof.submissionId, proof.clientUserMessageId, pause);
}

/** How long one `codex queue` hand-over may take: the spike measured under a second; this is the ceiling. */
const INJECT_TIMEOUT = seconds(10);

/** A message larger than this is typed as before: it travels as one argv entry, and a huge one is not a chat message. */
const MAX_INJECT_BYTES = 64 * 1024;

/** A conversation id is one plain token before it reaches an argv (never an option, never a space). */
const PLAIN_THREAD = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;

/** The recorded launch selects the shared protocol link or the typed TUI's existing queue. */
export const injectPart: HarnessPart<'inject' | 'sendProtocol' | 'deliveryChannel' | 'queueGate' | 'turnLog'> = ({
  options,
  kernel,
  locate,
  rollouts,
  homeOf,
  launchedSqliteHome,
}) => {
  const unavailable = (reason: string): HarnessProtocolSendResult => ({ outcome: 'unavailable', reason });
  const handoff = async (ferret: FerretId, text: string, protocolOnly: boolean): Promise<HarnessProtocolSendResult> => {
    let dispatched = false;
    let key: string | undefined;
    try {
      if (new TextEncoder().encode(text).length > MAX_INJECT_BYTES) return unavailable('the message is too large');
      const recorded = await kernel.state.read(CODEX_LAUNCH_SETTINGS, ferret);
      if (!recorded.ok) return unavailable('the launch settings could not be read');
      if (recorded.value?.channel === 'protocol') {
        const threads = options.protocol?.threads;
        if (threads === undefined) return unavailable('the protocol route is not available');
        const controller = new AbortController();
        const cancel = kernel.clock.after(INJECT_TIMEOUT, () => controller.abort());
        try {
          const connection = await threads.thread(ferret, controller.signal);
          if (connection === undefined || controller.signal.aborted)
            return unavailable('the protocol link is not ready');
          // Read once, before dispatch: a failed view read proves no mutation was attempted. The exact-item queue
          // start still judges a stale snapshot atomically; this is the same path for inject and the Tail.
          const view = connection.view();
          key = crypto.randomUUID();
          dispatched = true;
          const sent = await sendProtocol({ ...connection, view: () => view }, { text }, key, delay =>
            kernel.clock.sleep(delay, controller.signal),
          );
          if (sent.kind !== 'unavailable') return { outcome: 'handed', key };
          return sent.reason === 'unconfirmed'
            ? { outcome: 'uncertain', key, reason: 'Codex did not confirm the protocol send' }
            : unavailable(sent.reason);
        } finally {
          cancel();
        }
      }
      if (protocolOnly) return unavailable('this ferret was launched on the typed channel');
      return await injectTyped(ferret, text);
    } catch {
      if (dispatched) return { outcome: 'uncertain', key, reason: 'the protocol send did not report what happened' };
      kernel.log.warn('codex could not hand the message over; it will be typed', { ferret });
      return unavailable('Codex could not prepare the send');
    }
  };

  const injectTyped = async (ferret: FerretId, text: string): Promise<HarnessProtocolSendResult> => {
    const spawn = kernel.spawn;
    if (spawn === undefined) return unavailable('the queue program is not available');
    const thread = (await rollouts.provedConversation(ferret))?.id;
    if (thread === undefined || !PLAIN_THREAD.test(thread)) return unavailable('the conversation is not proved');
    // Codex starts nothing from its queue after a turn that was cut off, until something is typed in its window: a message
    // queued now would be acknowledged and stay there. Typed, it runs, and Codex then gives out what its queue still holds.
    const { gate, runs } = await rollouts.turnLog(ferret);
    if (gate === 'shut') return unavailable('Codex holds its queue after a cut-off turn');
    // A log that names a turn without proving that it still runs may never tell its end: typed, the message is not out of reach.
    if (gate === 'after-turn' && runs !== true) return unavailable('Codex names a turn that may never end');
    const location = await locate();
    if (location.outcome !== 'located') return unavailable('Codex could not be located');
    const sqlite = await launchedSqliteHome(ferret);
    if (sqlite === undefined) return unavailable('the queue database is not known');
    // The located codex itself, never `env` (which would let this plugin run any program): CODEX_HOME goes in the
    // child's environment. `--message=<text>` keeps a message that starts with `-` from reading as an option.
    const result = await spawn.run(location.path, ['queue', '--thread', thread, `--message=${text}`], {
      env: { CODEX_HOME: homeOf(ferret), CODEX_SQLITE_HOME: sqlite },
      timeout: INJECT_TIMEOUT,
    });
    // Codex's own acknowledgement is the proof, whatever the exit: a message it said it queued is never typed again.
    const queued = new RegExp(`Queued message \\S+ for thread ${thread}`, 'u');
    if (queued.test(result.stdout)) return { outcome: 'handed' };
    if (result.exitCode === null) {
      kernel.log.warn('codex queue was cut off; the message may still land and is not sent again', {
        ferret,
        thread,
        signal: result.signal,
      });
      return { outcome: 'uncertain', reason: 'the queue program was cut off after the message may have left' };
    }
    kernel.log.warn('codex queue did not hand a message over; it will be typed', {
      ferret,
      thread,
      exitCode: result.exitCode,
      signal: result.signal,
    });
    return unavailable('the queue program did not accept the message');
  };

  return {
    queueGate: ferret => rollouts.queueGate(ferret),
    turnLog: ferret => rollouts.turnLog(ferret),
    deliveryChannel: async ferret => {
      try {
        const recorded = await kernel.state.read(CODEX_LAUNCH_SETTINGS, ferret);
        if (!recorded.ok || recorded.value === undefined) return undefined;
        return recorded.value.channel === 'protocol' ? 'app-server' : 'typed';
      } catch {
        return undefined;
      }
    },
    sendProtocol: (ferret, text) => handoff(ferret, text, true),
    /**
     * A protocol launch queues and starts the exact item; a server-side busy refusal keeps it for the next turn.
     * An absent or
     * stale link is unavailable, so Ferrets types the message; an acknowledgement lost after dispatch is uncertain,
     * so it is never typed twice. The global Live replies switch does not disable an explicit protocol launch's send.
     *
     * Hands the message to the RUNNING Codex TUI through Codex's own queue (`codex queue --thread <id> --message <text>`),
     * typing nothing: it lands as the next user turn whether the thread is idle or busy. It runs with the ferret's own
     * `CODEX_HOME` and the SAME `CODEX_SQLITE_HOME` the TUI was launched with, as its launch RECORDED it: a Ferretry
     * launch always carries `-c` overrides, so Codex runs its app server inside the TUI, and `codex queue` reaches it
     * only through the queue database (`queue_1.sqlite`) the TUI polls. A pooled ferret's TUI reads the pool's database,
     * so a queue written into the home's own copy is acknowledged by Codex and never seen (16 Dec 2026, Codex 0.170.0).
     * Both are always set in the child, so nothing inherited can decide. A launch that recorded none is `unavailable`,
     * so the message is typed instead, and so is one after a turn that was cut off (a stop, Escape): Codex holds its queue
     * then until something is typed (29 Dec 2026, Codex 0.170.0). `handed` only on exit 0 AND Codex's own
     * "Queued message <id> for thread <thread>" line; anything else answers `unavailable` and sent nothing, so Ferrets
     * types the message as before. Total. The message text is never logged: ids only.
     */
    async inject(ferret: FerretId, text: string): Promise<'handed' | 'unavailable' | 'uncertain'> {
      return (await handoff(ferret, text, false)).outcome;
    },
  };
};
