/**
 * THE ITEM THIS CHAT'S MESSAGE BOX IS ABOUT ("Open in chat", `lib/chat-subject.ts`), in one line over the box: its name, which opens the item, and an X, which
 * takes it off. What is sent while it stands there goes to the ferret with the item, by the same doors as on the item's own page; then the line goes, for the ferret
 * has it. An item that is over is told as a message about it.
 *
 * It ANSWERS the item only where the words are surely its answer: begun under the question that stands there now (`lib/words-answer.ts`). The question is not to be seen
 * here, so words begun before it changed, or before this item was the subject, press nothing: the ferret reads them with the item, whose buttons stay.
 */
import { MORE_LIMIT } from '@ferretry/core-asks/contract/v2';
import { plainWords } from '@ferretry/std';
import { MessageSquareQuote, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { AskRow } from '../../../contract/index.ts';
import { useAsk } from '../../hooks/use-ask.ts';
import { useBegunUnder } from '../../hooks/use-begun-under.ts';
import { useGiveAnswer } from '../../hooks/use-give-answer.ts';
import { forgetKept, peekKept } from '../../hooks/use-kept.ts';
import { useMayAnswer } from '../../hooks/use-may-answer.ts';
import { onwardTo } from '../../hooks/use-next-item.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { answerWordsKey, inLines } from '../../lib/ask-answers.ts';
import { plainTitle } from '../../lib/ask-view.ts';
import { boxHolds, boxWords, emptyBoxOf, tooLong } from '../../lib/box-words.ts';
import { chatSubject } from '../../lib/chat-subject.ts';
import { itemActsOf } from '../../lib/item-acts.ts';
import { itemRequestsOf, yesWaits } from '../../lib/item-requests.ts';
import { asReadHere, itemOnScreen } from '../../lib/reply-item.ts';
import { ferretReads } from '../../lib/with-ferret.ts';
import { askedNow, wordsMayAnswer } from '../../lib/words-answer.ts';
import { composerQuoteTarget, daemonFerretScope, usePageCovered } from '../../shell.ts';
import { useAgendaRound } from './agenda-round.tsx';
import type { ItemAtBox } from './chat-answers.tsx';

export function ChatSubject({
  runtime,
  ferret,
  row,
  onOpen,
  itemAtBox,
}: {
  readonly runtime: AgendaRuntime;
  readonly ferret: string;
  readonly row: AskRow;
  readonly onOpen: (row: AskRow) => void;
  readonly itemAtBox: ItemAtBox | undefined;
}) {
  const daemon = runtime.connection.daemonId;
  const { read, reload } = useAsk(runtime, row.id);
  const shown = read.kind === 'ready' ? read.ask : undefined;
  const agenda = row.type === 'agenda';
  const [turn, setTurn] = useState(0);
  const round = useAgendaRound(runtime, row.id, agenda, `${turn}:${shown?.version ?? 0}`);
  const ready = agenda && round.kind === 'ready' ? round.round : undefined;
  const mayAnswer = useMayAnswer();
  const wordsKey = answerWordsKey(daemon, row.id);
  const chatBox = () => composerQuoteTarget(daemonFerretScope({ daemonId: daemon }, ferret));
  const { phase, giving, reply, write } = useGiveAnswer({
    runtime,
    id: row.id,
    subject: shown,
    roundEtag: ready?.state === 'open' ? ready.etag : undefined,
    leaving: () => onwardTo(undefined, () => chatSubject.drop(row.id)),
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
        box.replaceDraft(inLines(kept, box.draft().trim()), { focus: false });
        forgetKept(runtime.store, wordsKey);
      },
    },
  });
  const title = plainTitle(shown?.title ?? row.title);
  const acts = itemActsOf(ready);
  const begunUnder = useBegunUnder(askedNow(title, shown, ready));
  const reading = read.kind === 'reading' || (agenda && round.kind === 'reading');
  /** Words typed here reach the ferret by the item's own door: as its answer where they are one, else with the item, whose buttons stay. */
  const byItem =
    reading ||
    (shown !== undefined &&
      shown.state === 'open' &&
      mayAnswer &&
      (!agenda || ready !== undefined) &&
      ferretReads(shown));
  const send = useRef((): void => undefined);
  send.current = () => {
    if (giving.current) throw new Error('Your answer is on its way.');
    // Never as a plain message meanwhile: it would go without the item, and the line over the box would stay.
    if (shown === undefined || reading) throw new Error('Still reading what is asked. Try again in a moment.');
    const box = chatBox();
    const said = boxWords(box, true);
    const held = boxHolds(box) ?? tooLong(said, MORE_LIMIT) ?? (said === '' ? 'Write something first.' : undefined);
    if (held !== undefined) throw new Error(held);
    if (
      wordsMayAnswer(title, shown, ready) &&
      begunUnder(box?.begunAt?.()) &&
      tooLong(said) === undefined &&
      !yesWaits(acts, itemRequestsOf(ready, acts))
    )
      void reply(ready, { type: 'words', text: said }, { said });
    else void write(asReadHere(ferret, shown, ready), { said });
  };
  // Told by its content, never by its identity: the chat draws anew with every line of the ferret.
  const about = JSON.stringify(itemOnScreen(shown ?? row, ready));
  useEffect(() => {
    if (itemAtBox === undefined) return undefined;
    itemAtBox({
      title,
      // Its answers do not stand here, so nothing is said of an "instead".
      says: 'Write about this item',
      about: [{ item: JSON.parse(about) }],
      ...(byItem ? { answer: { send: () => send.current(), takes: words => words.length <= MORE_LIMIT } } : {}),
    });
    return () => itemAtBox(undefined);
  }, [title, about, byItem, itemAtBox]);
  return (
    <section aria-label="What you write about" className="fy-chat-answers" data-chat-subject={row.id}>
      <div className="fy-chat-answers__head">
        <button
          className="fy-chat-answers__ask"
          data-chat-subject-open=""
          onClick={event => {
            // Safari does not focus a pressed button; the item gives the focus back to whatever had it.
            event.currentTarget.focus();
            onOpen(row);
          }}
          type="button"
        >
          <MessageSquareQuote aria-hidden="true" size={16} />
          <span className="fy-chat-answers__title">{plainWords(title)}</span>
          <span className="sr-only">, open it</span>
        </button>
        <button
          aria-label="Write without this item"
          className="fy-chat-answers__away"
          data-chat-subject-away=""
          onClick={() => chatSubject.drop(row.id)}
          type="button"
        >
          <X aria-hidden="true" size={16} />
        </button>
      </div>
      {phase.kind === 'refused' ? (
        <p className="fy-chat-answers__refused" role="alert">
          <span>{phase.message}</span>
        </p>
      ) : null}
    </section>
  );
}
