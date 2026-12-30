/**
 * THE ANSWERS OF THE ONE ITEM THAT WAITS, RIGHT ON THE CHAT'S MESSAGE BOX: one press answers, without opening the item. Over the buttons stands its
 * question in one line; a press on it opens the item.
 *
 * - Only while EXACTLY ONE item of this ferret needs the owner (`onlyWaiting`), only what the ferret asks for itself (`answeredInChat`), and only
 *   one to three plain answers (`plainAnswers`, the rule of the item's own page).
 * - A press goes out the item page's own way (`use-give-answer.ts`), under the version that was drawn. A question that changed meanwhile is refused by
 *   the machine and stands here anew; nothing is sent a second time by itself.
 * - WHAT STANDS IN THE BOX GOES WITH THE ANSWER (the owner, 2026-12-29: "pressing any options should include the composer text"), files too, and a
 *   line says so before the press. An answer that is not taken puts the words back. The buttons take neither the focus nor the caret from the box,
 *   and there is no key and no swipe that answers.
 * - THE ARROW OF THE BOX IS A REPLY TO THE ITEM, by itself, while its answers stand here (the owner, 2026-12-29: "if we have an agenda, it is
 *   automatically a reply to agenda"); the X puts them away, and the arrow writes to the chat again. Words that stood in the box when the answers came
 *   by themselves were written for something else: the arrow sends them to the chat, and the line says so.
 * - THE BOX COMES FIRST: where the box and the answers do not both fit (a low screen, long answers, a file in the box), the answers fold away until
 *   they do (`useFootFull`), and the question's line leads to them.
 */

import { ChevronRight, X } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { answeredInChat, type ReplyItem, saysHeavy } from '@ferretry/core-asks/contract/v2';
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
import { boxHolds, boxWords, emptyBoxOf, isTooLong, tooLong, withWords } from '../../lib/box-words.ts';
import { actsWait, itemActsOf } from '../../lib/item-acts.ts';
import { toneOf } from '../../lib/item-cards.ts';
import { ferretPass } from '../../lib/ferret-pass.ts';
import { askedOf, itemPageOf } from '../../lib/item-page.ts';
import { plainAnswers } from '../../lib/plain-answers.ts';
import { itemOnScreen } from '../../lib/reply-item.ts';
import { composerQuoteTarget, daemonFerretScope, isCommandWords, usePageCovered } from '../../shell.ts';
import { roundChoices, roundIsOpen, useAgendaRound } from './agenda-round.tsx';
import type { AskChoice } from './ask-need.tsx';
import { DockAnswers } from './dock-answers.tsx';

