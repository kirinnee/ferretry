/**
 * WHAT WAITS FOR THE PERSON, AT THE CHAT'S MESSAGE BOX. Two things, from the items of this ferret that need the owner:
 *
 * - WHAT IS TYPED IS THE REPLY TO THEM, by itself (the owner, 2026-12-29: "it always writes to chat. but if we have an agenda, it is automatically a
 *   reply to agenda, with all info and choices of the agenda included"). It always carries every item that waits. An item is ANSWERED by it, and sleeps,
 *   only when it is surely that question he answered: it is known to be the only one (`alone`), a question of the ferret's own that is no heavy one, and it
 *   stood there unchanged when he began to write (`cameOver`). In every other case all stay open and the ferret reads what the words are for.
 * - THE ANSWERS OF THE ONE ITEM THAT WAITS stand right on the box, under its question in one line that opens it: only while it is the ONLY one
 *   (`alone`), only what the ferret asks for itself (`answeredInChat`), and only one to three plain answers (`plainAnswers`, the item page's rule).
 *   A press goes out the item page's own way (`use-give-answer.ts`), under the version that was drawn. A question that changed meanwhile is refused by
 *   the machine and stands here anew; nothing is sent a second time by itself.
 *
 * What stands in the box goes with a press too, files included ("pressing any options should include the composer text"); an answer that is not taken
 * puts the words back. The buttons take neither the focus nor the caret from the box, and there is no key and no swipe that presses one. The X
 * puts the item away here: until it asks something else, what is typed is no reply to it.
 *
 * THE BOX COMES FIRST: where the box and the answers do not both fit (a low screen, long answers, a file in the box), the answers fold away until
 * they do (`useFootFull`), and the question's line leads to them.
 */

import { ChevronRight, X } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { answeredInChat, saysHeavy, titleSaysHeavy, type WaitingItem } from '@ferretry/core-asks/contract/v2';
import type { AskRow } from '../../../contract/index.ts';
import { useAsk } from '../../hooks/use-ask.ts';
import { useFootFull } from '../../hooks/use-foot-room.ts';
import { useAskedAnew } from '../../hooks/use-asked-anew.ts';
import { useFresh } from '../../hooks/use-fresh.ts';
import { useGiveAnswer } from '../../hooks/use-give-answer.ts';
import { forgetKept, peekKept } from '../../hooks/use-kept.ts';
import { useMayAnswer } from '../../hooks/use-may-answer.ts';
import { onwardTo } from '../../hooks/use-next-item.ts';
import { takesWords } from '../../lib/agenda-round.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { choiceSent, NOT_SURE, refusedLine } from '../../lib/answer-words.ts';
import { askAnswers, FORM_ANSWER_LIMIT } from '../../lib/ask-answer.ts';
import { answerWordsKey } from '../../lib/ask-answers.ts';
import { plainTitle, recommendedOf } from '../../lib/ask-view.ts';
import { boxHolds, boxWords, emptyBoxOf, tooLong, withWords } from '../../lib/box-words.ts';
import { actsWait, itemActsOf } from '../../lib/item-acts.ts';
import { toneOf } from '../../lib/item-cards.ts';
import { ferretPass } from '../../lib/ferret-pass.ts';
import { askedOf, itemPageOf } from '../../lib/item-page.ts';
import { plainAnswers } from '../../lib/plain-answers.ts';
import { itemOnScreen } from '../../lib/reply-item.ts';
import { composerQuoteTarget, daemonFerretScope, usePageCovered } from '../../shell.ts';
import { roundChoices, roundIsOpen, useAgendaRound } from './agenda-round.tsx';
import type { AskChoice } from './ask-need.tsx';
import { DockAnswers } from './dock-answers.tsx';

/** The chat's own door to its box (`ConversationAboveComposerProps.itemAtBox`), as far as it is used here. */
export type ItemAtBox = (
  item:
    | {
        readonly title: string;
        readonly says?: string;
        readonly answer?: { readonly send: () => void; readonly takes: (words: string) => boolean };
        readonly about: readonly [WaitingItem, ...WaitingItem[]];
      }
    | undefined,
) => void;

