/**
 * THE QUESTION OF THE ONE ITEM THAT WAITS, AT THE CHAT'S MESSAGE BOX, with its answers under it. It stands there only while it is the ONLY one
 * (`alone`), only for what the ferret asks for itself (`answeredInChat`), and only with one to three plain answers (`plainAnswers`, the item page's rule).
 *
 * WHILE IT STANDS THERE, WHAT IS TYPED IS THE REPLY TO IT, and it is told to the box (`itemAtBox`). The item is ANSWERED by it, and sleeps, only when it is
 * surely that question he answered: a question of the ferret's own that is no heavy one, and it stood there unchanged when he began to write (`cameAt`).
 * In every other case its buttons stay and the ferret reads what the words are for: it has the turn then, and the item waits on the owner no more. With no question in sight, the box is a plain message box, however many
 * items wait: it is what stands on the screen that decides, never what waits. An item he closed stays closed here (`closed-items.ts`).
 *
 * A press goes out the item page's own way (`use-give-answer.ts`), under the version that was drawn. A question that changed meanwhile is refused by
 * the machine and stands here anew; nothing is sent a second time by itself.
 *
 * What stands in the box goes with a press too, files included ("pressing any options should include the composer text"); an answer that is not taken
 * puts the words back. The buttons take neither the focus nor the caret from the box, and there is no key and no swipe that presses one. The X
 * closes the item here: until it asks something else, what is typed is no reply to it.
 *
 * THE BOX COMES FIRST: where the box and the answers do not both fit (a low screen, long answers, a file in the box), the answers fold away until
 * they do (`useFootFull`), and the question's line leads to them.
 */

import { plainWords } from '@ferretry/std';
import { ChevronRight, X } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import {
  answeredInChat,
  MORE_LIMIT,
  saysHeavy,
  titleSaysHeavy,
  type WaitingItem,
} from '@ferretry/core-asks/contract/v2';
import type { AskFull, AskRow } from '../../../contract/index.ts';
import { useAsk } from '../../hooks/use-ask.ts';
import { useFootFull } from '../../hooks/use-foot-room.ts';
import { useAskedAnew } from '../../hooks/use-asked-anew.ts';
import { useFresh } from '../../hooks/use-fresh.ts';
import { useGiveAnswer } from '../../hooks/use-give-answer.ts';
import { forgetKept, peekKept } from '../../hooks/use-kept.ts';
import { useMayAnswer } from '../../hooks/use-may-answer.ts';
import { onwardTo } from '../../hooks/use-next-item.ts';
import { type AgendaRound, takesWords } from '../../lib/agenda-round.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { choiceSent, NOT_SURE, refusedLine } from '../../lib/answer-words.ts';
import { askAnswers, choicePressed } from '../../lib/ask-answer.ts';
import { answerWordsKey } from '../../lib/ask-answers.ts';
import { plainTitle, recommendedOf } from '../../lib/ask-view.ts';
import { closedItems, questionOf } from '../../lib/closed-items.ts';
import { boxHolds, boxWords, emptyBoxOf, tooLong, withWords } from '../../lib/box-words.ts';
import { itemActsOf } from '../../lib/item-acts.ts';
import { itemRequestsOf, yesWaits } from '../../lib/item-requests.ts';
import { toneOf } from '../../lib/item-cards.ts';
import { ferretPass } from '../../lib/ferret-pass.ts';
import { askedOf, itemPageOf } from '../../lib/item-page.ts';
import { plainAnswers } from '../../lib/plain-answers.ts';
import { asReadHere, itemOnScreen } from '../../lib/reply-item.ts';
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
        readonly about: readonly [WaitingItem];
      }
    | undefined,
) => void;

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

/** Since when an item stands here ALONE with what it asks now, on the page's own clock. Words begun before were written for something else. */
const cameAt = new Map<string, { readonly asked: string; readonly at: number }>();