/** The chat's own door to its box (`ConversationAboveComposerProps.itemAtBox`), as far as it is used here. */
export type ItemAtBox = (
  item:
    | {
        readonly title: string;
        readonly send: () => void;
        readonly longer: { readonly than: number; readonly item: ReplyItem };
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

/** What stands in the chat's message box while the answers stand on it. */
type InBox = 'words' | 'more' | undefined;

interface Box {
  readonly holds: InBox;
  /** It stood there before the answers came, so it was written for something else; or it is a command to the agent's program. */
  readonly forChat: boolean;
  /** More than an answer holds: the arrow sends it as a message about the item. */
  readonly long: boolean;
}

/** Whose words stand in a chat's box: the item under which they were begun. For this page load, so a chat that is left and opened again knows it still. */
const begunUnder = new Map<string, string>();

/** Looks into the chat's box when the answers come (`drawn`) and whenever its foot changes; the box itself is never touched. */
function useInBox(
  at: { readonly current: HTMLElement | null },
  { daemon, ferret, item, drawn }: { daemon: string; ferret: string; item: string; drawn: boolean },
): Box {
  const [inBox, setInBox] = useState<Box>({ holds: undefined, forChat: true, long: false });
  useLayoutEffect(() => {
    if (!drawn) return undefined;
    const key = `${daemon}/${ferret}`;
    const look = (): void => {
      const box = composerQuoteTarget(daemonFerretScope({ daemonId: daemon }, ferret));
      const holds = (box?.draft().trim() ?? '') !== '' ? 'words' : box?.holdsMore?.() === true ? 'more' : undefined;
      // An empty box belongs to what is in sight, and so does what is typed in it from then on.
      if (box !== null && holds === undefined) begunUnder.set(key, item);
      const forChat = begunUnder.get(key) !== item || isCommandWords(box?.draft() ?? '');
      const long = isTooLong(box?.draft().trim() ?? '');
      setInBox(last =>
        last.holds === holds && last.forChat === forChat && last.long === long ? last : { holds, forChat, long },
      );
    };
    look();
    const foot = at.current?.closest('.fy-chat-input') ?? null;
    if (foot === null) return undefined;
    // The box has the letter only after its own redraw.
    let soon: ReturnType<typeof setTimeout> | undefined;
    const typed = (): void => {
      clearTimeout(soon);
      soon = setTimeout(look, 0);
    };
    foot.addEventListener('input', typed);
    // Words that came without typing (a quote, a sent message, another device): the field's height is measured again, or its lines change.
    const watch = new MutationObserver(look);
    watch.observe(foot, {
      attributes: true,
      attributeFilter: ['style'],
      characterData: true,
      childList: true,
      subtree: true,
    });
    return () => {
      clearTimeout(soon);
      foot.removeEventListener('input', typed);
      watch.disconnect();
    };
  }, [at, daemon, ferret, item, drawn]);
  return inBox;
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

const GOES: Readonly<Record<Exclude<InBox, undefined>, string>> = {
  words: 'Your words go with your answer.',
  more: 'What is in the box goes with your answer.',
};
/** They stood there before, they are a command, or the item takes a press alone. */
const LONG = 'Too long: the arrow sends it as a message.';
const TO_CHAT = 'Arrow: to the chat. An answer takes this along.';

/** Items whose answers were put away here, by the words they asked with: written anew, they stand here again. */
const putAway = new Map<string, string>();

function Answers({
  runtime,
  ferret,
  row,
  onOpen,
  onBusy,
  onRefused,
  onStand,
  itemAtBox,
}: {
  readonly runtime: AgendaRuntime;
  readonly ferret: string;
  readonly row: AskRow;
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
  const at = useRef<HTMLElement | null>(null);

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
  const press = (send: (said: string) => Promise<void>): void => {
    if (giving.current) return;
    const said = boxWords(chatBox(), true);
    const held = anew.holds() ?? boxHolds(chatBox(), true) ?? tooLong(said, true);
    if (held !== undefined) {
      onRefused({ title, message: held });
      return;
    }
    onBusy(true);
    void send(said).finally(() => onBusy(false));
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
  const hidden =
    !mayAnswer ||
    (asked !== undefined && putAway.get(awayKey) === asked) ||
    shown === undefined ||
    shown.state !== 'open' ||
    phase.kind === 'sent' ||
    (away && !sending) ||
    (agenda && (ready === undefined || !roundIsOpen(ready))) ||
    !answeredInChat(shown) ||
    // A spec that waits on the item is read there before its yes: here is neither that yes nor a Got it that would put the item away.
    actsWait(itemActsOf(ready)) ||
    // Everything written about an answer that is not said here: what it means, the question itself, and what happens after it.
    saysHeavy([
      ...choices.map(choice => choice.detail),
      ready === undefined ? undefined : itemPageOf(ready)?.need,
      // And what its coloured cards warn of (a risk, a price); what it is about and where it stands tells of the past.
      ...(ready === undefined ? [] : (itemPageOf(ready)?.overview ?? []))
        .filter(({ label }, at) => !['context', 'where'].includes(toneOf(label, at)))
        .map(card => card.text),
      ready?.agenda.rounds.at(-1)?.after,
    ]) ||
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
  const inBox = useInBox(at, { daemon, ferret, item: row.id, drawn: !hidden });
  // Words alone are an answer to what a ferret asks itself, in its own round; an older kind of question takes a press.
  const takes = !hidden && !inBox.forChat && ready !== undefined && takesWords(shown?.raisedBy, ready);
  const sendWords = useRef((): void => undefined);
  sendWords.current = () => {
    if (ready === undefined || giving.current) throw new Error('Your answer is on its way.');
    if (boxWords(chatBox(), true) === '' && boxHolds(chatBox(), true) === undefined)
      throw new Error('Write your answer first.');
    press(said => reply(ready, { type: 'words', text: said }, { said }));
  };
  useEffect(() => {
    if (!takes || itemAtBox === undefined) return undefined;
    itemAtBox({
      title,
      send: () => sendWords.current(),
      longer: { than: FORM_ANSWER_LIMIT, item: itemOnScreen(row, ready) },
    });
    return () => itemAtBox(undefined);
  }, [takes, title, itemAtBox, row, ready]);
  if (hidden) return null;
  return (
    <section aria-label="A question for you" className="fy-chat-answers" data-chat-answers={row.id} ref={at}>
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
          {inBox.holds === undefined ? null : (
            <p className="fy-chat-answers__goes" data-box-goes={inBox.holds} data-arrow-to={takes ? 'item' : 'chat'}>
              {!takes ? TO_CHAT : inBox.long ? LONG : GOES[inBox.holds]}
            </p>
          )}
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
  row,
  onOpen,
  onStand,
  itemAtBox,
}: {
  /** Tells the chat's box that its arrow answers this item; absent on a computer whose chat knows no such thing. */
  readonly itemAtBox?: ItemAtBox | undefined;
  readonly runtime: AgendaRuntime;
  readonly ferret: string;
  /** The one item that waits; `undefined` while there is none, or while it is not known to be the only one. */
  readonly row: AskRow | undefined;
  readonly onOpen: (row: AskRow) => void;
  readonly onStand: OnStand;
}) {
  const [busy, setBusy] = useState<AskRow>();
  const [refused, setRefused] = useState<Refused>();
  const item = busy ?? row;
  const onBusy = useCallback(
    (on: boolean): void => {
      setBusy(on ? item : undefined);
      // A new press: why the last one was not taken has been read.
      if (on) setRefused(undefined);
    },
    [item],
  );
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
      {item === undefined ? null : (
        <Answers
          ferret={ferret}
          itemAtBox={itemAtBox}
          key={item.id}
          onBusy={onBusy}
          onOpen={onOpen}
          onRefused={setRefused}
          onStand={onStand}
          row={item}
          runtime={runtime}
        />
      )}
    </>
  );
}
