/**
 * THE STOPPED-LOOP CARD (`ask:loops`, key `loops.held:<task>:g<generation>:<round>`): the rounds of a task stopped and the task
 * is held for the owner. The card reads the task LIVE from the Board and is current only while its `work.ownerHold.ask` is
 * the hold this item stands for. Three choices, each ONE call to the Board's `hold` route naming that hold: More rounds, New
 * spec, and Drop it (which asks for a second tap). The words he types travel with the choice and are never lost on a refusal.
 */
import { Button } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { readTask, type WorkHoldChoice } from '@ferretry/plugin-board/contract';
import { type ReactNode, useState } from 'react';
import type { LoopsAskCard } from '../../../contract/index.ts';
import { useLiveRead } from '../../hooks/use-live-read.ts';
import { refusalWords } from '../../lib/ask-words.ts';
import { HOLD_CHOICES, holdRequest, MAX_HOLD_WORDS } from '../../lib/hold-request.ts';
import { pacific } from '../../views/pacific.ts';
import './ask-cards.css';

type Client = Pick<PluginClient, 'call'>;
type HeldAsk = Extract<LoopsAskCard, { readonly kind: 'held' }>;

/** What the live task says about the hold. */
interface HeldTask {
  readonly title: string;
  readonly hold: { readonly ask: string; readonly words: string; readonly since: string } | undefined;
}

const readHeld = async (client: Client, task: string): Promise<HeldTask> => {
  const { card } = readTask(
    await client.call('GET /v1/board/tasks/:taskId', { params: { taskId: task }, quiet: true }),
  );
  const hold = card.work.ownerHold;
  return {
    title: card.title,
    hold: hold === undefined ? undefined : { ask: hold.ask, words: hold.words, since: hold.since },
  };
};

const DONE: Readonly<Record<WorkHoldChoice, string>> = {
  'more-rounds': 'Sent: more rounds. The lead runs `fy round start` to begin them.',
  'new-spec': 'Sent: new spec. The task is parked; the lead writes the new spec with `fy task supersede`.',
  drop: 'Sent: dropped. The task is closed.',
};

/** What he typed is still his when the card cannot be read or the hold moved: shown, so he can copy it to the lead. */
function KeptWords({ words }: { readonly words: string }): ReactNode {
  return words.trim() === '' ? null : (
    <p className="fy-ask-card__line" data-kept-words="">
      Your words, not sent: {words}
    </p>
  );
}

/** The words the owner reads on a plain failure to read: and the commands that do the same from a terminal. */
function HeldUnreadable({
  task,
  why,
  words,
}: {
  readonly task: string;
  readonly why: string;
  readonly words: string;
}): ReactNode {
  return (
    <section
      aria-label="Stopped loop"
      className="kt-panel fy-ask-card"
      data-ask-card="held"
      data-held-state="unreadable"
    >
      <h3 className="fy-ask-card__title">This stopped loop could not be read</h3>
      <p className="fy-ask-card__line" role="alert">
        {why}
      </p>
      <p className="fy-ask-card__line">To read it and answer from a terminal, type:</p>
      <p className="fy-ask-card__line">
        <code>fy round show {task}</code>, then <code>fy task stage {task} work</code> (more rounds) or{' '}
        <code>fy task drop {task} --reason "&lt;why&gt;"</code> (drop it)
      </p>
      <KeptWords words={words} />
    </section>
  );
}