/** What an item asks now, in one line that changes with it; `undefined` until it was read. */
const askedNow = (title: string, shown: AskFull | undefined, ready: AgendaRound | undefined): string | undefined =>
  ready === undefined ? shown && `${title} ${shown.version}` : askedOf(title, ready);

/** The item as a message carries it. A round that takes no words counts by a press alone. */
const aboutOf = (shown: AskFull, ready: AgendaRound | undefined): WaitingItem => ({
  item: itemOnScreen(shown, ready),
  ...(ready !== undefined && !takesWords(shown.raisedBy, ready) ? { needsPress: true } : {}),
});
/** A press alone counts where another part of the program asks (known from its row, read or not), where it gives a right, and while a yes waits on it. */
const needsPress = (row: AskRow, shown: AskFull | undefined, ready: AgendaRound | undefined): boolean => {
  const acts = itemActsOf(ready);
  return (
    !answeredInChat(row) ||
    (shown !== undefined && !answeredInChat(shown)) ||
    yesWaits(acts, itemRequestsOf(ready, acts))
  );
};

function Answers({
  runtime,
  ferret,
  row,
  onOpen,
  onBusy,
  onRefused,
  onStand,
  itemAtBox,
  alone,
}: {
  readonly runtime: AgendaRuntime;
  readonly ferret: string;
  readonly row: AskRow;
  /** It is known to be the only one that waits. */
  readonly alone: boolean;
  /** Tells the box what a reply is a reply to, each time that changes, and that it is gone. */
  readonly itemAtBox: ItemAtBox | undefined;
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
  const { phase, pressed, sending, away, giving, act, reply, write } = useGiveAnswer({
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

  const asked = shown === undefined || (agenda && ready === undefined) ? undefined : askedNow(title, shown, ready);
  const anew = useAskedAnew({
    id: row.id,
    asked,
    over:
      (shown !== undefined && shown.state !== 'open') ||
      phase.kind === 'sent' ||
      (ready !== undefined && !roundIsOpen(ready)),
    sending: phase.kind === 'sending',
  });
  const go = (said: string, send: (said: string) => Promise<void>): void => {
    onBusy(true);
    void send(said).finally(() => onBusy(false));
  };
  /** Words with no room in the answer follow it as his message about the item, once the machine has it. */
  const press = (
    send: (along: { said: string; counted?: (() => void) | undefined }) => Promise<void>,
    choice: string,
  ): void => {
    if (giving.current) return;
    const box = chatBox();
    const said = boxWords(box, true);
    const long = tooLong(said);
    const held = anew.holds() ?? boxHolds(box) ?? (box?.messageWith === undefined ? long : undefined);
    if (held !== undefined) onRefused({ title, message: held });
    else if (long !== undefined) {
      const counted = box?.messageWith?.({ choice });
      go('', words => send({ said: words, counted }));
    } else go(said, words => send({ said: words }));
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
          onPress: () =>
            press(
              along => act(answer.key, answer.body(along.said), along, choiceSent(answer.label)),
              choicePressed(answer),
            ),
        }))
      : roundChoices(ready, picked =>
          press(
            along => reply(ready, withWords(picked, along.said), along),
            picked.type === 'choice' ? picked.choice : '',
          ),
        );
  const mayAnswer = useMayAnswer();
  const awayKey = `${daemon}/${row.id}`;
  const [, closeNow] = useState(0);
  const question = questionOf(shown, ready);
  /** Closed here, answered or over: what is typed is no reply to it any more. */
  const out =
    (shown !== undefined && question !== undefined && closedItems.asks(daemon, shown, question)) ||
    (shown !== undefined && shown.state !== 'open') ||
    phase.kind === 'sent' ||
    (away && !sending) ||
    (ready !== undefined && !roundIsOpen(ready));
  /** It gives a right, or another part of the program asks: read in its item first. A spec that waits on it is read there before its yes too. */
  const pressOnly = needsPress(row, shown, ready);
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
  const wordsMayAnswer =
    !hidden &&
    inWords &&
    ![
      title,
      ...itemOnScreen(shown, ready).questions.flatMap(({ question: asks, choices: each }) => [
        asks,
        ...each.map(choice => choice.label),
      ]),
    ].some(titleSaysHeavy);
  useEffect(() => {
    if (!alone || asked === undefined) cameAt.delete(awayKey);
    else if (cameAt.get(awayKey)?.asked !== asked) cameAt.set(awayKey, { asked, at: performance.now() });
  }, [alone, asked, awayKey]);
  /** Asked at the press: whether the words were begun under the question that stands there now, and may answer it. */
  const isAnswer = (): boolean => {
    const came = cameAt.get(awayKey);
    const begun = chatBox()?.begunAt?.();
    return wordsMayAnswer && came !== undefined && begun !== undefined && begun > came.at;
  };
  const sendWords = useRef((): void => undefined);
  sendWords.current = () => {
    if (shown === undefined || giving.current) throw new Error('Your answer is on its way.');
    const said = boxWords(chatBox(), true);
    const held =
      boxHolds(chatBox()) ?? tooLong(said, MORE_LIMIT) ?? (said === '' ? 'Write your answer first.' : undefined);
    if (held !== undefined) throw new Error(held);
    // Not surely its answer: then it goes to the ferret with the question, which stays as it is, and the ferret has the turn.
    if (ready !== undefined && isAnswer() && tooLong(said) === undefined)
      go(said, words => reply(ready, { type: 'words', text: words }, { said: words }));
    else go(said, words => write(asReadHere(ferret, shown, ready), { said: words }));
  };
  // Told by its content, never by its identity: the list is a new one at every drawing of the chat.
  const about = hidden ? undefined : JSON.stringify(aboutOf(shown, ready));
  useEffect(() => {
    if (about === undefined || itemAtBox === undefined) return undefined;
    itemAtBox({
      title,
      about: [JSON.parse(about) as WaitingItem],
      answer: { send: () => sendWords.current(), takes: words => words.length <= MORE_LIMIT },
    });
    return () => itemAtBox(undefined);
  }, [title, about, itemAtBox]);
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
          <span className="fy-chat-answers__title">{plainWords(title)}</span>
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
            if (question !== undefined) closedItems.note(daemon, shown, question);
            closeNow(times => times + 1);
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

export function ChatAnswers({
  runtime,
  ferret,
  rows,
  alone,
  onOpen,
  onStand,
  itemAtBox,
}: {
  /** Tells the chat's box what its words are a reply to; absent where the chat knows no such thing. */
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
  const onBusy = useCallback((row: AskRow, on: boolean): void => {
    setBusy(on ? row : undefined);
    // A new press: why the last one was not taken has been read.
    if (on) setRefused(undefined);
  }, []);
  // A press is not on this device yet and its item has left the list: it stands here until it is known how the press ended.
  const shown = busy === undefined || rows.some(row => row.id === busy.id) ? rows : [busy, ...rows];
  const daemon = runtime.connection.daemonId;
  const several = rows.length > 1;
  // Words written while several wait are for any of them, also for the one that is left.
  const together = several ? rows.map(row => row.id).join(' ') : '';
  useEffect(() => {
    for (const id of together.split(' ')) cameAt.delete(`${daemon}/${id}`);
  }, [together, daemon]);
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
      {(several ? shown.filter(row => row.id === busy?.id) : shown).map(row => (
        <Answers
          alone={alone || row.id === busy?.id}
          ferret={ferret}
          key={row.id}
          onBusy={on => onBusy(row, on)}
          onOpen={onOpen}
          onRefused={setRefused}
          onStand={onStand}
          itemAtBox={itemAtBox}
          row={row}
          runtime={runtime}
        />
      ))}
    </>
  );
}
