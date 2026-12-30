/**
 * THE WATCH CARD (`ask:loops`, key `loops.watch:<task>:<digest>`): a watch waits for the owner's approval. The card reads the
 * watch LIVE (`GET /v1/watches/:task`), never from the item's words, and shows the WHOLE of what would run: the command or
 * target wrapped and never cut with hidden characters made visible, the folder, how often, the time limit, until when, what
 * wakes it and who is woken. Approve sends the digest of the row that is SHOWN; Not needed stops the watch. When another command stands there
 * after a read, nothing can be pressed under what was read: the new one is drawn, with its buttons, only after a press asks for it.
 *
 * It is a REQUEST: the Requests window, a chat, a list and the ferret's own item draw this same card (the Agenda's kind of card hands it over). There the
 * place says the title and draws the frame, the two answers stand where the place keeps its answers (`RequestButtons`), and a watch that changed while it
 * stood there is never drawn in place of the one that was read: it is asked about by a question of its own.
 */
import { RequestButtons, useGuardedHere, useStillReading, viewerMoment } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect, useState } from 'react';
import { type LoopsAskCard, WatchEndpoints, type WatchRow } from '../../../contract/index.ts';
import { SHOWN_COMMANDS } from '../../../contract/shown-commands.ts';
import { useLiveRead } from '../../hooks/use-live-read.ts';
import {
  everyWords,
  folderOf,
  holdsHiddenCharacters,
  limitWords,
  LOOK_FIRST,
  messageWords,
  refusalWords,
  TARGET_LABEL,
  wakeLines,
} from '../../lib/ask-words.ts';
import './ask-cards.css';
import { VisibleText } from './visible-text.tsx';

type Client = Pick<PluginClient, 'call'>;
type WatchAsk = Extract<LoopsAskCard, { readonly kind: 'watch' }>;

/** How often an open card reads a watch that waits. */
const WAITING_WATCH_REFRESH_MS = 10_000;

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

