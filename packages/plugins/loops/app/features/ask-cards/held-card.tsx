/**
 * THE STOPPED-LOOP CARD (`ask:loops`, key `loops.held:<task>:g<generation>:<round>`): the rounds of a task stopped and the task
 * is held for the owner. The card reads the task LIVE from the Board and is current only while its `work.ownerHold.ask` is
 * the hold this item stands for. Three choices, each ONE call to the Board's `hold` route naming that hold: More rounds, New
 * spec, and Drop it (which asks for a second tap). While loops are switched off nobody could run more rounds, so the card says that instead. The card has no field of its own:
 * what stands in the message box of the item's page travels with the choice (`lib/held-box.ts`), leaves the box only after the machine said yes, and is never lost on a refusal.
 */
import { daemonOfClient, usePluginOff, viewerMoment } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { readTask, type WorkHoldChoice } from '@ferretry/plugin-board/contract';
import { type ReactNode, useEffect, useState } from 'react';
import type { LoopsAskCard } from '../../../contract/index.ts';
import { SHOWN_COMMANDS } from '../../../contract/shown-commands.ts';
import { useLiveRead } from '../../hooks/use-live-read.ts';
import { knownNotSent, refusalWords } from '../../lib/ask-words.ts';
import { emptyHeldBox, type HeldWhere, heldBoxOf, heldWordsOf } from '../../lib/held-box.ts';
import { HOLD_CHOICES, holdRequest } from '../../lib/hold-request.ts';
import './ask-cards.css';

type Client = Pick<PluginClient, 'call'>;
type HeldAsk = Extract<LoopsAskCard, { readonly kind: 'held' }>;

/** What the live task says about the hold. */
interface HeldTask {
  readonly title: string;
  /** The task's stage: a hold stays on a task that ended, so only `stalled` and `parked` still wait on the owner. */
  readonly stage: string;
  readonly hold: { readonly ask: string; readonly words: string; readonly since: string } | undefined;
}

const readHeld = async (client: Client, task: string): Promise<HeldTask> => {
  const { card } = readTask(
    await client.call('GET /v1/board/tasks/:taskId', { params: { taskId: task }, quiet: true }),
  );
  const hold = card.work.ownerHold;
  return {
    title: card.title,
    stage: card.work.stage,
    hold: hold === undefined ? undefined : { ask: hold.ask, words: hold.words, since: hold.since },
  };
};

/** Who writes the new spec after New spec: the task's owner, never a ferret that only holds the task. */
const newSpecWords = (task: string): string =>
  `The task is parked and waits for a new spec. Its owner writes it: type \`${SHOWN_COMMANDS.taskSupersede(task)}\` yourself, or its owner ferret does (a ferret that only holds the task may not).`;

const doneWords = (choice: WorkHoldChoice, task: string): string =>
  choice === 'more-rounds'
    ? 'Sent: more rounds. The lead starts the rounds again.'
    : choice === 'new-spec'
      ? `Sent: new spec. ${newSpecWords(task)}`
      : 'Sent: dropped. The task is closed.';

/**
 * What the last press came to. It lives in HeldCard, ABOVE the read, so a failed re-read never changes what is said about it:
 * `sent` = the daemon said yes, `refused` = it answered no (known not sent), `unknown` = no answer (not known either way).
 */
type PressOutcome =
  | { readonly kind: 'sent'; readonly choice: WorkHoldChoice }
  | { readonly kind: 'refused'; readonly why: string }
  | { readonly kind: 'unknown'; readonly why: string };

/** What he typed is still his when the card cannot be read or the hold moved: shown, so he can copy it to the lead. */
function KeptWords({ words, outcome }: { readonly words: string; readonly outcome: PressOutcome | null }): ReactNode {
  const label =
    outcome?.kind === 'sent'
      ? 'Your words (sent)'
      : outcome?.kind === 'unknown'
        ? 'Your words (we do not know if they arrived)'
        : 'Your words, not sent';
  return words.trim() === '' ? null : (
    <p className="fy-ask-card__line" data-kept-words="">
      {label}: {words}
    </p>
  );
}

