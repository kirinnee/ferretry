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
import { type AboutItem, type DaemonFerretScope, daemonFerretKey, messageText } from './seam.ts';
import type { DraftPassed, OutboxFile, SendOutbox } from './send-outbox.ts';

/** A message that could wait for the connection only in this tab's memory: not sent, and still in the box. */
const UNSTORED_SEND_COPY =
  'Not sent — this device could not keep the message until the connection is back. Your message is still here; send it again once you are connected.';

/** How a send ended. `ok` is the machine's word (or this device keeping it for later); otherwise `cause` is why not. */
export type SendEnd =
  | { readonly ok: true; readonly requestId?: string; readonly sendId?: string; readonly disposition?: string }
  /** `kept`: the chat keeps the message as one that was never sent, so its words stand there and are not given back to the box. */
  | { readonly ok: false; readonly cause: unknown; readonly kept?: true };

export interface SendStart {
  /** The caller's own id (a durable dedup key: the same id is the same message, now and after a reload); the outbox mints one when absent. */
  readonly id?: string;
  readonly message: string;
  readonly attachmentIds: readonly string[];
  /** The name each of `attachmentIds` goes by in this message (same order), when it differs from the one the store gave back. */
  readonly attachmentNames?: readonly string[] | undefined;
  /** What each already-uploaded file is called and its type, so the bubble can draw a picture from its first frame. */
  readonly uploaded?: readonly { readonly id: string; readonly name: string; readonly type: string }[];
  /** Files that waited for the connection: the outbox uploads them before it sends. */
  readonly files: readonly OutboxFile[];
  readonly interrupt: boolean;
  /** The Agenda items the message is about, kept with it so a later attempt is still about them. */
  readonly references: readonly string[];
  /** The item it is a reply to, kept with it in the same way. */
  readonly about?: AboutItem | undefined;
  /** What the send takes out of the shared draft; a promise while this device's last edit is still being answered. */
  readonly clear: DraftSent | undefined | Promise<DraftSent | undefined>;
  /** See {@link DraftPassed}: kept with the message while its clear is not known, for a page that closes before it is. */
  readonly passed?: DraftPassed | undefined;
}

