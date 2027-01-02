/**
 * THE ONE WAY A PRESSED ANSWER GOES OUT, for every screen that draws an item's answers: the item's own page (`ask-page.tsx`, a card of
 * Answer quickly too) and the answers over a chat's message box. It holds what an answer on its way means (one press, one answer; what is
 * said when the machine does not take it; an answer to the same item that left a moment ago, or before a reload), and nothing of what
 * stands around it: words, files, a form's fields and where the screen goes are the caller's.
 */

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReplyItem } from '@ferretry/core-asks/contract/v2';
import type { AskRow } from '../../contract/index.ts';
import type { AskDeckSeam } from '../features/deck/deck-seam.ts';
import type { AgendaRound, AgendaRoundReply } from '../lib/agenda-round.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { choiceSent, NOT_SURE, refusedLine, type Sent } from '../lib/answer-words.ts';
import { answeredNotice, type Correct, noteAnswered } from '../lib/answered-notice.ts';
import { type AnswerBody, boardOf } from '../lib/ask-answer.ts';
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
const roundSent = (round: AgendaRound, reply: AgendaRoundReply, to: string | undefined): Sent | undefined =>
  reply.type === 'choice' && round.action.type === 'choice'
    ? choiceSent(round.action.options.find(option => option.id === reply.choice)?.label)
    : reply.type === 'got-it'
      ? choiceSent('Got it')
      : reply.type === 'form'
        ? { sent: 'form' }
        : reply.type === 'words'
          ? { sent: 'words', to }
          : undefined;

/** What goes with an answer beside the press itself. */
interface Along {
  /** The owner's words that go with it; empty: none do. */
  readonly said?: string | undefined;
  /** The keys on this device whose content this answer ends: a refusal puts it back, only a yes lets it go (`ask-answers.ts`). */
  readonly keys?: readonly string[] | undefined;
  /** Runs once the press counts, before anything of it is kept or sent. */
  readonly taken?: (() => void) | undefined;
  /** Runs once the machine HAS the answer, wherever he is by then; never for one it refused or that nobody knows of. */
  readonly counted?: (() => void) | undefined;
}

