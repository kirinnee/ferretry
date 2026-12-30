/**
 * WHAT THE COMPOSER ASKS OF THE DAEMON, over the half's one client (§9.6): send a message, act on the text stuck in
 * the agent's own box, and finish a send that was typed but never shown. Today these were five methods of the
 * protocol's API client; they are the same five calls by route key here, with the answers parsed by the contract's
 * schemas exactly as today.
 *
 * A send keeps today's FAILED-SEND MEMORY: a message whose send failed — for any reason — goes again under the SAME
 * request id for ten minutes, so a lost answer after the daemon accepted it never makes the agent read it twice. The
 * id travels as the body's `sendId`, the daemon's idempotency key.
 *
 * A send the daemon could not yet account for (`send_unconfirmed`: it typed the message and has not yet seen it land) is
 * no refusal: the daemon's first no can come before the agent's own record, so the send is READ again for a few seconds
 * and a message that lands meanwhile is answered as the delivered send it is. Only a send that never lands, or one that
 * was withdrawn, fails.
 */
import {
  type ComposerResult,
  ComposerResultSchema,
  type SendRecord,
  SendRecordSchema,
  type SendRequest,
  type SendResult,
  SendResultSchema,
} from '@ferretry/core-mailbox/contract';
import { isNotSent } from '../queue/not-sent.ts';
import { joinQueue, readFerretQueue } from '../queue/send-queue.ts';
import type { ConversationCaller } from './seam.ts';
import { SEND_ANSWER_LIMIT_MS, SendNoAnswerError } from './send-no-answer.ts';
import { unconfirmedSendOf } from './unconfirmed-send.ts';

/** How long a failed send's request id is reused for the same words. */
const FAILED_SEND_MEMORY_MS = 10 * 60_000;
/** How many failed sends are remembered at once. */
const FAILED_SEND_MEMORY_LIMIT = 32;

/** How long an unsure send is read after its first no: the first look, then every look, and when to give up (the first no stands). */
const UNSURE_FIRST_LOOK_MS = 400;
const UNSURE_LOOK_EVERY_MS = 700;
const UNSURE_GIVE_UP_MS = 8_000;
/** The longest either read that asks whether the chat keeps a refused message as not sent may take. */
const KEPT_LOOK_MS = 3_000;

/** The composer's body for one send: the request minus the id, which {@link ComposerApi.send} owns. */
type ComposerSendInput = Omit<SendRequest, 'sendId'>;

/** The five calls a composer makes; a host may hand in its own (a reply that names Agenda items, a test). */
export interface ComposerApi {
  send(ferretId: string, input: ComposerSendInput, requestId?: string): Promise<SendResult>;
  /** "Send it" / "Clear it" on the person's own text the agent's box still holds (`POST …/composer`, G33). */
  resolveComposerDraft?(
    ferretId: string,
    request: { readonly action: 'submit' | 'clear'; readonly draft: string },
  ): Promise<ComposerResult>;
  submitSend?(ferretId: string, sendId: string): Promise<SendRecord>;
  cancelSend?(ferretId: string, sendId: string): Promise<SendRecord>;
  retrySend?(ferretId: string, sendId: string, force?: boolean): Promise<SendRecord>;
  /** The record of one send, or `undefined` when the daemon has none: what a notice that a send is not sure reads again, late. */
  readSend?(ferretId: string, sendId: string): Promise<SendRecord | undefined>;
  /** After a refusal: does the chat keep this message as one that was never sent, with its own "Send again" (`queue/not-sent.ts`)? */
  keptNotSent?(ferretId: string, sendId: string): Promise<boolean>;
}

class FailedSendMemory {
  readonly #entries = new Map<string, { readonly requestId: string; readonly at: number }>();

  constructor(private readonly nowMs: () => number) {}

  recall(key: string): string | undefined {
    const entry = this.#entries.get(key);
    if (entry === undefined) return undefined;
    if (this.nowMs() - entry.at <= FAILED_SEND_MEMORY_MS) return entry.requestId;
    this.#entries.delete(key);
    return undefined;
  }