/** One waiting item as far as it was read. */
interface Waits {
  /** It takes no reply here: put away with the X, answered, or closed meanwhile. */
  readonly out: boolean;
  /** Its answers stand on the box. */
  readonly stands: boolean;
  readonly about: WaitingItem;
  /** Typed words can answer it. */
  readonly answer?: { readonly send: () => void; readonly takes: (words: string) => boolean };
}

/** Tells which item stands over the message box with its answers, and none once they are gone. */
type OnStand = (item: AskRow['id'] | undefined) => void;

/** An answer the machine did not take, in words, until the owner has seen it. */
interface Refused {
  readonly title: string;
  readonly message: string;
}

/** Too new to touch for half a second, so a press that was meant for what stood here before answers nothing. */
function Rested({ children }: { readonly children: ReactNode }) {
  const [fresh] = useFresh(() => true);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it takes no press of its own; the caret stays in the message box
    <div data-fresh={fresh ? '' : undefined} inert={fresh} onMouseDown={event => event.preventDefault()}>
      {children}
    </div>
  );
}

/** Items whose answers were put away here, by the words they asked with: written anew, they stand here again. */
const putAway = new Map<string, string>();

/** What stood in the chat's box when an item came to ask what it asks now, for this page load. Words that begin with it were written for something else. */
const cameOver = new Map<string, { readonly asked: string; readonly words: string; readonly more: boolean }>();

