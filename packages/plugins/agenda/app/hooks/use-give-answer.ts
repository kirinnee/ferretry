/**
 * THE ONE WAY A PRESSED ANSWER GOES OUT, for every screen that draws an item's answers: the item's own page (`ask-page.tsx`, a card of
 * Answer quickly too) and the answers over a chat's message box. It holds what an answer on its way means (one press, one answer; what is
 * said when the machine does not take it; an answer to the same item that left a moment ago, or before a reload), and nothing of what
 * stands around it: words, files, a form's fields and where the screen goes are the caller's.
 */

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { AskRow } from '../../contract/index.ts';
import type { AskDeckSeam } from '../features/deck/deck-seam.ts';
import type { AgendaRound, AgendaRoundReply } from '../lib/agenda-round.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { choiceSent, NOT_SURE, refusedLine, type Sent } from '../lib/answer-words.ts';
import { type Correct, noteAnswered } from '../lib/answered-notice.ts';
import type { AnswerBody } from '../lib/ask-answer.ts';
import { type AnswerOutcome, answerWordsKey, type PostedAnswer } from '../lib/ask-answers.ts';
import { postNotNeeded } from '../lib/not-needed.ts';
import { plainTitle } from '../lib/ask-view.ts';
import { peekKept, putKept } from './use-kept.ts';
import type { Onward } from './use-next-item.ts';

/** Where an answer stands on this screen. */
type AnswerPhase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'sending' }
  | { readonly kind: 'sent'; readonly maybe: boolean }
  | { readonly kind: 'refused'; readonly message: string };

/** What the machine said when it did not take something. */
export const failureWords = (failure: unknown): string =>
  failure instanceof Error && failure.message !== '' ? failure.message : 'The machine did not take that answer.';

/** What a round's reply sent, for "With your ferret: …" (or "Sent to your ferret." for a form). */
const roundSent = (round: AgendaRound, reply: AgendaRoundReply): Sent | undefined =>
  reply.type === 'choice' && round.action.type === 'choice'
    ? choiceSent(round.action.options.find(option => option.id === reply.choice)?.label)
    : reply.type === 'got-it'
      ? choiceSent('Got it')
      : reply.type === 'form'
        ? { sent: 'form' }
        : undefined;

/** What goes with an answer beside the press itself. */
interface Along {
  /** The owner's words that go with it; empty: none do. */
  readonly said?: string | undefined;
  /** The keys on this device whose content this answer ends: a refusal puts it back, only a yes lets it go (`ask-answers.ts`). */
  readonly keys?: readonly string[] | undefined;
  /** Runs once the press counts, before anything of it is kept or sent. */
  readonly taken?: (() => void) | undefined;
  /** Typed words went with Send: the page STAYS, for the next line he types is about this item too. Only a press on a button goes on by itself. */
  readonly stays?: boolean | undefined;
}

/** A typed answer went and its item is still on screen. */
interface Stayed {
  /** Where the one line under it leads; none: back to where the item was opened. */
  readonly title: string | undefined;
  readonly onward: () => void;
}

/** The words of the screen's own message box, told what became of them. A screen whose box has no part in the answer gives none. */
interface AnswerWords {
  /** The answer is on this device: the words that went leave the box. */
  readonly went: (said: string) => void;
  /** The machine has it: the same words, typed where no composer takes them, are no draft any more. */
  readonly landed: (said: string) => void;
  /** It was refused after the screen had gone on: what is kept stands in the box again. */
  readonly back: () => void;
}

interface GiveAnswerOptions {
  readonly runtime: AgendaRuntime;
  readonly id: string;
  /** The item as the screen holds it; nothing is sent while it has none. */
  readonly subject: AskRow | undefined;
  /** The etag of the OPEN round on screen: another one is a fresh question. */
  readonly roundEtag: string | undefined;
  /** Asked AT the press, while the item still stands in its list: where the screen goes once the answer is on this device. */
  readonly leaving: () => Onward | undefined;
  /** Reads the item and its round once more. */
  readonly readAgain: () => void;
  readonly deck?: AskDeckSeam | undefined;
  readonly words?: AnswerWords | undefined;
  /** `false` while something stands over this screen: a refusal then waits for a screen the owner sees. */
  readonly inSight?: boolean | undefined;
}

