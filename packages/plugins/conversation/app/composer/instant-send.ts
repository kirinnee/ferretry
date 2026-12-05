/**
 * THE SEND PATH OF THE COMPOSER, apart from the component: what one press hands the outbox and what comes back.
 *
 * The press never waits. The outbox puts the row on screen in the same tick ({@link SendOutbox.start}), and the
 * composer empties its box at once; this module only reports how the send ENDED, so the composer can say so (and give
 * the words back when the machine refused them or this device could not keep them).
 */

import type { DraftSent } from '../../contract/index.ts';
import type { ComposerApi } from './composer-api.ts';
import type { DaemonDraftStore } from './drafts.ts';
import { type DaemonFerretScope, daemonFerretKey } from './seam.ts';
import { type OutboxFile, type SendOutbox } from './send-outbox.ts';

/** A message that could wait for the connection only in this tab's memory: not sent, and still in the box. */
const UNSTORED_SEND_COPY =
  'Not sent — this device could not keep the message until the connection is back. Your message is still here; send it again once you are connected.';

/** How a send ended. `ok` is the machine's word (or this device keeping it for later); otherwise `cause` is why not. */
export type SendEnd =
  | { readonly ok: true; readonly requestId?: string; readonly sendId?: string; readonly disposition?: string }
  | { readonly ok: false; readonly cause: unknown };

export interface SendStart {
  readonly message: string;
  readonly attachmentIds: readonly string[];
  /** Files that waited for the connection: the outbox uploads them before it sends. */
  readonly files: readonly OutboxFile[];
  readonly interrupt: boolean;
  /** The Agenda items the message is about, kept with it so a later attempt is still about them. */
  readonly references: readonly string[];
  /** What the send takes out of the shared draft; a promise while this device's last edit is still being answered. */
  readonly clear: DraftSent | undefined | Promise<DraftSent | undefined>;
}

export interface SendWhere {
  readonly outbox: SendOutbox | null;
  readonly api: ComposerApi;
  readonly daemonId: string;
  readonly ferretId: string;
}

/**
 * Starts one send. With an outbox, `requestId` is the id of the row already on screen; without one there is no row
 * and the send is a plain request, as it always was.
 */
export const startSend = (
  where: SendWhere,
  send: SendStart,
): {
  readonly requestId: string | undefined;
  readonly end: Promise<SendEnd>;
  /** `true` once this device's own copy is durably committed; `false` when it could not keep one. */
  readonly stored: Promise<boolean>;
} => {
  const { outbox, api, daemonId, ferretId } = where;
  const body = {
    message: send.message,
    ...(send.attachmentIds.length === 0 ? {} : { attachmentIds: [...send.attachmentIds] }),
    now: send.interrupt,
  };
  if (outbox === null) {
    const end = (async (): Promise<SendEnd> => {
      try {
        // Nothing to wait for is not waited for: the request leaves in this very tick.
        const sharedDraft = send.clear instanceof Promise ? await send.clear : send.clear;
        return answered(await api.send(ferretId, { ...body, ...(sharedDraft === undefined ? {} : { sharedDraft }) }));
      } catch (cause) {
        return { ok: false, cause };
      }
    })();
    return { requestId: undefined, end, stored: Promise.resolve(false) };
  }
  const { entry, result, stored } = outbox.start(
    {
      daemonId,
      ferretId,
      message: send.message,
      attachmentIds: body.attachmentIds ?? [],
      files: send.files,
      now: send.interrupt,
      references: send.references,
      ...(send.clear === undefined ? {} : { sharedDraft: send.clear }),
    },
    { send: (target, input, requestId) => api.send(target, input, requestId) },
  );
  const end = result.then(
    async ({ outcome, stored }): Promise<SendEnd> => {
      if (outcome.kind === 'refused') {
        await outbox.cancel(entry.id);
        return { ok: false, cause: outcome.error };
      }
      // Waiting for the connection, and this device could not store it: it would live only in this tab. Emptying the
      // draft — on every device, since it is shared — would leave the words nowhere that survives the tab, so the
      // message is taken back and the words go back in the box.
      if (outcome.kind === 'waiting' && !stored) {
        await outbox.cancel(entry.id);
        return { ok: false, cause: new Error(UNSTORED_SEND_COPY) };
      }
      return answered(outcome.kind === 'sent' ? outcome.result : undefined, entry.id);
    },
    (cause): SendEnd => ({ ok: false, cause }),
  );
  return { requestId: entry.id, end, stored };
};

type HoldStore = Pick<DaemonDraftStore, 'load' | 'save' | 'clear'>;

/** Where the words of sends not yet safe on this device are kept: apart from the draft, which the box empties at once. */
const heldScope = (scope: DaemonFerretScope): DaemonFerretScope => ({
  ...scope,
  ferretId: `${scope.ferretId}\u0000unsent`,
});

/** The held words of every send of this tab not yet safe, by scope then request: the slot in the store is their joined image. */
const holds = new Map<string, Map<string, string>>();
const holdKey = daemonFerretKey;

const writeHolds = (store: HoldStore, scope: DaemonFerretScope): void => {
  const mine = holds.get(holdKey(scope));
  if (mine === undefined || mine.size === 0) {
    holds.delete(holdKey(scope));
    store.clear(heldScope(scope));
    return;
  }
  store.save(heldScope(scope), [...mine.values()].join('\n\n'));
};

/**
 * The box empties on the tap, but the words are in the outbox only in memory until IndexedDB commits them. Until then
 * they are ALSO kept here, so a tab closed right after Send does not take the only copy. They are let go once the commit
 * is durable, or — when this device could not keep a copy — once the machine has accepted the message (or refused it,
 * and the box has the words back).
 */
export const holdWords = (
  store: HoldStore,
  scope: DaemonFerretScope,
  words: string,
  started: {
    readonly requestId: string | undefined;
    readonly end: Promise<SendEnd>;
    readonly stored: Promise<boolean>;
  },
): void => {
  if (started.requestId === undefined || words.trim() === '') return;
  const id = started.requestId;
  const key = holdKey(scope);
  const mine = holds.get(key) ?? new Map<string, string>();
  mine.set(id, words);
  holds.set(key, mine);
  writeHolds(store, scope);
  const release = (): void => {
    if (holds.get(key)?.delete(id) === true) writeHolds(store, scope);
  };
  void started.stored.then(durable => (durable ? release() : undefined), release);
  void started.end.then(release, release);
};

/** Words a closed tab left held: they go back into the box, once. */
export const takeHeldWords = (store: HoldStore, scope: DaemonFerretScope): string => {
  const words = store.load(heldScope(scope));
  holds.delete(holdKey(scope));
  if (words !== '') store.clear(heldScope(scope));
  return words;
};

const answered = (result: unknown, requestId?: string): SendEnd => {
  const sent = result as { readonly disposition?: unknown; readonly sendId?: unknown } | undefined;
  const sendId = requestId ?? (typeof sent?.sendId === 'string' ? sent.sendId : undefined);
  return {
    ok: true,
    ...(requestId === undefined ? {} : { requestId }),
    ...(sendId === undefined ? {} : { sendId }),
    ...(typeof sent?.disposition === 'string' ? { disposition: sent.disposition } : {}),
  };
};