/** In a request the place draws the frame, and says the title. */
const frameOf = (inRequest: boolean): string => [inRequest ? 'fy-ask-card--bare' : 'kt-panel', 'fy-ask-card'].join(' ');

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
  const inRequest = useGuardedHere();
  return (
    <section
      aria-label="Watch approval"
      className={frameOf(inRequest)}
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

/** A command and a file mean nothing without the folder they are looked for in: it stands under them. An address needs none. */
const runsInFolder = (row: WatchRow): boolean => row.spec.probe.kind === 'command' || row.spec.probe.kind === 'file';

function Folder({ row }: { readonly row: WatchRow }): ReactNode {
  const folder = folderOf(row);
  return folder === undefined ? 'Not readable: the lead’s folder cannot be read now.' : <VisibleText text={folder} />;
}

function WatchFacts({ row }: { readonly row: WatchRow }): ReactNode {
  const { spec } = row;
  const until = spec.window === 'forever' ? undefined : spec.window.until;
  const wakes = wakeLines(spec);
  const messages = messageWords(row);
  return (
    <>
      <dl className="fy-ask-card__facts">
        <Fact label="How often">{everyWords(spec.everySec)}</Fact>
        <Fact label="Speaks when">
          <ul className="fy-ask-card__list">
            {wakes.map(line => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </Fact>
        <Fact label="Until">{until === undefined ? 'No end: it runs until stopped.' : viewerMoment(until)}</Fact>
        {messages === undefined ? null : <Fact label="Messages">{messages}</Fact>}
      </dl>
      <details className="fy-ask-card__more" data-watch-more="">
        <summary>More about this watch</summary>
        <dl className="fy-ask-card__facts">
          {runsInFolder(row) ? null : (
            <Fact label="Folder">
              <Folder row={row} />
            </Fact>
          )}
          <Fact label="Time limit">Each check runs {limitWords(spec.probe.timeoutSec)}.</Fact>
          <Fact label="Started">{viewerMoment(row.stats.startedAt)}</Fact>
          <Fact label="Woken (name written by the ferret)">
            <VisibleText text={spec.wake} />
          </Fact>
          {spec.wake.replace(/^:/u, '') === row.lead ? null : (
            <Fact label="Lead">
              <VisibleText text={row.lead} />
            </Fact>
          )}
        </dl>
      </details>
    </>
  );
}

function WatchBody({
  client,
  card,
  name,
  row,
  reload,
  changed,
  showNew,
  refusal,
  setRefusal,
  onAnswered,
}: {
  readonly client: Client;
  readonly card: WatchAsk;
  /** "the watch “<title of its task>”", or "this watch". */
  readonly name: string;
  readonly row: WatchRow;
  readonly reload: () => void;
  /** The watch is another one now than the row drawn here: nothing of it may be pressed. */
  readonly changed: boolean;
  readonly showNew: () => void;
  readonly refusal: string | null;
  readonly setRefusal: (refusal: string | null) => void;
  readonly onAnswered: (() => void) | undefined;
}): ReactNode {
  const inRequest = useGuardedHere();
  const [sending, setSending] = useState<'approve' | 'reject' | null>(null);
  const settled = settledOf(row);
  const { target, kind } = row.spec.probe;
  const waiting = settled === undefined;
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
          body: { digest: row.digest },
        });
      else
        await client.call('POST /v1/watches/:task/stop', {
          params: { task: card.task },
          // Not needed names the start that was SEEN: a card out of date is refused, read again, and its new digest shown, not sent.
          body: { digest: row.digest },
        });
      // The place that draws the request is told only of an act that went through.
      onAnswered?.();
    } catch (failure) {
      setRefusal(refusalWords(failure));
    } finally {
      setSending(null);
      reload();
    }
  };

  const refused =
    refusal === null ? null : (
      <p className="fy-ask-card__refused" data-refused="" role="alert">
        {refusal}
      </p>
    );
  const answers = !changed && waiting;

  return (
    <section
      aria-label="Watch approval"
      className={frameOf(inRequest)}
      data-ask-card="watch"
      data-digest={row.digest}
      data-watch-state={settled ?? 'waiting'}
    >
      {inRequest ? null : (
        <h3 className="fy-ask-card__title">
          <VisibleText text={waiting ? `Approve ${name}` : `T${name.slice(1)}`} />
        </h3>
      )}
      <p className="fy-ask-card__line">
        {kind === 'github'
          ? 'Once approved, it reads this on GitHub through your account every time it is due, with no further ask.'
          : 'Once approved, it runs this on this machine every time it is due, with no further ask.'}
      </p>
      <p className="fy-ask-card__label">{TARGET_LABEL[kind]} (written by the ferret):</p>
      <pre className="fy-ask-card__command" data-watch-target="">
        <VisibleText text={target} />
      </pre>
      {runsInFolder(row) ? (
        <p className="fy-ask-card__line fy-ask-card__folder" data-watch-folder="">
          In folder: <Folder row={row} />
        </p>
      ) : null}
      {holdsHiddenCharacters(target) ? (
        <p className="fy-ask-card__line" data-hidden-note="">
          Some characters in it cannot be seen. They are written out like <code>\u202e</code>.
        </p>
      ) : null}
      <WatchFacts row={row} />
      {changed && inRequest ? (
        // The question is about the watch that was read. Another one drawn in its place would stand under answers whose card counts as seen already.
        <p className="fy-ask-card__line" data-changed-now="" role="status">
          This watch changed. What is shown is the old one, and nothing of it can be approved. If the new one needs your
          yes, you are asked again.
        </p>
      ) : changed ? (
        <div className="fy-ask-card__actions">
          <p className="fy-ask-card__line" data-changed-now="" role="status">
            This watch changed. What is shown is the old one, and nothing of it can be approved.
          </p>
          <Button className="fy-ask-card__button" data-show-new="" onClick={showNew} type="button" variant="primary">
            Show the new one
          </Button>
        </div>
      ) : row.digest === card.digest ? null : (
        <p className="fy-ask-card__line" data-changed="" role="status">
          This watch changed after you were asked. What is shown is what it is now, and what Approve would approve.
        </p>
      )}
      {changed ? null : waiting ? (
        <>
          <p className="fy-ask-card__line" data-look-first="">
            {LOOK_FIRST[kind]}
          </p>
          {unreadableFolder ? (
            <p className="fy-ask-card__line" data-no-approve="">
              There is no Approve here: the folder it would run in cannot be read, so nothing could be approved safely.
            </p>
          ) : null}
          <RequestButtons says={refused}>
            {look => (
              <div className="fy-ask-card__actions">
                {look}
                {unreadableFolder || look !== undefined ? null : (
                  <Button
                    busy={sending === 'approve'}
                    busyLabel="Approving…"
                    className="fy-ask-card__button"
                    data-ask-approve=""
                    disabled={sending !== null}
                    onClick={() => void act('approve')}
                    type="button"
                    variant="primary"
                  >
                    Approve
                  </Button>
                )}
                <Button
                  busy={sending === 'reject'}
                  busyLabel="Stopping…"
                  className="fy-ask-card__button"
                  data-ask-reject=""
                  data-request-at-once=""
                  disabled={sending !== null}
                  onClick={() => void act('reject')}
                  type="button"
                >
                  Not needed
                </Button>
              </div>
            )}
          </RequestButtons>
        </>
      ) : (
        <>
          <p className="fy-ask-card__line" data-settled={settled} role="status">
            {SETTLED[settled]}
          </p>
          {settled === 'approvedUnreadable' ? (
            <div className="fy-ask-card__actions">
              <Button
                busy={sending === 'reject'}
                busyLabel="Stopping…"
                className="fy-ask-card__button"
                data-ask-reject=""
                disabled={sending !== null}
                onClick={() => void act('reject')}
                type="button"
              >
                Not needed
              </Button>
            </div>
          ) : null}
        </>
      )}
      {answers ? null : refused}
    </section>
  );
}