  remember(key: string, requestId: string): void {
    this.#entries.delete(key);
    this.#entries.set(key, { requestId, at: this.nowMs() });
    for (const oldest of this.#entries.keys()) {
      if (this.#entries.size <= FAILED_SEND_MEMORY_LIMIT) break;
      this.#entries.delete(oldest);
    }
  }

  forget(key: string): void {
    this.#entries.delete(key);
  }
}

const failedSendKey = (ferretId: string, input: ComposerSendInput): string =>
  // The files as (file, name) PAIRS: the same picture sent as number 3 and as number 4 is not the same send.
  JSON.stringify([
    ferretId,
    input.message,
    (input.attachmentIds ?? []).map((id, at) => `${id}\0${input.attachmentNames?.[at] ?? ''}`).sort(),
  ]);

const defaultRequestId = (): string => globalThis.crypto.randomUUID();

const requireValue = (value: string, what: string): string => {
  if (value.trim() === '') throw new TypeError(`${what} must not be empty`);
  return value;
};

/** The composer's calls over the plugin client. */
export function composerApi(
  client: ConversationCaller,
  options: {
    readonly nowMs?: () => number;
    readonly requestId?: () => string;
    /** Waits `ms`: a test holds the clock by hand. */
    readonly wait?: (ms: number) => Promise<void>;
    /** The longest one look at an unsure send may take; by default what is left of the eight seconds. */
    readonly readLimitMs?: number;
    /** Runs `action` after `ms` and gives back how to cancel it: a test holds the clock by hand. */
    readonly after?: (ms: number, action: () => void) => () => void;
  } = {},
): Required<ComposerApi> {
  const now = options.nowMs ?? Date.now;
  const after =
    options.after ??
    ((ms: number, action: () => void) => {
      const timer = setTimeout(action, ms);
      return () => clearTimeout(timer);
    });
  const wait = options.wait ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  /** `work`, or a failure when it has not answered in `ms`: a read that hangs must not hold the row "sending" for good. */
  const within = <T>(work: Promise<T>, ms: number, abort: () => void, failure?: Error): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const cancel = after(ms, () => {
        // The request itself is let go too: a read left open would cost the session for as long as the machine is slow.
        abort();
        reject(failure ?? new Error('the read of the send took too long'));
      });
      work.then(
        value => {
          cancel();
          resolve(value);
        },
        (error: unknown) => {
          cancel();
          reject(error);
        },
      );
    });
  const readSend = async (ferretId: string, sendId: string, signal?: AbortSignal): Promise<SendRecord | undefined> => {
    const answer = await client
      // Quiet: a read made again and again behind the person's back never asks them to unlock the machine.
      .call('GET /v1/ferrets/:ferretId/sends/:sendId', {
        params: { ferretId, sendId },
        quiet: true,
        ...(signal === undefined ? {} : { signal }),
      })
      .catch((error: unknown) => {
        // No row at all: nothing was typed. Any other failure proves nothing.
        if ((error as { readonly status?: unknown } | null)?.status === 404) return undefined;
        throw error;
      });
    return answer === undefined ? undefined : SendRecordSchema.parse(answer);
  };
  /**
   * The send the daemon was not sure of, read again until it lands (answered as the good send it is), or is withdrawn,
   * cancelled or timed out, or the time is over, or the read itself fails (`undefined`: the first no stands).
   */
  const landing = async (ferretId: string, sendId: string): Promise<SendResult | undefined> => {
    // The eight seconds are counted on the clock from the first no, pauses and looks together: a look that is slow
    // takes its share, and the last one is cut to what is left.
    const startedAt = now();
    // Never more than the eight seconds: a clock set back while it waits cannot make more of it.
    const left = (): number => Math.min(UNSURE_GIVE_UP_MS, UNSURE_GIVE_UP_MS - (now() - startedAt));
    let next = UNSURE_FIRST_LOOK_MS;
    while (left() > 0) {
      await wait(Math.min(next, left()));
      next = UNSURE_LOOK_EVERY_MS;
      if (left() <= 0) return undefined;
      let record: SendRecord | undefined;
      try {
        const stop = new AbortController();
        record = await within(
          readSend(ferretId, sendId, stop.signal),
          Math.max(1, Math.min(options.readLimitMs ?? left(), left())),
          () => stop.abort(),
        );
      } catch {
        return undefined;
      }
      if (record === undefined || record.withdrawn === true) return undefined;
      if (record.fate === 'cancelled' || record.fate === 'timed_out') return undefined;
      if (record.fate === 'delivered')
        return SendResultSchema.parse({
          ferret: ferretId,
          disposition: 'delivered',
          sendId: record.sendId,
          fate: 'delivered',
          path: record.path,
        });
    }
    return undefined;
  };
  const failed = new FailedSendMemory(options.nowMs ?? Date.now);
  const newRequestId = options.requestId ?? defaultRequestId;
  const sendRoute = (ferretId: string, sendId: string, action: 'enter' | 'cancel' | 'retry', body: object) =>
    client
      .call(`POST /v1/ferrets/:ferretId/sends/:sendId/${action}`, {
        params: { ferretId: requireValue(ferretId, 'ferretId'), sendId: requireValue(sendId, 'sendId') },
        body,
      })
      .then(answer => SendRecordSchema.parse(answer));
  return {
    async send(ferretId, input, requestId) {
      const key = failedSendKey(ferretId, input);
      const logical = requireValue(requestId ?? failed.recall(key) ?? newRequestId(), 'request id');
      try {
        const posting = new AbortController();
        // Past the limit the page stops waiting and the send goes again under its id; the computer finishes the first.
        const answer = await within(
          client.call('POST /v1/ferrets/:ferretId/send', {
            params: { ferretId: requireValue(ferretId, 'ferretId') },
            body: { ...input, sendId: logical } satisfies SendRequest,
            // The daemon refuses a send without it (`missing_request_id`) and one whose body names another id.
            headers: { 'x-fy-request-id': logical },
            signal: posting.signal,
          }),
          SEND_ANSWER_LIMIT_MS,
          () => posting.abort(),
          new SendNoAnswerError(),
        );
        failed.forget(key);
        return SendResultSchema.parse(answer);
      } catch (error) {
        // ANY failure is remembered, not only a lost answer: a refusal before acceptance left no record, so reusing
        // its id costs nothing, while a lost answer after acceptance is exactly the case where a fresh id would make
        // the agent read the message twice.
        failed.remember(key, logical);
        // The daemon's own "not sure" about THIS send is read again before it is believed: it may land a moment later.
        if (unconfirmedSendOf(error) === logical) {
          const landed = await landing(ferretId, logical);
          if (landed !== undefined) {
            failed.forget(key);
            return landed;
          }
        }
        throw error;
      }
    },
    readSend,
    async keptNotSent(ferretId, sendId) {
      // Each of the two reads has a limit: while one hangs the person's words would stay out of the box.
      const message = (await within(readFerretQueue(client, ferretId), KEPT_LOOK_MS, () => undefined)).find(
        each => each.id === sendId,
      );
      if (message?.state !== 'failed') return false;
      const stop = new AbortController();
      const record = await within(readSend(ferretId, sendId, stop.signal), KEPT_LOOK_MS, () => stop.abort());
      const rows = record === undefined ? [] : [record];
      return joinQueue(rows as never, [message]).some(isNotSent);
    },
    async resolveComposerDraft(ferretId, request) {
      const answer = await client.call('POST /v1/ferrets/:ferretId/composer', {
        params: { ferretId: requireValue(ferretId, 'ferretId') },
        body: request,
      });
      return ComposerResultSchema.parse(answer);
    },
    submitSend: (ferretId, sendId) => sendRoute(ferretId, sendId, 'enter', {}),
    cancelSend: (ferretId, sendId) => sendRoute(ferretId, sendId, 'cancel', {}),
    retrySend: (ferretId, sendId, force) => sendRoute(ferretId, sendId, 'retry', force === true ? { force: true } : {}),
  };
}