export function useGiveAnswer({
  runtime,
  id,
  subject,
  roundEtag,
  leaving,
  readAgain,
  deck,
  words,
  inSight = true,
}: GiveAnswerOptions) {
  const daemon = runtime.connection.daemonId;
  const { answers } = runtime;
  const wordsKey = answerWordsKey(daemon, id);
  const [phase, setPhase] = useState<AnswerPhase>({ kind: 'idle' });
  /** Which button was pressed, so only that one spins while the answer is on its way. */
  const [pressed, setPressed] = useState<string | null>(null);
  const [stayed, setStayed] = useState<Stayed | null>(null);
  /** An answer to this very item is on its way from this device (the page was opened again meanwhile): another press would answer it twice. */
  const away = useSyncExternalStore(
    answers.outbox.subscribe,
    () => answers.onItsWay(daemon, id),
    () => answers.onItsWay(daemon, id),
  );
  const refusals = useSyncExternalStore(answers.outbox.subscribe, answers.outbox.refusals, answers.outbox.refusals);
  const refusal = refusals.findLast(each => each.daemonId === daemon && each.itemId === id);
  // A NEW open round (rewritten since, or the next one after a reply) starts with nothing pressed and no "Sent" lock; a refusal's
  // words stay until the next press, so the owner can read why the round moved on.
  const lastEtag = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (roundEtag === undefined) return;
    if (lastEtag.current !== undefined && lastEtag.current !== roundEtag) {
      setPhase(held => (held.kind === 'sent' ? { kind: 'idle' } : held));
      setPressed(null);
      // The ferret asks anew on the same item: what is typed now answers that.
      setStayed(null);
    }
    lastEtag.current = roundEtag;
  }, [roundEtag]);
  /** Set the moment a press starts, so a second press in the same frame (before the page redraws) sends nothing. */
  const giving = useRef(false);
  /** False once this page is gone: a late reply never takes the owner away from whatever they opened since. */
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  /** What goes along with an answer, by the key it is kept under on this device. The words are kept too, for their box is emptied when the page leaves. */
  const alongWith = (keys: readonly string[], said: string): Readonly<Record<string, string>> => {
    if (said !== '') putKept(runtime.store, wordsKey, said);
    const all = said === '' ? keys : [...keys, wordsKey];
    return Object.fromEntries(
      all.map(key => [key, peekKept(runtime.store, key)] as const).filter(([, kept]) => kept !== ''),
    );
  };
  /**
   * ONE PRESS, ONE ANSWER, NO WAITING: as soon as the answer is on this device the page goes on (the deck's next card, the next item, or
   * back), and the machine hears it behind that. Only where this device can keep nothing the page waits for the machine and says so.
   */
  const deliver = async (
    post: () => Promise<PostedAnswer>,
    said: string,
    sent: Sent | undefined,
    stays = false,
  ): Promise<void> => {
    // Asked for before the item leaves its list.
    const go = deck === undefined ? leaving() : stays ? deck.onward?.() : undefined;
    const title = plainTitle(subject?.title ?? '');
    /** The page he is on now is told when the answer did not arrive after all. */
    const tellIfWrong = (correct: Correct | undefined, outcome: Promise<AnswerOutcome>): void =>
      void outcome.then(
        ended => ended === 'maybe' && correct?.(refusedLine(title, NOT_SURE)),
        (failure: unknown) => correct?.(refusedLine(title, failureWords(failure))),
      );
    /** The words went and the item stays, with the way on under it. */
    const stay = (outcome: Promise<AnswerOutcome>): void => {
      deck?.onStays?.(id);
      setStayed({
        title: go?.title,
        onward: () => {
          if (deck === undefined) tellIfWrong(noteAnswered(title, sent), outcome);
          go?.();
        },
      });
    };
    /** Goes on, and answers how to take back the line it said (a deck says its own). */
    const leave = (): Correct | undefined => {
      if (deck !== undefined) {
        deck.onSent(id, sent);
        return undefined;
      }
      // Not needed says its own line, with the Undo.
      const correct = sent?.sent === 'closed' ? undefined : noteAnswered(title, sent);
      if (here.current) go?.();
      return correct;
    };
    giving.current = true;
    setPhase({ kind: 'sending' });
    try {
      const posting = post();
      if (stays) {
        // AT THE PRESS, not when it is kept: the next line is typed a moment later, into an empty box, and is a further one from its first letter on.
        const outcome = posting.then(each => each.outcome);
        // Told below; a page that has gone on is told by `tellIfWrong`.
        outcome.catch(() => undefined);
        stay(outcome);
        words?.went(said);
      }
      const posted = await posting;
      const landed = (outcome: AnswerOutcome): void => {
        setPhase(outcome === 'undone' ? { kind: 'idle' } : { kind: 'sent', maybe: outcome === 'maybe' });
        readAgain();
      };
      if (posted.kept) {
        if (!stays) {
          words?.went(said);
          // "Answered" was said at the press. The machine did not take it, or nobody knows: the page he is on now says so.
          tellIfWrong(leave(), posted.outcome);
          posted.outcome.then(
            outcome => outcome === 'undone' && deck?.onUndone?.(id),
            () => undefined,
          );
        }
        // For a frame that keeps the page open; a refusal is heard below, as it is after a reload.
        posted.outcome
          .then(outcome => {
            if (!here.current) return;
            // "Maybe" is told by the effect below, with the words still here; another tab of his sent it, when that says nothing.
            if (outcome === 'maybe') {
              setPhase(held => (held.kind === 'sending' ? { kind: 'sent', maybe: true } : held));
              return;
            }
            landed(outcome);
            if (outcome === 'undone') words?.back();
            else words?.landed(said);
          })
          .catch(() => undefined);
        return;
      }
      const outcome = await posted.outcome;
      landed(outcome);
      if (outcome === 'maybe') answers.seen(daemon, id);
      if (outcome === 'sent') {
        if (!stays) words?.went(said);
        words?.landed(said);
        if (!stays) leave();
      } else {
        deck?.onUnknown(id);
        if (stays) comesBack();
      }
    } catch (failure) {
      deck?.onRefused(id);
      if (stays) comesBack();
      // Nothing is in flight any more: the same button can be pressed again, and what is on screen is read afresh (a rewrite is why an answer is refused).
      setPressed(null);
      setPhase({ kind: 'refused', message: failureWords(failure) });
      answers.seen(daemon, id);
      readAgain();
    } finally {
      giving.current = false;
    }
  };
  /** The words that left the box at the press stand in it again (they are kept under this item), and Send answers the item as before. */
  const comesBack = (): void => {
    setStayed(null);
    words?.back();
  };
  // The machine did not take the last answer to this item (it was refused after the page had gone on, or before a reload): the page says why
  // where the owner reads it, his words and picks are in it again, and from then on he has seen it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per refusal
  useEffect(() => {
    if (refusal === undefined || giving.current || !inSight) return;
    // The answer itself came back: the item is open again and its box holds the words, so Send answers it.
    const answer = refusals.findLast(each => each.daemonId === daemon && each.itemId === id && each.more !== true);
    if (answer !== undefined) setStayed(null);
    setPressed(null);
    // A line that came back after its answer did says nothing new: why the answer did not count stays on screen.
    setPhase(held =>
      answer === undefined && held.kind === 'refused'
        ? held
        : { kind: 'refused', message: (answer ?? refusal).message },
    );
    words?.back();
    answers.seen(daemon, id);
    readAgain();
  }, [refusal?.id, inSight]);
  // A page before this one was closed the moment a further line was sent.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per item
  useEffect(() => {
    void answers.leftOver(daemon, id).then(left => left && here.current && words?.back());
  }, [id]);

  /** An ordinary answer (Done, Yes, an option, Not needed, words), by the act its kind of ask takes. */
  const act = async (
    key: string,
    body: AnswerBody,
    { said = '', keys = [], taken, stays }: Along,
    sent?: Sent,
  ): Promise<void> => {
    if (subject === undefined || giving.current) return;
    if (deck?.onSending(id) === false) return;
    setPressed(key);
    taken?.();
    const drafts = alongWith(keys, said);
    await deliver(
      () =>
        body.action === 'dismiss'
          ? postNotNeeded(runtime, subject, body, drafts)
          : answers.post(daemon, subject, { route: 'act', body }, drafts),
      said,
      sent,
      stays,
    );
  };
  /** The reply to the round on screen, under that round's etag. `lockHeld`: the deck's lock was taken before this press. */
  const reply = async (
    held: AgendaRound,
    picked: AgendaRoundReply,
    { said = '', keys = [], taken, stays }: Along,
    lockHeld = false,
  ): Promise<void> => {
    if (subject === undefined || giving.current) return;
    if (!lockHeld && deck?.onSending(id) === false) return;
    setPressed(picked.type === 'choice' ? picked.choice : picked.type);
    taken?.();
    await deliver(
      () => answers.reply(daemon, subject, held, picked, alongWith(keys, said)),
      said,
      roundSent(held, picked),
      stays,
    );
  };
  /** One more line on the item the page stayed on. A refusal is heard by the effect above, which puts the words back. */
  const more = (said: string): void => {
    if (subject === undefined) return;
    setPhase(held => (held.kind === 'refused' ? { kind: 'sent', maybe: false } : held));
    words?.went(said);
    // Kept under the item before it is sent, and behind the answer in the outbox however soon after it he sends it.
    answers.more(daemon, subject, said).catch((failure: unknown) => {
      setPhase({ kind: 'refused', message: failureWords(failure) });
      void answers.leftOver(daemon, id).then(() => words?.back());
    });
  };
  return { phase, pressed, sending: phase.kind === 'sending', away, refusal, giving, here, act, reply, stayed, more };
}
