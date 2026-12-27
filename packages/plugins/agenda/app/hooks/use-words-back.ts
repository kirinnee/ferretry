/**
 * WORDS THAT CAME BACK FROM AN EARLIER ROUND GO INTO THE MESSAGE BOX when no field of the open round takes them (`lib/carry-words.ts` decides what
 * that is). They are written THROUGH the box on the screen, as an edit, after what stands there, and what this device keeps is forgotten only
 * once the box itself has held them for a moment: a reload in between, or a slow machine, finds them again, and never twice.
 */

import type { ComposerQuoteTarget } from '@ferretry/app';
import { useEffect, useRef } from 'react';
import { boxWords, carryWords, type EarlierRound, leftTyped, withoutLeft } from '../lib/carry-words.ts';
import type { AgendaRound } from '../lib/agenda-round.ts';
import { keepForm } from '../lib/form-values.ts';
import { currentRound, type ItemPageView, itemDraftKey } from '../lib/item-page.ts';
import { fitsKept, forgetKept, peekKept, putKept, rewriteKept } from './use-kept.ts';

/** The box has saved its own draft by then (`use-saved-draft.ts` writes well within a second). */
const HELD_MS = 1_500;

const SAYS = { focus: false, note: 'From an earlier question, not sent yet.', takeOut: 'Take it out' } as const;

/** What the box held right after words were put into it, and before that: a reload says the line again as long as nothing was changed. */
interface Boxed {
  readonly draft: string;
  readonly before: string;
}
const boxedOf = (raw: string): Boxed | undefined => {
  try {
    const { draft, before } = JSON.parse(raw) as { draft?: unknown; before?: unknown };
    return typeof draft === 'string' && draft !== '' && typeof before === 'string' ? { draft, before } : undefined;
  } catch {
    return undefined;
  }
};

/** Where the open round keeps what is typed for it: a long form's own place, else the form's (a round that is no form has it too). */
const keyOf = (
  daemon: string,
  read: AgendaRound,
  page: ItemPageView | undefined,
  round = currentRound(read),
): string => (page?.type === 'long-form' ? itemDraftKey(daemon, read.id, round) : `${daemon}/${read.id}/form/${round}`);

const takenIn = (read: AgendaRound, round: number): Readonly<Record<string, unknown>> => {
  const reply = (
    read.agenda.rounds[round - 1] as
      | { readonly reply?: { readonly answer?: { readonly values?: unknown } } }
      | undefined
  )?.reply;
  const values = reply?.answer?.values;
  return typeof values === 'object' && values !== null ? (values as Record<string, unknown>) : {};
};

/**
 * Brings what the earlier rounds of an item still hold into its last one, once, before its form is first drawn. Safe to call again: the
 * earlier entries are gone then.
 */
export const bringForward = (input: {
  readonly owner: object;
  readonly daemon: string;
  readonly read: AgendaRound;
  readonly page: ItemPageView | undefined;
  /** The fingerprint of a long form's section (`wordsOf`). */
  readonly wordsOf: (section: { readonly title: string; readonly body: string }) => string;
}): void => {
  const { owner, daemon, read, page, wordsOf } = input;
  const round = currentRound(read);
  const found: (EarlierRound & { readonly key: string })[] = [];
  // Place 0 is no round: words set aside in the first one wait there (`setAside`).
  for (let at = round - 1; at >= 0; at -= 1)
    for (const key of [`${daemon}/${read.id}/form/${at}`, itemDraftKey(daemon, read.id, at)]) {
      const raw = peekKept(owner, key);
      if (raw !== '') found.push({ key, raw, taken: takenIn(read, at) });
    }
  if (found.length === 0) return;
  const key = keyOf(daemon, read, page);
  const sections = page?.type === 'long-form' ? page.sections : undefined;
  const next = carryWords({
    fields: read.action.type === 'form' ? read.action.fields : [],
    ...(sections === undefined
      ? {}
      : {
          sections: {
            sig: Object.fromEntries(sections.map(each => [each.id, wordsOf(each)])),
            titles: Object.fromEntries(sections.map(each => [each.id, each.title])),
          },
        }),
    current: peekKept(owner, key),
    earlier: found,
  });
  // More than this device keeps in one place: everything stays where it lies, rather than live only as long as the page.
  if (next !== undefined && !fitsKept(next)) return;
  if (next !== undefined) rewriteKept(owner, key, next);
  for (const each of found) forgetKept(owner, each.key);
};

