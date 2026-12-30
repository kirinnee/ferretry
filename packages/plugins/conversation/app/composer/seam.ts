/**
 * THE COMPOSER'S SEAM: every name the composer files took from a shared PWA module that is NOT Conversation's and
 * has no `@ferretry/app` export, kept in ONE file so its owner can replace each in one place. Nothing here is new
 * behaviour: each is a re-export, a short marked copy of today's code, or a typed stand-in that behaves as today's
 * code does when the thing it stands for is absent.
 *
 *   - DaemonId / DaemonConnection / daemonConnection ...... identity only: the half's client is already one daemon
 *     (`useConversationDaemon()`), so a connection is the id the shell recorded for that client.
 *   - DaemonFerretScope / daemonFerretScope / daemonFerretKey .. re-exports of `@ferretry/app` (`compose/ferret-scope.ts`).
 *   - ConversationCaller / callRefusal ...................... the plugin client's `call` (§9.6), replacing today's
 *     `DaemonFetch` / `browserFetch` / `daemonRequest`; a refusal is `DaemonCallError` (status, code, sentence).
 *   - carrierDelivery ....................................... today's `relay-carrier.ts` walk: reads the `delivery` mark
 *     `@ferretry/app`'s session transport puts on a carrier failure (`unsent` before the request left, `unknown` after).
 *   - devicePreference, the foreground pin scope ......... re-exports of `@ferretry/app` (GAP(ferrets): nothing sets
 *     the pinned pane in front until Ferrets' app half does).
 *   - withReferences / referencesOf / clientAbout ... copies of Agenda's "re:" chip helpers (today's
 *     `agenda-reply.ts`, `answer-chip.ts`): the composer stores the chips beside an unsent message.
 *   - canSubmitComposer ..................................... copy of today's `session-screens.ts` one-liner (C3's split).
 */

import { type ComposerDaemonId, DaemonCallError, isCarrierOutage } from '@ferretry/app';

export {
  clearForegroundPinScope,
  type DaemonFerretScope,
  daemonFerretKey,
  daemonFerretScope,
  setForegroundPinScope,
} from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  aboutItemText,
  aboutWaitingText,
  ASK_REFERENCE_SIGIL,
  ASK_REFERENCE_SIGIL_CLASS,
  type PressedWith,
  type WaitingItem,
} from '@ferretry/core-asks/contract/v2';

// ─── the daemon this half talks to ────────────────────────────────────────────────────────────────────────────────

export type DaemonId = ComposerDaemonId;

/** Which daemon a value belongs to. The shell's per-daemon client already is one daemon: this is an identity only. */
export interface DaemonConnection {
  readonly daemonId: DaemonId;
}

export const daemonConnection = (daemonId: string): DaemonConnection => ({ daemonId });

// ─── the plugin client ────────────────────────────────────────────────────────────────────────────────────────────

/** The only client capability most composer files use. */
export type ConversationCaller = Pick<PluginClient, 'call'>;

export { DaemonCallError };

/**
 * Whether a request that failed on the carrier may have reached the daemon: `unsent` (proved not to have left), or
 * `unknown`; `undefined` for anything that is not a carrier outage. The session transport marks a failure that happened
 * before the request left as `unsent` and one at or after it as `unknown`; that `delivery` mark, found down the chain,
 * wins. A carrier outage with no mark reads `unknown` ("checking whether it arrived").
 */
export type CarrierDelivery = 'unsent' | 'unknown';

export const carrierDelivery = (reason: unknown): CarrierDelivery | undefined => {
  let current = reason;
  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    const delivery = (current as { delivery?: unknown }).delivery;
    if (delivery === 'unsent' || delivery === 'unknown') return delivery;
    current = current.cause;
  }
  return isCarrierOutage(reason) ? 'unknown' : undefined;
};

// ─── Agenda's "re:" chips (copies of today's agenda-reply.ts / answer-chip.ts) ────────────────────────────────────

/** An Agenda item id (`A5`). */
export type AgendaId = string;

/**
 * A message with the items its "re:" chips name: each as a `!A5` reference at the front, in chip order, each once
 * (one already typed is not repeated). Nothing is guessed — only the chips the owner added.
 */
