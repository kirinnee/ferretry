import { seconds } from '@ferretry/std';
import type { FerretId } from '@ferretry/kernel/contract';
import type { HarnessPart } from './context.ts';
import { z } from 'zod';
import type {
  CodexProtocolSend,
  CodexProtocolSendResult,
  CodexProtocolThread,
  CodexProtocolTurns,
} from '../../../contract/protocol-route.ts';
import type { TurnStartParams } from '../../../contract/app-server/generated/0.174.0/v2/TurnStartParams.ts';
import type { ThreadQueueAddParams } from '../../../contract/app-server/generated/0.174.0/v2/ThreadQueueAddParams.ts';
import type { CodexEvent } from '../../lib/app-server/events.ts';
import { isBusy, isIdle, threadView, type CodexView } from '../../lib/app-server/view.ts';
import { CODEX_LAUNCH_SETTINGS } from '../../../contract/index.ts';
import { stopProtocol } from './stop.ts';

const startProof = z.object({ turn: z.object({ id: z.string().min(1) }) });
const queueProof = z.object({ queuedSubmission: z.object({ id: z.string().min(1) }) });

/** Both operations share the same thread owner and read its view afresh on each call. */
export function protocolTurns(thread: CodexProtocolThread<CodexEvent, CodexView>): CodexProtocolTurns {
  return {
    send: input => sendProtocol(thread, input),
    stop: expectedTurnId => stopProtocol(thread, expectedTurnId),
  };
}

/**
 * Send on the shared, proved thread. Busy means NEXT turn (D5), never `turn/start`'s implicit steer.
 * An acknowledgement lost after dispatch is unconfirmed: the harness must not type the message a second time.
 */
export async function sendProtocol(
  thread: CodexProtocolThread<CodexEvent, CodexView>,
  input: CodexProtocolSend,
): Promise<CodexProtocolSendResult> {
  if (thread.link.state !== 'ready') return { kind: 'unavailable', reason: 'link-down' };
  const view = threadView(thread.view(), thread.threadId);
  if (view === undefined || view.status === 'unknown' || view.status === 'notLoaded' || view.status === 'systemError')
    return { kind: 'unavailable', reason: 'unproved-view' };
  if (input.expectedTurnId !== undefined && input.expectedTurnId !== view.activeTurnId)
    return { kind: 'unavailable', reason: 'stale-turn' };
  const text = [{ type: 'text' as const, text: input.text, text_elements: [] }];
  if (isIdle(view)) {
    const params = { threadId: thread.threadId, input: text } satisfies TurnStartParams;
    const answer = await thread.link.request('turn/start', params, { timeoutMs: INJECT_TIMEOUT });
    if (!answer.ok) return { kind: 'unavailable', reason: answer.reason === 'refused' ? 'refused' : 'unconfirmed' };
    const proof = startProof.safeParse(answer.result);
    return proof.success
      ? { kind: 'started', turnId: proof.data.turn.id }
      : { kind: 'unavailable', reason: 'unconfirmed' };
  }
  if (!isBusy(view)) return { kind: 'unavailable', reason: 'unproved-view' };
  const params = {
    threadId: thread.threadId,
    input: text,
    clientUserMessageId: crypto.randomUUID(),
  } satisfies ThreadQueueAddParams;
  const answer = await thread.link.request('thread/queue/add', params, { timeoutMs: INJECT_TIMEOUT });
  if (!answer.ok) return { kind: 'unavailable', reason: answer.reason === 'refused' ? 'refused' : 'unconfirmed' };
  const proof = queueProof.safeParse(answer.result);
  return proof.success
    ? { kind: 'queued', submissionId: proof.data.queuedSubmission.id }
    : { kind: 'unavailable', reason: 'unconfirmed' };
}

/** How long one `codex queue` hand-over may take: the spike measured under a second; this is the ceiling. */
const INJECT_TIMEOUT = seconds(10);

/** A message larger than this is typed as before: it travels as one argv entry, and a huge one is not a chat message. */
const MAX_INJECT_BYTES = 64 * 1024;

/** A conversation id is one plain token before it reaches an argv (never an option, never a space). */
const PLAIN_THREAD = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;

/** The recorded launch selects the shared protocol link or the typed TUI's existing queue. */
export const injectPart: HarnessPart<'inject'> = ({
  options,
  kernel,
  locate,
  rollouts,
  homeOf,
  launchedSqliteHome,
}) => {
  return {
    /**
     * A protocol launch uses its shared, proved thread: idle starts a turn, busy queues the next one. An absent or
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
     * so the message is typed instead. `handed` only on exit 0 AND Codex's own
     * "Queued message <id> for thread <thread>" line; anything else answers `unavailable` and sent nothing, so Ferrets
     * types the message as before. Total. The message text is never logged: ids only.
     */
    async inject(ferret: FerretId, text: string): Promise<'handed' | 'unavailable' | 'uncertain'> {
      try {
        if (new TextEncoder().encode(text).length > MAX_INJECT_BYTES) return 'unavailable';
        const recorded = await kernel.state.read(CODEX_LAUNCH_SETTINGS, ferret);
        if (!recorded.ok) return 'unavailable';
        if (recorded.value?.channel === 'protocol') {
          const threads = options.protocol?.threads;
          if (threads === undefined) return 'unavailable';
          const controller = new AbortController();
          const cancel = kernel.clock.after(INJECT_TIMEOUT, () => controller.abort());
          try {
            const connection = await threads.thread(ferret, controller.signal);
            if (connection === undefined || controller.signal.aborted) return 'unavailable';
            const sent = await protocolTurns(connection).send({ text });
            if (sent.kind !== 'unavailable') return 'handed';
            return sent.reason === 'unconfirmed' ? 'uncertain' : 'unavailable';
          } finally {
            cancel();
          }
        }
        const spawn = kernel.spawn;
        if (spawn === undefined) return 'unavailable';
        const thread = (await rollouts.provedConversation(ferret))?.id;
        if (thread === undefined || !PLAIN_THREAD.test(thread)) return 'unavailable';
        const location = await locate();
        if (location.outcome !== 'located') return 'unavailable';
        const sqlite = await launchedSqliteHome(ferret);
        if (sqlite === undefined) return 'unavailable';
        // The located codex itself, never `env` (which would let this plugin run any program): CODEX_HOME goes in the
        // child's environment. `--message=<text>` keeps a message that starts with `-` from reading as an option.
        const result = await spawn.run(location.path, ['queue', '--thread', thread, `--message=${text}`], {
          env: { CODEX_HOME: homeOf(ferret), CODEX_SQLITE_HOME: sqlite },
          timeout: INJECT_TIMEOUT,
        });
        // Codex's own acknowledgement is the proof, whatever the exit: a message it said it queued is never typed again.
        const queued = new RegExp(`Queued message \\S+ for thread ${thread}`, 'u');
        if (queued.test(result.stdout)) return 'handed';
        // Cut off by a signal (the timeout included) after the request may have reached Codex: it may still land, so it is
        // `uncertain` — answered unconfirmed and never sent again. An exit of its own without the line refused it.
        if (result.exitCode === null) {
          kernel.log.warn('codex queue was cut off; the message may still land and is not sent again', {
            ferret,
            thread,
            signal: result.signal,
          });
          return 'uncertain';
        }
        kernel.log.warn('codex queue did not hand a message over; it will be typed', {
          ferret,
          thread,
          exitCode: result.exitCode,
          signal: result.signal,
        });
        return 'unavailable';
      } catch {
        kernel.log.warn('codex could not hand the message over; it will be typed', { ferret });
        return 'unavailable';
      }
    },
  };
};