/** An item that was answered and that he came back to: what he types there follows the answer. */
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
  /** The name of the ferret typed words go to. */
  readonly to?: string | undefined;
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
  to,
  words,
  inSight = true,
}: GiveAnswerOptions) {
  const daemon = runtime.connection.daemonId;
  const { answers } = runtime;
  const wordsKey = answerWordsKey(daemon, id);
  const [phase, setPhase] = useState<AnswerPhase>({ kind: 'idle' });
  /** Which button was pressed, so only that one spins while the answer is on its way. */
  const [pressed, setPressed] = useState<string | null>(null);
  const [came] = useState(() => answeredNotice.cameBackTo(daemon, id));
  const [stayed, setStayed] = useState<Stayed | null>(() => {
    if (came === undefined || came.open === true) return null;
    const go = deck === undefined ? leaving() : deck.onward?.();
    return { title: go?.title, onward: () => go?.() };
  });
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
  const lastEtag = useRef<string | undefined>(came?.etag);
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
   * ONE PRESS, ONE ANSWER, NO WAITING: the page goes on in the frame of the press (the deck's next card, the next item, or back). The answer is stored on this
   * device behind that, and the machine hears it behind that. Only where this device can keep nothing the page waits for the machine and says so.
   */
  const deliver = async (
    post: () => Promise<PostedAnswer>,
    { said = '', counted }: Along,
    sent: Sent | undefined,
    /** The item stays open: he wrote on it and pressed nothing. */
    stillOpen = false,
  ): Promise<void> => {
    // Asked for before the item leaves its list.
    const go = deck === undefined ? leaving() : undefined;
    // The way back is the address the item stands under now; a screen whose address names no item (a chat) has none.
    const href = `${globalThis.location?.pathname ?? ''}${globalThis.location?.search ?? ''}`;
    const back = href.split(/[/?&=]/u).includes(id)
      ? {
          daemon,
          ferret: subject === undefined ? undefined : boardOf(subject),
          ask: id,
          href,
          etag: roundEtag,
          ...(stillOpen ? { open: true as const } : {}),
        }
      : undefined;
    const title = plainTitle(subject?.title ?? '');
    /** The page he is on now is told when the answer did not arrive after all. */
    const tellIfWrong = (correct: Correct | undefined, outcome: Promise<AnswerOutcome>): void =>
      void outcome.then(
        ended => ended === 'maybe' && correct?.(refusedLine(title, NOT_SURE)),
        (failure: unknown) => correct?.(refusedLine(title, failureWords(failure))),
      );
    /** Goes on, and answers how to take back the line it said (a deck says its own). */
    const leave = (): Correct | undefined => {
      if (deck !== undefined) {
        deck.onSent(id, sent, roundEtag, stillOpen);
        return undefined;
      }
      // Not needed says its own line, with the Undo.
      const correct = sent?.sent === 'closed' ? undefined : noteAnswered(title, sent, back);
      if (here.current) go?.();
      return correct;
    };
    giving.current = true;
    /** The page has gone on already, with how to take back what it said. */
    let left: { readonly correct: Correct | undefined } | undefined;
    try {
      // Until the answer is stored its words are kept under the item (`alongWith`), so a page that is closed in between loses none.
      const sure = answers.outbox.stores;
      const posting = post();
      // The emptied box is drawn while its page is still there, so its saved draft goes too.
      if (sure) words?.went(said);
      if (sure) left = { correct: leave() };
      // Drawn by a page that stays; one that goes is gone in the same draw.
      setPhase({ kind: 'sending' });
      const posted = await posting;
      posted.outcome.then(
        outcome => outcome === 'sent' && counted?.(),
        () => undefined,
      );
      const landed = (outcome: AnswerOutcome): void => {
        setPhase(outcome === 'undone' ? { kind: 'idle' } : { kind: 'sent', maybe: outcome === 'maybe' });
        readAgain();
      };
      if (posted.kept || left !== undefined) {
        if (left === undefined) {
          words?.went(said);
          left = { correct: leave() };
        }
        // "Answered" was said at the press. The machine did not take it, or nobody knows: the page he is on now says so.
        tellIfWrong(left.correct, posted.outcome);
        posted.outcome.then(
          outcome => outcome === 'undone' && deck?.onUndone?.(id),
          () => undefined,
        );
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
        words?.went(said);
        words?.landed(said);
        leave();
      } else deck?.onUnknown(id);
    } catch (failure) {
      // It was never on its way: the words stand with the item again, and the page he is on now says so.
      if (left !== undefined) {
        if (said !== '' && peekKept(runtime.store, wordsKey) === '') putKept(runtime.store, wordsKey, said);
        left.correct?.(refusedLine(title, failureWords(failure)));
        if (here.current) words?.back();
      }
      deck?.onRefused(id);
      // Nothing is in flight any more: the same button can be pressed again, and what is on screen is read afresh (a rewrite is why an answer is refused).
      setPressed(null);
      setPhase({ kind: 'refused', message: failureWords(failure) });
      answers.seen(daemon, id);
      readAgain();
    } finally {
      giving.current = false;
    }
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
  useEffect(() => (came === undefined ? undefined : answeredNotice.leftIt), [came]);
  // A page before this one was closed the moment a further line was sent.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per item
  useEffect(() => {
    void answers.leftOver(daemon, id).then(left => left && here.current && words?.back());
  }, [id]);

  /** An ordinary answer (Done, Yes, an option, Not needed, words), by the act its kind of ask takes. */
  const act = async (
    key: string,
    body: AnswerBody,
    { said = '', keys = [], taken, counted }: Along,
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
      { said, counted },
      sent,
    );
  };
  /** The reply to the round on screen, under that round's etag. `lockHeld`: the deck's lock was taken before this press. */
  const reply = async (
    held: AgendaRound,
    picked: AgendaRoundReply,
    { said = '', keys = [], taken, counted }: Along,
    lockHeld = false,
  ): Promise<void> => {
    if (subject === undefined || giving.current) return;
    if (!lockHeld && deck?.onSending(id) === false) return;
    setPressed(picked.type === 'choice' ? picked.choice : picked.type);
    taken?.();
    await deliver(
      () => answers.reply(daemon, subject, held, picked, alongWith(keys, said)),
      { said, counted },
      roundSent(held, picked, to),
    );
  };
  /** Words on an open item that press nothing ({@link AgendaAnswers.words}): the page goes on like after every answer. */
  const write = async (
    asks: { readonly ferret: string; readonly item: ReplyItem; readonly etag: string },
    { said = '', taken, counted }: Along,
  ): Promise<void> => {
    if (subject === undefined || giving.current || said === '') return;
    if (deck?.onSending(id) === false) return;
    setPressed('words');
    taken?.();
    const drafts = alongWith([], said);
    await deliver(
      () => answers.words(daemon, subject, asks, said, drafts),
      { said, counted },
      { sent: 'words', to },
      true,
    );
  };
  /** One more line on an answered item he came back to. A refusal is heard by the effect above, which puts the words back. */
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
  return {
    phase,
    pressed,
    sending: phase.kind === 'sending',
    away,
    refusal,
    giving,
    here,
    act,
    reply,
    write,
    stayed,
    more,
  };
}
