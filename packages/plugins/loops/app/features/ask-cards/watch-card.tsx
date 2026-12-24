/**
 * THE WATCH CARD (`ask:loops`, key `loops.watch:<task>:<digest>`): a watch waits for the owner's approval. The card reads the
 * watch LIVE (`GET /v1/watches/:task`), never from the item's words, and shows the WHOLE of what would run: the command or
 * target wrapped and never cut with hidden characters made visible, the folder, how often, the time limit, until when, what
 * wakes it and who is woken. Approve sends the digest of the row that is SHOWN; Reject stops the watch.
 */
import { Button } from '@ferretry/app/ui';
import { endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useState } from 'react';
import {
  type LoopsAskCard,
  LoopsEndpoints,
  costSentence,
  MAX_WAKES_PER_DAY_LIMIT,
  WATCH_APPROVAL_ON_AGENDA,
  type WatchRow,
} from '../../../contract/index.ts';
import { SHOWN_COMMANDS } from '../../../contract/shown-commands.ts';
import { useLiveRead } from '../../hooks/use-live-read.ts';
import { pacific } from '../../views/pacific.ts';
import {
  everyWords,
  folderOf,
  holdsHiddenCharacters,
  limitWords,
  refusalWords,
  TARGET_LABEL,
  wakeLines,
} from '../../lib/ask-words.ts';
import './ask-cards.css';
import { VisibleText } from './visible-text.tsx';

type Client = Pick<PluginClient, 'call'>;
type WatchAsk = Extract<LoopsAskCard, { readonly kind: 'watch' }>;

/** What the card says once the watch is past waiting: the state, and no button. */
const SETTLED = {
  approved: 'Approved. The watch is running.',
  approvedUnreadable: 'Approved, but the folder cannot be read now: nothing runs until it can.',
  stopped: 'This watch was stopped. Nothing runs.',
  ended: 'This watch has ended. Nothing runs.',
} as const;

const settledOf = (row: WatchRow): keyof typeof SETTLED | undefined =>
  row.state === 'stopped'
    ? 'stopped'
    : row.state === 'ended'
      ? 'ended'
      : row.approval === 'approved'
        ? folderOf(row) === undefined
          ? 'approvedUnreadable'
          : 'approved'
        : undefined;

/** The limit he typed when it is a whole number from 1 up to the most there is; `undefined` otherwise (there is no silent fallback). */
const parseLimit = (typed: string): number | undefined => {
  const value = Number(typed);
  return /^[0-9]+$/u.test(typed.trim()) && value >= 1 && value <= MAX_WAKES_PER_DAY_LIMIT ? value : undefined;
};