export interface SendWhere {
  readonly outbox: SendOutbox | null;
  /** The composer's own sender (it knows what its messages are about); `undefined` leaves the entry to the sender the outbox was offered. */
  readonly api: ComposerApi | undefined;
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
  /** `true` once this device's own copy is committed somewhere that outlives this tab; `false` when it could not keep one. */
  readonly durable: Promise<boolean>;
  /** Settles once the message has left the outbox (sent, refused or cancelled); never for a send with no outbox. */
  readonly gone: Promise<void>;
} => {
  const { outbox, api, daemonId, ferretId } = where;
  const body = {
    message: send.message,
    ...(send.attachmentIds.length === 0 ? {} : { attachmentIds: [...send.attachmentIds] }),
    ...(send.attachmentNames === undefined ? {} : { attachmentNames: [...send.attachmentNames] }),
    now: send.interrupt,
  };
  if (outbox === null) {
    const end = (async (): Promise<SendEnd> => {
      try {
        if (api === undefined) return { ok: false, cause: new Error('there is no way to send from here') };
        // Nothing to wait for is not waited for: the request leaves in this very tick.
        const sharedDraft = send.clear instanceof Promise ? await send.clear : send.clear;
        return answered(
          await api.send(ferretId, {
            ...body,
            message: messageText(send.message, send.references, send.about),
            ...(sharedDraft === undefined ? {} : { sharedDraft }),
          }),
        );
      } catch (cause) {
        return { ok: false, cause };
      }
    })();
    return { requestId: undefined, end, durable: Promise.resolve(false), gone: new Promise<void>(() => undefined) };
  }
  const { entry, result, durable, gone } = outbox.start(
    {
      ...(send.id === undefined ? {} : { id: send.id }),
      daemonId,
      ferretId,
      message: send.message,
      attachmentIds: body.attachmentIds ?? [],
      ...(body.attachmentNames === undefined ? {} : { attachmentNames: body.attachmentNames }),
      ...(send.uploaded === undefined || send.uploaded.length === 0 ? {} : { uploaded: send.uploaded }),
      files: send.files,
      now: send.interrupt,
      references: send.references,
      about: send.about,
      ...(send.clear === undefined ? {} : { sharedDraft: send.clear }),
      ...(send.passed === undefined ? {} : { passed: send.passed }),
    },
    api === undefined ? undefined : { send: (target, input, requestId) => api.send(target, input, requestId) },
  );
  const end = result.then(
    async ({ outcome, stored }): Promise<SendEnd> => {
      if (outcome.kind === 'refused') {
        const kept = (await api?.keptNotSent?.(ferretId, entry.id).catch(() => false)) === true;
        await outbox.cancel(entry.id);
        return { ok: false, cause: outcome.error, ...(kept ? { kept: true as const } : {}) };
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
  return { requestId: entry.id, end, durable, gone };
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

/** What closing the tab does to this module: the sends it was tracking are gone; the saved slot stays for the next page. */
export const tabClosed = (): void => holds.clear();

/** The held words of an earlier page, kept beside this page's own sends. */
const EARLIER_PAGE = 'earlier page';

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
 * The box empties on the tap, but the words are in the outbox only in memory until a copy that outlives this tab exists
 * (IndexedDB; never the memory fallback). Until then they are ALSO kept here, so a tab closed right after Send does not
 * take the only copy. They are let go once that commit is durable, or once the message has left the outbox AND the
 * composer has dealt with how the send ended (`finished`) — a refusal gives the words back, to the box or the saved
 * draft, before this copy goes.
 */
export const holdWords = (
  store: HoldStore,
  scope: DaemonFerretScope,
  words: string,
  started: {
    readonly requestId: string | undefined;
    readonly durable: Promise<boolean>;
    readonly gone: Promise<void>;
    readonly finished: Promise<unknown>;
  },
): void => {
  if (started.requestId === undefined || words.trim() === '') return;
  const id = started.requestId;
  const key = holdKey(scope);
  const mine = holds.get(key) ?? new Map<string, string>();
  if (mine.size === 0) {
    // What an earlier page left and this one has not given back yet stays held beside this send, until it is.
    const left = store.load(heldScope(scope));
    if (left !== '') mine.set(EARLIER_PAGE, left);
  }
  mine.set(id, words);
  holds.set(key, mine);
  writeHolds(store, scope);
  const release = (): void => {
    if (holds.get(key)?.delete(id) === true) writeHolds(store, scope);
  };
  void started.durable.then(
    durable => (durable ? release() : undefined),
    () => undefined,
  );
  void Promise.allSettled([started.gone, started.finished]).then(release);
};

/** The box on screen for a scope: where a refusal's words go, whichever composer sent them and whether it has gone. */
export interface LiveBox {
  readonly read: () => string;
  readonly write: (text: string) => void;
}
const boxes = new Map<string, LiveBox>();

/** A composer shows its box for a scope; the returned call takes it off again (only if it is still the one shown). */
export const showBox = (scope: DaemonFerretScope, box: LiveBox): (() => void) => {
  const key = holdKey(scope);
  boxes.set(key, box);
  return () => {
    if (boxes.get(key) === box) boxes.delete(key);
  };
};

/** Who shows saved words without a box (the page of a deleted ferret), told when words come back into the saved draft. */
const backs = new Map<string, Set<() => void>>();

/** Calls `listener` whenever words of this scope have come back into its saved draft; the returned call ends it. */
export const onWordsBack = (scope: DaemonFerretScope, listener: () => void): (() => void) => {
  const key = holdKey(scope);
  const mine = backs.get(key) ?? new Set();
  mine.add(listener);
  backs.set(key, mine);
  return () => {
    mine.delete(listener);
    if (mine.size === 0 && backs.get(key) === mine) backs.delete(key);
  };
};
const tellBack = (scope: DaemonFerretScope): void => {
  for (const listener of [...(backs.get(holdKey(scope)) ?? [])]) listener();
};

/**
 * A send that did not go gives its words back, in front of what was typed since: into the box on screen for that scope —
 * the sending composer's or the one that took its place — else the saved draft. Saved at once, not by the box's 400 ms
 * timer (which would overwrite a copy saved behind a box that already loaded). Returns the new text.
 */
export const giveWordsBack = (store: HoldStore, scope: DaemonFerretScope, words: string): string => {
  const box = boxes.get(holdKey(scope));
  const now = box?.read() ?? store.load(scope);
  const text = now.trim() === '' ? words : `${words}\n${now}`;
  store.save(scope, text);
  box?.write(text);
  tellBack(scope);
  return text;
};

/** The longest a page waits for its outbox before held words come back anyway: words shown twice are better than none. */
const OUTBOX_READ_MS = 2_000;

/** The messages for this ferret that an earlier page left on this device, still to be sent. */
export const waitingMessages = async (
  outbox: Pick<SendOutbox, 'load' | 'shown'> | null,
  scope: DaemonFerretScope,
): Promise<readonly string[]> => {
  if (outbox === null || scope.item !== undefined) return [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([outbox.load(), new Promise<void>(resolve => (timer = setTimeout(resolve, OUTBOX_READ_MS)))]);
  clearTimeout(timer);
  // The ones the machine has just taken too: they are on screen until its own record is.
  return outbox
    .shown()
    .filter(entry => entry.daemonId === scope.daemonId && entry.ferretId === scope.ferretId)
    .map(entry => entry.message.trim());
};

/** Are the held words nothing but messages still waiting to be sent, one after the other? Those are on screen already. */
const allWaiting = (held: string, waiting: readonly string[]): boolean => {
  let rest = held.trim();
  for (const message of waiting) {
    if (rest === message) return true;
    if (message !== '' && rest.startsWith(`${message}\n\n`)) rest = rest.slice(message.length).trimStart();
  }
  return false;
};

/**
 * Words a closed tab left held, put into the box's saved draft — which is written BEFORE the held copy goes, so a tab closed
 * again at once loses nothing. A tab closed after its message was safe on this device, but before the held copy went, left
 * both: `waiting` names those messages, and words that are nothing else do not come back beside them (any doubt gives them
 * back: twice is better than never). Returns the draft to show, or `null` when there is nothing to take; what this very tab
 * still has in flight is no leftover.
 */
export const recoverHeldWords = (
  store: HoldStore,
  scope: DaemonFerretScope,
  waiting: readonly string[],
): string | null => {
  const mine = holds.get(holdKey(scope));
  const held = (mine === undefined ? store.load(heldScope(scope)) : mine.get(EARLIER_PAGE)) ?? '';
  if (held === '') return null;
  const letGo = (): void => {
    mine?.delete(EARLIER_PAGE);
    writeHolds(store, scope);
  };
  if (allWaiting(held, waiting)) {
    letGo();
    return null;
  }
  const base = boxes.get(holdKey(scope))?.read() ?? store.load(scope);
  const text = base.includes(held) ? base : base.trim() === '' ? held : `${held}\n${base}`;
  store.save(scope, text);
  letGo();
  tellBack(scope);
  return text;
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

/** The box on screen for a scope, if any: where words that arrive for it are put. */
export const shownBoxFor = (scope: DaemonFerretScope): LiveBox | undefined => boxes.get(holdKey(scope));