function HeldBody({
  client,
  card,
  read,
  reload,
  words,
  setWords,
}: {
  readonly client: Client;
  readonly card: HeldAsk;
  readonly read: HeldTask;
  readonly reload: () => void;
  /** His words live in HeldCard, above the read, so a failed reload never takes them away. */
  readonly words: string;
  readonly setWords: (words: string) => void;
}): ReactNode {
  const [sending, setSending] = useState<WorkHoldChoice | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [answered, setAnswered] = useState<WorkHoldChoice | null>(null);
  const current = read.hold?.ask === card.hold;

  const choose = async (choice: WorkHoldChoice): Promise<void> => {
    if (sending !== null) return;
    // Drop it is the one that cannot be taken back: the first tap only asks, the second sends.
    if (choice === 'drop' && !confirming) {
      setConfirming(true);
      return;
    }
    setConfirming(false);
    setSending(choice);
    setRefusal(null);
    try {
      await client.call('POST /v1/board/tasks/:taskId/hold', {
        params: { taskId: card.task },
        body: holdRequest(card.hold, choice, words),
      });
      setAnswered(choice);
    } catch (failure) {
      // The words stay in the field: they belong to the owner, not to the refusal.
      setRefusal(refusalWords(failure));
    } finally {
      setSending(null);
      reload();
    }
  };

  const head = (
    <>
      <h3 className="fy-ask-card__title">
        {card.task} stopped after round {card.round}
      </h3>
      {read.title === '' ? null : (
        <p className="fy-ask-card__line" data-task-title="">
          Task title (written by its author): {read.title}
        </p>
      )}
    </>
  );

  if (answered !== null)
    return (
      <section
        aria-label="Stopped loop"
        className="kt-panel fy-ask-card"
        data-ask-card="held"
        data-held-state="answered"
        data-answered={answered}
      >
        {head}
        <p className="fy-ask-card__line" role="status">
          {DONE[answered]}
        </p>
      </section>
    );
  if (!current)
    return (
      <section
        aria-label="Stopped loop"
        className="kt-panel fy-ask-card"
        data-ask-card="held"
        data-held-state="answered"
      >
        {head}
        <p className="fy-ask-card__line" role="status">
          Already answered. Nothing is waiting on you here.
        </p>
        {refusal === null ? null : (
          <p className="fy-ask-card__refused" data-refused="" role="alert">
            {refusal}
          </p>
        )}
        <KeptWords words={words} />
      </section>
    );

  return (
    <section aria-label="Stopped loop" className="kt-panel fy-ask-card" data-ask-card="held" data-held-state="waiting">
      {head}
      <p className="fy-ask-card__label">Why it stopped</p>
      <p className="fy-ask-card__line" data-hold-words="">
        {read.hold?.words}
      </p>
      <p className="fy-ask-card__line">
        {read.hold === undefined ? '' : `Since ${pacific(read.hold.since)} Pacific. `}Read the rounds with{' '}
        <code>fy round show {card.task}</code>.
      </p>
      <label className="fy-ask-card__label" htmlFor={`held-words-${card.task}`}>
        Your words (optional)
      </label>
      <textarea
        className="fy-ask-card__words"
        data-held-words=""
        disabled={sending !== null}
        id={`held-words-${card.task}`}
        maxLength={MAX_HOLD_WORDS}
        onChange={event => setWords(event.target.value)}
        rows={3}
        value={words}
      />
      {confirming ? (
        <div className="fy-ask-card__confirm" data-confirm-drop="">
          <p className="fy-ask-card__line">Drop {card.task} for good? This closes the task.</p>
          <div className="fy-ask-card__actions">
            <Button
              className="fy-ask-card__button"
              data-held-choice="drop-confirm"
              disabled={sending !== null}
              onClick={() => void choose('drop')}
              type="button"
              variant="destructive"
            >
              Yes, drop it
            </Button>
            <Button className="fy-ask-card__button" onClick={() => setConfirming(false)} type="button" variant="quiet">
              Keep it
            </Button>
          </div>
        </div>
      ) : (
        <div className="fy-ask-card__actions">
          {HOLD_CHOICES.map(choice => (
            <Button
              busy={sending === choice.choice}
              busyLabel="Sending…"
              className="fy-ask-card__button"
              data-held-choice={choice.choice}
              disabled={sending !== null}
              key={choice.choice}
              onClick={() => void choose(choice.choice)}
              type="button"
              variant={
                choice.choice === 'more-rounds'
                  ? 'primary'
                  : choice.choice === 'drop'
                    ? 'destructive-quiet'
                    : 'secondary'
              }
            >
              {choice.label}
            </Button>
          ))}
        </div>
      )}
      <ul className="fy-ask-card__list fy-ask-card__meanings">
        {HOLD_CHOICES.map(choice => (
          <li key={choice.choice}>
            <strong>{choice.label}</strong> {choice.means}
          </li>
        ))}
      </ul>
      {refusal === null ? null : (
        <p className="fy-ask-card__refused" data-refused="" role="alert">
          {refusal}
        </p>
      )}
    </section>
  );
}

export function HeldCard({ client, card }: { readonly client: Client; readonly card: HeldAsk }): ReactNode {
  const { state, reload } = useLiveRead(() => readHeld(client, card.task), [client, card.task]);
  const [words, setWords] = useState('');
  if (state.kind === 'reading')
    return (
      <p className="fy-ask-card__line" data-ask-card="held" data-held-state="reading" role="status">
        Reading the stopped loop…
      </p>
    );
  if (state.kind === 'failed') return <HeldUnreadable task={card.task} why={state.why} words={words} />;
  return <HeldBody card={card} client={client} read={state.value} reload={reload} setWords={setWords} words={words} />;
}