export function WatchCard({
  client,
  card,
  name,
  onAnswered,
}: {
  readonly client: Client;
  readonly card: WatchAsk;
  readonly name: string;
  /** The act went through: the place that draws the request lets it go. */
  readonly onAnswered?: (() => void) | undefined;
}): ReactNode {
  const { state, reload } = useLiveRead(
    () => endpointsClient(WatchEndpoints, client).watch({ params: { task: card.task }, quiet: true }),
    [client, card.task],
  );
  // The row the owner reads. A later read replaces it by itself only while it is the same watch (its digest).
  const [read, setRead] = useState<WatchRow | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const live = state.kind === 'ready' ? state.value : null;
  const same = live !== null && (read === null || read.digest === live.digest);
  const drawn = same ? live : read;
  // Until the watch stands here nobody has seen what a yes allows, however short the card is.
  useStillReading(state.kind === 'reading');
  useEffect(() => {
    if (same) setRead(live);
  }, [same, live]);
  // Another command may take its place while the card is open: a watch that waits is read again, so that its Approve goes by itself.
  const waits = live === null || settledOf(live) === undefined;
  useEffect(() => {
    if (!waits) return;
    const timer = setInterval(reload, WAITING_WATCH_REFRESH_MS);
    globalThis.addEventListener?.('focus', reload);
    return () => {
      clearInterval(timer);
      globalThis.removeEventListener?.('focus', reload);
    };
  }, [waits, reload]);
  if (state.kind === 'reading')
    return (
      <p className="fy-ask-card__line" data-ask-card="watch" data-watch-state="reading" role="status">
        Reading the watch…
      </p>
    );
  if (state.kind === 'failed') return <WatchUnreadable task={card.task} why={state.why} />;
  return (
    <WatchBody
      card={card}
      name={name}
      onAnswered={onAnswered}
      changed={!same}
      client={client}
      refusal={refusal}
      reload={reload}
      row={drawn ?? state.value}
      setRefusal={setRefusal}
      showNew={() => {
        setRefusal(null);
        setRead(live);
      }}
    />
  );
}