const withReferences = (text: string, ids: readonly AgendaId[]): string => {
  const missing = [...new Set(ids)].filter(
    id => !new RegExp(`(?:^|\\s)${ASK_REFERENCE_SIGIL_CLASS}${id}(?=$|[\\s.,;:!?)])`, 'u').test(text),
  );
  return missing.length === 0 ? text : `${missing.map(id => `${ASK_REFERENCE_SIGIL}${id}`).join(' ')} ${text}`;
};

/** Where a reference-carrying client keeps its chips, for a sender that must remember them past this send. */
const REFERENCES: unique symbol = Symbol('agenda-references');

/** The Agenda items a client made by {@link clientAbout} writes about right now; none for any other client. */
export const referencesOf = (client: object): readonly AgendaId[] => {
  const read = (client as { readonly [REFERENCES]?: unknown })[REFERENCES];
  return typeof read === 'function' ? (read as () => readonly AgendaId[])() : [];
};

/** The item a message is a reply to, as it stood on the screen. `needsPress`: only a press can allow what it asks, and the text says so. */
export interface AboutItem extends WaitingItem {
  /** Written in the ferret's own box while this item waited, with the others that did: the reply names them all, and answers none. Absent: written on the item. */
  readonly others?: readonly WaitingItem[] | undefined;
  /** They went with an answer he pressed on the item. */
  readonly pressed?: PressedWith | undefined;
}

/** What the ferret gets of a message: about an item it carries the item, its question and all its choices; else the bare signs of the items it names. */
export const messageText = (words: string, ids: readonly AgendaId[], about: AboutItem | undefined): string =>
  about === undefined
    ? withReferences(words, ids)
    : about.others !== undefined
      ? aboutWaitingText([about, ...about.others], words)
      : aboutItemText(about.item, words, {
          ...(about.needsPress === true ? { needsPress: true } : {}),
          pressed: about.pressed,
        });

const ABOUT: unique symbol = Symbol('agenda-about');

/** The item a client made by {@link clientAbout} writes about right now; nothing for any other client. */
export const aboutOf = (client: object): AboutItem | undefined => {
  const read = (client as { readonly [ABOUT]?: unknown })[ABOUT];
  return typeof read === 'function' ? (read as () => AboutItem | undefined)() : undefined;
};

/**
 * A client that knows which items its messages are about; everything it does is the target's own. The one that writes the text ({@link messageText}) is
 * the sender (`send-outbox.ts`, or `instant-send.ts` where there is no outbox), once, from what the press kept.
 */
export const clientAbout = <T extends object>(
  client: T,
  idsOf: () => readonly AgendaId[],
  aboutNow: () => AboutItem | undefined = () => undefined,
): T =>
  new Proxy(client, {
    get(target, key, receiver) {
      if (key === REFERENCES) return idsOf;
      if (key === ABOUT) return aboutNow;
      const value = Reflect.get(target, key, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

// ─── shapes owned elsewhere ───────────────────────────────────────────────────────────────────────────────────────

/** The context window a ferret has used: the Ferrets contract's own shape. */
export type { FerretContext } from '@ferretry/core-ferrets/contract';
export type { PressedWith } from '@ferretry/core-asks/contract/v2';

/** Copy of today's `session-screens.ts` `canSubmitComposer` (C3 ports the rest of that file). */
export const canSubmitComposer = (draft: string, disabled: boolean, sending: boolean): boolean =>
  draft.trim().length > 0 && !disabled && !sending;

// ─── words put back from Voice's transcription log (copy of the receiving half of Voice's reinsert-transcription.ts) ─

/** The window event Voice's transcription log announces; a composer that takes the words cancels it. */
export const REINSERT_TRANSCRIPTION_EVENT = 'ferretry:reinsert-transcription';

/** The words a reinsert event carries; undefined for any other event or a detail that is not words. */
export function reinsertTranscriptionText(event: Event): string | undefined {
  const detail: unknown = event instanceof CustomEvent ? event.detail : undefined;
  if (typeof detail !== 'object' || detail === null) return undefined;
  const text = (detail as { readonly text?: unknown }).text;
  return typeof text === 'string' && text.length > 0 ? text : undefined;
}