/** The words the owner reads on a plain failure to read: and the commands that do the same from a terminal. */
function HeldUnreadable({
  task,
  why,
  words,
  outcome,
  reload,
}: {
  readonly task: string;
  readonly why: string;
  readonly words: string;
  readonly outcome: PressOutcome | null;
  readonly reload: () => void;
}): ReactNode {
  return (
    <section
      aria-label="Stopped loop"
      className="kt-panel fy-ask-card"
      data-ask-card="held"
      data-held-state="unreadable"
    >
      <h3 className="fy-ask-card__title">This stopped loop could not be read</h3>
      {outcome?.kind === 'sent' ? (
        <p className="fy-ask-card__line" data-press-result="sent" role="status">
          Sent. We could not read the task again to show the result.
        </p>
      ) : outcome?.kind === 'unknown' ? (
        <p className="fy-ask-card__refused" data-press-result="unknown" role="alert">
          We do not know if this arrived.
        </p>
      ) : outcome?.kind === 'refused' ? (
        <p className="fy-ask-card__refused" data-press-result="refused" data-refused="" role="alert">
          Not sent. {outcome.why}
        </p>
      ) : null}
      <p className="fy-ask-card__refused" role="alert">
        {outcome?.kind === 'sent' || outcome?.kind === 'unknown' ? `Reading the task again failed: ${why}` : why}
      </p>
      {outcome?.kind === 'sent' || outcome?.kind === 'unknown' ? (
        <div className="fy-ask-card__actions">
          <Button
            className="fy-ask-card__button"
            data-held-read-again=""
            onClick={reload}
            type="button"
            variant="secondary"
          >
            Read again
          </Button>
        </div>
      ) : null}
      <p className="fy-ask-card__line">To read it and answer from a terminal, type:</p>
      <p className="fy-ask-card__line">
        <code>{SHOWN_COMMANDS.roundShow(task)}</code>, then <code>{SHOWN_COMMANDS.taskStageWork(task)}</code> (more
        rounds) or <code>{SHOWN_COMMANDS.taskDrop(task)}</code> (drop it)
      </p>
      <KeptWords outcome={outcome} words={words} />
    </section>
  );
}