function Answers({
  runtime,
  ferret,
  row,
  onOpen,
  onBusy,
  onRefused,
  onStand,
  onWaits,
  alone,
}: {
  readonly runtime: AgendaRuntime;
  readonly ferret: string;
  readonly row: AskRow;
  /** It is known to be the only one that waits. */
  readonly alone: boolean;
  /** Tells what a reply to it would be, each time that changes, and that it is gone. */
  readonly onWaits: (id: string, waits: Waits | undefined) => void;
  readonly onOpen: (row: AskRow) => void;
  /** A press is not on this device yet: the item has left its list, and the buttons stay until it is known how the press ended. */
  readonly onBusy: (busy: boolean) => void;
  readonly onRefused: (refused: Refused) => void;
  readonly onStand: OnStand;
}) {
  const { read, reload } = useAsk(runtime, row.id);
  const shown = read.kind === 'ready' ? read.ask : undefined;
  const agenda = row.type === 'agenda';
  const [turn, setTurn] = useState(0);
  const round = useAgendaRound(runtime, row.id, agenda, `${turn}:${shown?.version ?? 0}`);
  useEffect(() => runtime.onBack?.(() => setTurn(last => last + 1)), [runtime]);
  const ready = agenda && round.kind === 'ready' ? round.round : undefined;
  const daemon = runtime.connection.daemonId;
  const wordsKey = answerWordsKey(daemon, row.id);
  const chatBox = () => composerQuoteTarget(daemonFerretScope({ daemonId: daemon }, ferret));
  const { phase, pressed, sending, away, giving, act, reply } = useGiveAnswer({
    runtime,
    id: row.id,
    subject: shown,
    roundEtag: ready?.state === 'open' ? ready.etag : undefined,
    // The chat stays: there is nowhere to go on to, and this was the only one that waited.
    leaving: () =>
      onwardTo(undefined, () => {
        const of = `${daemon}/${ferret}`;
        // Answered here it is no skipped one any more: the end speaks of what is left.
        ferretPass.at(of, row.id);
        ferretPass.end(of);
      }),
    readAgain: () => {
      reload();
      setTurn(last => last + 1);
    },
    inSight: !usePageCovered(),
    words: {
      went: said => emptyBoxOf(chatBox(), true, said),
      landed: () => undefined,
      back: () => {
        const kept = peekKept(runtime.store, wordsKey);
        const box = chatBox();
        // With no box to put them in they stay kept with the item, whose page shows them.
        if (kept === '' || box === null) return;
        const now = box.draft().trim();
        if (now !== kept) box.replaceDraft(now === '' ? kept : `${kept}\n\n${now}`, { focus: false });
        forgetKept(runtime.store, wordsKey);
      },
    },
  });
  const wrong = phase.kind === 'refused' ? phase.message : phase.kind === 'sent' && phase.maybe ? NOT_SURE : undefined;
  const title = plainTitle(shown?.title ?? row.title);
  // biome-ignore lint/correctness/useExhaustiveDependencies: told once per refusal, under the title it was pressed with
  useEffect(() => {
    if (wrong !== undefined) onRefused({ title, message: wrong });
  }, [wrong]);

  const asked =
    shown === undefined || (agenda && ready === undefined)
      ? undefined
      : ready === undefined
        ? `${title} ${shown.version}`
        : askedOf(title, ready);
  const anew = useAskedAnew({
    id: row.id,
    asked,
    over:
      (shown !== undefined && shown.state !== 'open') ||
      phase.kind === 'sent' ||
      (ready !== undefined && !roundIsOpen(ready)),
    sending: phase.kind === 'sending',
  });
  /** Why what stands in the box cannot go with an answer now. */
  const boxWaits = (said: string): string | undefined => boxHolds(chatBox(), true) ?? tooLong(said, true);
  const go = (said: string, send: (said: string) => Promise<void>): void => {
    onBusy(true);
    void send(said).finally(() => onBusy(false));
  };
  const press = (send: (said: string) => Promise<void>): void => {
    if (giving.current) return;
    const said = boxWords(chatBox(), true);
    const held = anew.holds() ?? boxWaits(said);
    if (held === undefined) go(said, send);
    else onRefused({ title, message: held });
  };
  const answers = shown === undefined || agenda ? [] : askAnswers(shown);
  const details = new Map((shown?.options ?? []).map(option => [option.label, option.description]));
  const recommended = recommendedOf(
    shown?.recommendation,
    answers.map(answer => answer.label),
  );
  const choices: readonly AskChoice[] =
    ready === undefined
      ? answers.map(answer => ({
          key: answer.key,
          label: answer.label,
          detail: details.get(answer.label),
          recommended: answer.label === recommended.label,
          onPress: () => press(said => act(answer.key, answer.body(said), { said }, choiceSent(answer.label))),
        }))
      : roundChoices(ready, picked => press(said => reply(ready, withWords(picked, said), { said })));
  const mayAnswer = useMayAnswer();
  const awayKey = `${daemon}/${row.id}`;
  const [, putAwayNow] = useState(0);
  /** Put away, answered or closed: what is typed is no reply to it any more. */
  const out =
    (asked !== undefined && putAway.get(awayKey) === asked) ||
    (shown !== undefined && shown.state !== 'open') ||
    phase.kind === 'sent' ||
    (away && !sending) ||
    (ready !== undefined && !roundIsOpen(ready));
  /** It gives a right, or another part of the program asks: read in its item first. A spec that waits on it is read there before its yes too. */
  const pressOnly = shown !== undefined && (!answeredInChat(shown) || actsWait(itemActsOf(ready)));
  /** The one question here that may be answered away from its item. */
  const answersHere =
    alone &&
    !out &&
    mayAnswer &&
    asked !== undefined &&
    !pressOnly &&
    // Everything written about an answer that is not said here: what it means, the question itself, and what happens after it.
    !saysHeavy([
      ...choices.map(choice => choice.detail),
      ready === undefined ? undefined : itemPageOf(ready)?.need,
      // And what its coloured cards warn of (a risk, a price); what it is about and where it stands tells of the past.
      ...(ready === undefined ? [] : (itemPageOf(ready)?.overview ?? []))
        .filter(({ label }, at) => !['context', 'where'].includes(toneOf(label, at)))
        .map(card => card.text),
      ready?.agenda.rounds.at(-1)?.after,
    ]);
  const hidden =
    !answersHere ||
    shown === undefined ||
    !plainAnswers({
      subject: shown,
      type: shown.type,
      round: ready,
      choices,
      wordy: answers.some(answer => answer.needsText),
    });
  useEffect(() => {
    if (hidden) return undefined;
    onStand(row.id);
    return () => onStand(undefined);
  }, [hidden, onStand, row.id]);
  const content = useRef<HTMLDivElement | null>(null);
  const full = useFootFull(content, !hidden);
  // Words are an answer to what a ferret asks itself, in its own round; an older kind of question takes a press.
  const inWords = ready !== undefined && takesWords(shown?.raisedBy, ready);
  const takes = answersHere && inWords && ![title, ...choices.map(choice => choice.label)].some(titleSaysHeavy);
  useEffect(() => {
    if (asked === undefined || cameOver.get(awayKey)?.asked === asked) return;
    const box = composerQuoteTarget(daemonFerretScope({ daemonId: daemon }, ferret));
    cameOver.set(awayKey, { asked, words: box?.draft().trim() ?? '', more: box?.holdsMore?.() === true });
  }, [asked, awayKey, daemon, ferret]);
  /** Asked at the press: few enough for an answer, and begun under the question that stands there now. */
  const isAnswer = useRef((_words: string): boolean => false);
  isAnswer.current = words => {
    const before = cameOver.get(awayKey);
    return (
      before !== undefined &&
      words.length <= FORM_ANSWER_LIMIT &&
      (before.words === '' || !words.startsWith(before.words)) &&
      !(before.more && chatBox()?.holdsMore?.() === true)
    );
  };
  const sendWords = useRef((): void => undefined);
  sendWords.current = () => {
    if (ready === undefined || giving.current) throw new Error('Your answer is on its way.');
    const said = boxWords(chatBox(), true);
    const held = boxWaits(said) ?? (said === '' ? 'Write your answer first.' : undefined);
    if (held !== undefined) throw new Error(held);
    go(said, words => reply(ready, { type: 'words', text: words }, { said: words }));
  };
  // Told by its content, never by its identity: the list is a new one at every drawing of the chat.
  const about = JSON.stringify({
    item: itemOnScreen(shown ?? row, ready),
    ...(pressOnly || (ready !== undefined && !inWords) ? { needsPress: true } : {}),
  } satisfies WaitingItem);
  useEffect(() => {
    onWaits(row.id, {
      out,
      stands: !hidden,
      about: JSON.parse(about) as WaitingItem,
      ...(takes ? { answer: { send: () => sendWords.current(), takes: words => isAnswer.current(words) } } : {}),
    });
  }, [row.id, onWaits, out, hidden, about, takes]);
  useEffect(() => () => onWaits(row.id, undefined), [row.id, onWaits]);
  if (hidden) return null;
  return (
    <section aria-label="A question for you" className="fy-chat-answers" data-chat-answers={row.id}>
      <div className="fy-chat-answers__head">
        <button
          className="fy-chat-answers__ask"
          data-chat-answers-open=""
          onClick={event => {
            // Safari does not focus a pressed button; the item gives the focus back to whatever had it.
            event.currentTarget.focus();
            onOpen(row);
          }}
          type="button"
        >
          <span className="fy-chat-answers__title">{title}</span>
          {/* What an answer means is written in the item only: whoever presses here knows that there is more to read. */}
          {full || choices.some(choice => (choice.detail ?? '').trim() !== '') ? (
            <>
              {' '}
              <span className="fy-chat-answers__details" data-chat-answers-details="">
                {full ? 'Answer' : 'Details'}
              </span>
            </>
          ) : null}
          <ChevronRight aria-hidden="true" size={16} />
          <span className="sr-only">, open it</span>
        </button>
        <button
          aria-label="Put this away, it stays on your agenda"
          className="fy-chat-answers__away"
          data-chat-answers-away=""
          onClick={() => {
            if (asked !== undefined) putAway.set(awayKey, asked);
            putAwayNow(times => times + 1);
          }}
          type="button"
        >
          <X aria-hidden="true" size={16} />
        </button>
      </div>
      <div className="fy-chat-answers__part" data-folded={full ? '' : undefined}>
        <div className="fy-chat-answers__content" ref={content}>
          {/* Back from being folded they are new again: the finger that made the room is still on the screen. */}
          <Rested key={`${shown.version}:${ready?.etag ?? ''}:${full}`}>
            <DockAnswers choices={choices} disabled={sending} pressed={sending ? pressed : null} />
          </Rested>
        </div>
      </div>
    </section>
  );
}