function Fact({ label, children }: { readonly label: string; readonly children: ReactNode }): ReactNode {
  return (
    <div className="fy-ask-card__fact">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** The read failed: say so plainly and give the commands that do the same, never an empty card. */
function WatchUnreadable({ task, why }: { readonly task: string; readonly why: string }): ReactNode {
  return (
    <section
      aria-label="Watch approval"
      className="kt-panel fy-ask-card"
      data-ask-card="watch"
      data-watch-state="unreadable"
    >
      <h3 className="fy-ask-card__title">This watch could not be read</h3>
      <p className="fy-ask-card__refused" role="alert">
        {why}
      </p>
      <p className="fy-ask-card__line">To see it and approve it from a terminal, type:</p>
      <p className="fy-ask-card__line">
        <code>{SHOWN_COMMANDS.watchShow(task)}</code>
      </p>
      <p className="fy-ask-card__line">
        It prints a digest. Then type, with that digest in place of <code>{'<digest>'}</code>:
      </p>
      <p className="fy-ask-card__line">
        <code>{SHOWN_COMMANDS.watchApprove(task)}</code>
      </p>
      <p className="fy-ask-card__line">
        To refuse it, type: <code>{SHOWN_COMMANDS.watchStop(task)}</code>
      </p>
    </section>
  );
}

function WatchFacts({ row }: { readonly row: WatchRow }): ReactNode {
  const { spec } = row;
  const folder = folderOf(row);
  const until = spec.window === 'forever' ? undefined : spec.window.until;
  const wakes = wakeLines(spec);
  return (
    <dl className="fy-ask-card__facts">
      <Fact label="Started">{pacific(row.stats.startedAt)} Pacific</Fact>
      <Fact label="Folder">
        {folder === undefined ? 'Not readable: the lead’s folder cannot be read now.' : <VisibleText text={folder} />}
      </Fact>
      <Fact label="How often">{everyWords(spec.everySec)}</Fact>
      <Fact label="Time limit">Each check runs {limitWords(spec.probe.timeoutSec)}.</Fact>
      <Fact label="Until">{until === undefined ? 'No end: it runs until stopped.' : `${pacific(until)} Pacific`}</Fact>
      <Fact label="Wakes when">
        <ul className="fy-ask-card__list">
          {wakes.map(line => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </Fact>
      <Fact label="Woken (name written by the ferret)">
        <VisibleText text={spec.wake} />
      </Fact>
      <Fact label="Lead">
        <VisibleText text={row.lead} />
      </Fact>
    </dl>
  );
}

function WatchBody({
  client,
  card,
  row,
  reload,
  approvalOn,
}: {
  readonly client: Client;
  readonly card: WatchAsk;
  readonly row: WatchRow;
  readonly reload: () => void;
  /** Whether the card offers Approve and Reject at all (the switch of the agenda approval). */
  readonly approvalOn: boolean;
}): ReactNode {
  const [sending, setSending] = useState<'approve' | 'reject' | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [limit, setLimit] = useState(String(row.wakeLimit));
  const settled = settledOf(row);
  const proposed = parseLimit(limit);
  const { target, kind } = row.spec.probe;
  // No known folder means no known place for the command to run: the daemon refuses an approval then, so none is offered.
  const unreadableFolder = folderOf(row) === undefined;

  /** The act, then a fresh read: a refusal is shown in words and the row is read again, whatever happened. */
  const act = async (which: 'approve' | 'reject'): Promise<void> => {
    if (sending !== null) return;
    setSending(which);
    setRefusal(null);
    try {
      // The digest of the row that is SHOWN: a row read again with another digest is shown first, and only then pressed.
      // The routes' own answers are not parsed: an act that went through must never read as a refusal because a row looked new.
      if (which === 'approve')
        await client.call('POST /v1/watches/:task/approve', {
          params: { task: card.task },
          // The limit is always the one on screen, exactly: the cost line he read is the one he approves.
          body: { digest: row.digest, maxWakesPerDay: proposed ?? row.wakeLimit },
        });
      else
        await client.call('POST /v1/watches/:task/stop', {
          params: { task: card.task },
          // Reject names the start he SAW: a card out of date is refused, read again, and its new digest shown, not sent.
          body: { digest: row.digest },
        });
    } catch (failure) {
      setRefusal(refusalWords(failure));
    } finally {
      setSending(null);
      reload();
    }
  };

  return (
    <section
      aria-label="Watch approval"
      className="kt-panel fy-ask-card"
      data-ask-card="watch"
      data-digest={row.digest}
      data-watch-state={settled ?? 'waiting'}
    >
      <h3 className="fy-ask-card__title">
        {settled === undefined ? `Approve a watch on ${card.task}?` : `The watch on ${card.task}`}
      </h3>
      <p className="fy-ask-card__line">
        Once approved, it runs this on this machine every time it is due, with no further ask.
      </p>
      <p className="fy-ask-card__label">{TARGET_LABEL[kind]} (written by the ferret):</p>
      <pre className="fy-ask-card__command" data-watch-target="">
        <VisibleText text={target} />
      </pre>
      {holdsHiddenCharacters(target) ? (
        <p className="fy-ask-card__line" data-hidden-note="">
          Some characters in it cannot be seen. They are written out like <code>\u202e</code>.
        </p>
      ) : null}
      {proposed === undefined ? (
        <p className="fy-ask-card__refused" data-watch-limit-invalid="" role="alert">
          Enter a whole number of wakes a day, from 1 to {MAX_WAKES_PER_DAY_LIMIT}. Approve waits for it.
        </p>
      ) : (
        <p className="fy-ask-card__line" data-watch-cost="">
          {settled === undefined ? costSentence(row.spec, row.spec.wake, proposed, row.costPerWakeUsd) : row.sentence}
        </p>
      )}
      {row.notes.map(note => (
        <p className="fy-ask-card__line" data-watch-note="" key={note}>
          {note}
        </p>
      ))}
      {settled === undefined ? (
        <label className="fy-ask-card__line" data-watch-limit="">
          Most wakes a day{' '}
          <input
            aria-label="Most wakes a day"
            inputMode="numeric"
            max={MAX_WAKES_PER_DAY_LIMIT}
            min={1}
            onChange={event => setLimit(event.target.value)}
            type="number"
            value={limit}
          />
        </label>
      ) : null}
      <WatchFacts row={row} />
      {row.digest === card.digest ? null : (
        <p className="fy-ask-card__line" data-changed="" role="status">
          This watch changed after you were asked. What is shown is what it is now, and what Approve would approve.
        </p>
      )}
      {settled === undefined && !approvalOn ? (
        <p className="fy-ask-card__line" data-approval-off="">
          Approving a watch from the agenda is switched off for now. Only the owner approves it, by typing{' '}
          <code>{SHOWN_COMMANDS.watchApprove(card.task, row.digest)}</code> himself after reading it with{' '}
          <code>{SHOWN_COMMANDS.watchShow(card.task)}</code>. Nothing runs until then.
        </p>
      ) : settled === undefined ? (
        <div className="fy-ask-card__actions">
          {unreadableFolder ? null : (
            <Button
              busy={sending === 'approve'}
              busyLabel="Approving…"
              className="fy-ask-card__button"
              data-ask-approve=""
              disabled={sending !== null || proposed === undefined}
              onClick={() => void act('approve')}
              type="button"
              variant="primary"
            >
              Approve
            </Button>
          )}
          <Button
            busy={sending === 'reject'}
            busyLabel="Rejecting…"
            className="fy-ask-card__button"
            data-ask-reject=""
            disabled={sending !== null}
            onClick={() => void act('reject')}
            type="button"
          >
            Reject
          </Button>
          {unreadableFolder ? (
            <p className="fy-ask-card__line" data-no-approve="">
              There is no Approve here: the folder it would run in cannot be read, so nothing could be approved safely.
            </p>
          ) : null}
        </div>
      ) : (
        <>
          <p className="fy-ask-card__line" data-settled={settled} role="status">
            {SETTLED[settled]}
          </p>
          {settled === 'approvedUnreadable' && approvalOn ? (
            <div className="fy-ask-card__actions">
              <Button
                busy={sending === 'reject'}
                busyLabel="Rejecting…"
                className="fy-ask-card__button"
                data-ask-reject=""
                disabled={sending !== null}
                onClick={() => void act('reject')}
                type="button"
              >
                Reject
              </Button>
            </div>
          ) : null}
        </>
      )}
      {refusal === null ? null : (
        <p className="fy-ask-card__refused" data-refused="" role="alert">
          {refusal}
        </p>
      )}
    </section>
  );
}

export function WatchCard({
  client,
  card,
  approvalOn = WATCH_APPROVAL_ON_AGENDA,
}: {
  readonly client: Client;
  readonly card: WatchAsk;
  readonly approvalOn?: boolean;
}): ReactNode {
  const { state, reload } = useLiveRead(
    () => endpointsClient(LoopsEndpoints, client).watch({ params: { task: card.task }, quiet: true }),
    [client, card.task],
  );
  if (state.kind === 'reading')
    return (
      <p className="fy-ask-card__line" data-ask-card="watch" data-watch-state="reading" role="status">
        Reading the watch…
      </p>
    );
  if (state.kind === 'failed') return <WatchUnreadable task={card.task} why={state.why} />;
  return <WatchBody approvalOn={approvalOn} card={card} client={client} reload={reload} row={state.value} />;
}