/**
 * Before an answer goes: typed words of an earlier question that still wait for the message box (he was typing there) and are not in what is
 * `sent` go back to the place before this round's, so the answer does not take them along unseen. The next round that may finds them there.
 */
export const setAside = (input: {
  readonly owner: object;
  readonly daemon: string;
  readonly read: AgendaRound;
  readonly page: ItemPageView | undefined;
  readonly sent: string;
}): void => {
  const { owner, daemon, read, page, sent } = input;
  const round = currentRound(read);
  const key = keyOf(daemon, read, page);
  const raw = peekKept(owner, key);
  const waiting = leftTyped(raw).filter(each => !sent.includes(boxWords([each])));
  if (waiting.length === 0) return;
  const left = waiting.map(each => ({ id: each.question, ...each }));
  // The nearest place before this round's that is free: one that holds more than this device stores is never written over.
  const places = Array.from({ length: round }, (_, at) => `${daemon}/${read.id}/form/${round - 1 - at}`);
  const free = places.find(place => peekKept(owner, place) === '');
  if (free === undefined) return;
  rewriteKept(owner, free, keepForm([], {}, left));
  rewriteKept(owner, key, withoutLeft(raw));
};

/** Puts what is left into the message box; `box` is the box when it may take them now, else `null`. */
export function useWordsBack(input: {
  readonly owner: object;
  readonly daemon: string;
  readonly read: AgendaRound | undefined;
  readonly page: ItemPageView | undefined;
  /** Whether this item may put words into the box now: never beside a choice, whose yes may allow something and which words would undo. */
  readonly may: boolean;
  readonly composer: () => ComposerQuoteTarget | null;
  /** Changes whenever the words in the box do. */
  readonly heard: unknown;
}): void {
  const { owner, daemon, read, page, may, composer, heard } = input;
  /** What this page put into the box: never put there again, also when he took it out. */
  const put = useRef<{ readonly key: string; readonly words: string } | null>(null);
  /** The box as this page last said the line over it. */
  const said = useRef<string | undefined>(undefined);
  const boxedKey = read === undefined ? undefined : `${daemon}/${read.id}/boxed`;
  // Before the words are put in, so what is looked at here is always what the box itself has said. Not bound to `may`: the line only tells.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `heard` says the box changed; it is what makes this look again
  useEffect(() => {
    if (boxedKey === undefined) return;
    const boxed = boxedOf(peekKept(owner, boxedKey));
    const box = composer();
    if (boxed === undefined || box === null) return;
    const now = box.draft();
    if (now !== boxed.draft) {
      // He changed them, took them out or sent them. An empty box this page has not said the line over may still be reading its draft.
      if (now !== '' || said.current === boxed.draft) forgetKept(owner, boxedKey);
      return;
    }
    if (said.current === boxed.draft) return;
    said.current = boxed.draft;
    box.replaceDraft(boxed.draft, { ...SAYS, before: boxed.before });
  }, [boxedKey, heard, composer, owner]);
  const key = read === undefined || !may ? undefined : keyOf(daemon, read, page);
  const raw = key === undefined ? '' : peekKept(owner, key);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `heard` says the box changed; it is what makes this look again
  useEffect(() => {
    if (key === undefined || raw === '') return undefined;
    const words = boxWords(leftTyped(raw));
    if (words === '') return undefined;
    const box = composer();
    if (box === null) return undefined;
    const mine = put.current?.key === key && put.current.words === words;
    if (!mine && !box.draft().includes(words)) {
      // He is typing there right now: the words wait until he is done, so nothing moves under his hands.
      if (box.draft().trim() !== '' && document.activeElement?.closest('[data-ask-reply]') != null) return undefined;
      put.current = { key, words };
      const before = box.draft();
      const draft = [before.trimEnd(), words].filter(part => part !== '').join('\n\n');
      const boxed = JSON.stringify({ draft, before } satisfies Boxed);
      if (boxedKey !== undefined && fitsKept(boxed)) putKept(owner, boxedKey, boxed);
      said.current = draft;
      box.replaceDraft(draft, SAYS);
      // `heard` comes back once the box holds them.
      return undefined;
    }
    put.current = { key, words };
    const timer = setTimeout(() => {
      const now = peekKept(owner, key);
      if (boxWords(leftTyped(now)) === words) rewriteKept(owner, key, withoutLeft(now));
    }, HELD_MS);
    return () => clearTimeout(timer);
  }, [key, raw, heard, composer, owner, boxedKey]);
}