/** An item that was not read yet: a reply to it carries its title alone. */
const unread = (row: AskRow): Waits => ({ out: false, stands: false, about: { item: itemOnScreen(row) } });

/** What the empty box says in grey: under answers that can be pressed it is the chat's own line for words in their place. */
const saysOf = (waits: number, stands: boolean): string | undefined =>
  stands ? undefined : waits === 1 ? 'Answer this item' : `Answer these ${waits} items`;

export function ChatAnswers({
  runtime,
  ferret,
  rows,
  alone,
  onOpen,
  onStand,
  itemAtBox,
}: {
  /** Tells the chat's box what its words are a reply to; absent on a computer whose chat knows no such thing. */
  readonly itemAtBox?: ItemAtBox | undefined;
  readonly runtime: AgendaRuntime;
  readonly ferret: string;
  /** The items that need the owner. */
  readonly rows: readonly AskRow[];
  /** One item waits, and it is known to be the only one. */
  readonly alone: boolean;
  readonly onOpen: (row: AskRow) => void;
  readonly onStand: OnStand;
}) {
  const [busy, setBusy] = useState<AskRow>();
  const [refused, setRefused] = useState<Refused>();
  const [known, setKnown] = useState<ReadonlyMap<string, Waits>>(new Map());
  const onWaits = useCallback(
    (id: string, waits: Waits | undefined): void =>
      setKnown(last => {
        const next = new Map(last);
        if (waits === undefined) next.delete(id);
        else next.set(id, waits);
        return next;
      }),
    [],
  );
  const onBusy = useCallback((row: AskRow, on: boolean): void => {
    setBusy(on ? row : undefined);
    // A new press: why the last one was not taken has been read.
    if (on) setRefused(undefined);
  }, []);
  // A press is not on this device yet and its item has left the list: it stands here until it is known how the press ended.
  const shown = busy === undefined || rows.some(row => row.id === busy.id) ? rows : [busy, ...rows];
  const waits = rows.map(row => known.get(row.id) ?? unread(row)).filter(({ out }) => !out);
  const only = waits.length === 1 ? waits[0] : undefined;
  const answer = only?.answer;
  const says = saysOf(waits.length, only?.stands === true);
  const told = JSON.stringify(waits.map(({ about }) => about));
  useEffect(() => {
    const about = JSON.parse(told) as WaitingItem[];
    const [first, ...others] = about;
    if (first === undefined || itemAtBox === undefined) return undefined;
    itemAtBox({
      title: about.map(({ item }) => plainTitle(item.title)).join(', '),
      about: [first, ...others],
      ...(says === undefined ? {} : { says }),
      ...(answer === undefined ? {} : { answer }),
    });
    return () => itemAtBox(undefined);
  }, [told, says, answer, itemAtBox]);
  return (
    <>
      {/* It stands although the item is gone (closed or answered elsewhere meanwhile), until he has seen it. */}
      {refused === undefined ? null : (
        <p className="fy-chat-answers__refused" data-chat-answers-refused="" role="alert">
          <span>{refusedLine(refused.title, refused.message)}</span>
          <button aria-label="Close" onClick={() => setRefused(undefined)} type="button">
            <X aria-hidden="true" size={16} />
          </button>
        </p>
      )}
      {shown.map(row => (
        <Answers
          alone={alone || row.id === busy?.id}
          ferret={ferret}
          key={row.id}
          onBusy={on => onBusy(row, on)}
          onOpen={onOpen}
          onRefused={setRefused}
          onStand={onStand}
          onWaits={onWaits}
          row={row}
          runtime={runtime}
        />
      ))}
    </>
  );
}