function HeldBody({
  client,
  card,
  read,
  reload,
  said,
  setSaid,
  where,
  outcome,
  setOutcome,
  loopsOff,
}: {
  readonly client: Client;
  readonly card: HeldAsk;
  readonly read: HeldTask;
  readonly reload: () => void;
  /** The words that went with the last press live in HeldCard, above the read, so a failed reload never takes them away. */
  readonly said: string;
  readonly setSaid: (words: string) => void;
  /** Whose message box the words come from. */
  readonly where: HeldWhere | undefined;
  /** What the last press came to: kept in HeldCard so a failed re-read cannot change what is said about it. */
  readonly outcome: PressOutcome | null;
  readonly setOutcome: (outcome: PressOutcome | null) => void;
  readonly loopsOff: boolean;
}): ReactNode {
  const [sending, setSending] = useState<WorkHoldChoice | null>(null);
  const [confirming, setConfirming] = useState(false);
  // The box is not ours: nothing tells when it changes, so the card looks at it again while it is drawn.
  const [, setLook] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setLook(look => look + 1), 500);
    return () => clearInterval(timer);
  }, []);
  const box = heldBoxOf(where);
  const inBox = heldWordsOf(box);
  const answered = outcome?.kind === 'sent' ? outcome.choice : null;
  const refusal = outcome?.kind === 'refused' ? outcome.why : null;
  const unknown = outcome?.kind === 'unknown';
  // The route's own rule: it acts only while the task is stalled or parked AND the hold is this item's.
  const choices = HOLD_CHOICES.filter(({ choice }) => !(loopsOff && choice === 'more-rounds'));
  const waiting = read.stage === 'stalled' || read.stage === 'parked';
  const current = waiting && read.hold?.ask === card.hold;

  const choose = async (choice: WorkHoldChoice): Promise<void> => {
    if (sending !== null) return;
    // Drop it is the one that cannot be taken back: the first tap only asks, the second sends.
    if (choice === 'drop' && !confirming) {
      setConfirming(true);
      return;
    }
    setConfirming(false);
    // Read again at the press itself: what stands in the box NOW is what goes. What it cannot carry stops the press, and nothing is taken out.
    const { words, holds } = heldWordsOf(heldBoxOf(where));
    if (holds !== undefined) {
      setOutcome({ kind: 'refused', why: holds });
      return;
    }
    setSending(choice);
    setOutcome(null);
    setSaid(words);
    try {
      await client.call('POST /v1/board/tasks/:taskId/hold', {
        params: { taskId: card.task },
        body: holdRequest(card.hold, choice, words),
      });
      setOutcome({ kind: 'sent', choice });
      emptyHeldBox(heldBoxOf(where), words);
    } catch (failure) {
      // The words stay in the box: they belong to the owner, not to the refusal.
      setOutcome({ kind: knownNotSent(failure) ? 'refused' : 'unknown', why: refusalWords(failure) });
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
          {doneWords(answered, card.task)}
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
          {waiting
            ? 'Already answered. Nothing is waiting on you here.'
            : `This stop is over: the task is ${read.stage}.`}
        </p>
        {read.stage === 'parked' ? (
          <p className="fy-ask-card__line" data-new-spec="">
            {newSpecWords(card.task)}
          </p>
        ) : null}
        {refusal === null ? null : (
          <p className="fy-ask-card__refused" data-refused="" role="alert">
            {refusal}
          </p>
        )}
        {unknown ? (
          <p className="fy-ask-card__line" data-press-result="unknown" role="alert">
            We do not know if this arrived.
          </p>
        ) : null}
        <KeptWords outcome={outcome} words={said} />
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
        {read.hold === undefined ? '' : `Since ${viewerMoment(read.hold.since)}. `}
        {loopsOff ? null : (
          <>
            Read the rounds with <code>{SHOWN_COMMANDS.roundShow(card.task)}</code>.
          </>
        )}
      </p>
      {loopsOff ? (
        <p className="fy-ask-card__line" data-loops-off="">
          Loops are off, so no more rounds can run. Turn them on in Settings, Plugins.
        </p>
      ) : null}
      {/* Said BEFORE the press: where the words come from, and what keeps them from going. */}
      {box === null ? (
        <p className="fy-ask-card__line" data-held-box="none">
          No message box is open here, so a choice goes without words.
        </p>
      ) : inBox.holds !== undefined && refusal !== inBox.holds ? (
        <p className="fy-ask-card__line" data-held-box="held" role="status">
          {inBox.holds}
        </p>
      ) : inBox.holds === undefined ? (
        <p className="fy-ask-card__line" data-held-box={inBox.words === '' ? 'empty' : 'words'}>
          {inBox.words === ''
            ? 'Words you type in the message box go with your choice.'
            : 'The words in the message box go with your choice.'}
        </p>
      ) : null}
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
          {choices.map(choice => (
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
        {choices.map(choice => (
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
      {unknown ? (
        <p className="fy-ask-card__line" data-press-result="unknown" role="alert">
          We do not know if this arrived.
        </p>
      ) : null}
    </section>
  );
}

export function HeldCard({
  client,
  card,
  where,
}: {
  readonly client: Client;
  readonly card: HeldAsk;
  /** Whose message box the words come from: absent where the item's page is not around the card. */
  readonly where?: HeldWhere | undefined;
}): ReactNode {
  const { state, reload } = useLiveRead(() => readHeld(client, card.task), [client, card.task]);
  const [said, setSaid] = useState('');
  const loopsOff = usePluginOff(daemonOfClient(client), 'rounds');
  // The result of the last press lives here, above the read: a failed re-read must not rewrite what happened to the write.
  const [outcome, setOutcome] = useState<PressOutcome | null>(null);
  if (state.kind === 'reading')
    return (
      <p className="fy-ask-card__line" data-ask-card="held" data-held-state="reading" role="status">
        Reading the stopped loop…
      </p>
    );
  if (state.kind === 'failed')
    return <HeldUnreadable outcome={outcome} reload={reload} task={card.task} why={state.why} words={said} />;
  return (
    <HeldBody
      card={card}
      client={client}
      loopsOff={loopsOff}
      outcome={outcome}
      read={state.value}
      reload={reload}
      said={said}
      setOutcome={setOutcome}
      setSaid={setSaid}
      where={where}
    />
  );
}
