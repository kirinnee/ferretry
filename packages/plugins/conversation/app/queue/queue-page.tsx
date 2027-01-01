// THE QUEUE TAB: one ferret's `ferret.side` `queue` panel, and the shared All-queues page view.
//
// Reads `GET /v1/ferrets/:ferretId/queue` plus this device's outbox, and draws one row per message with the sentence
// for why it waits. Edit and cancel go through the same `queueActions` the chat bubble uses: the outbox first (local),
// the daemon's PATCH/DELETE after. A message nothing proves arrived offers the chat's "Send again", behind its warning.

import type { ReactNode } from 'react';
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { absoluteTime, clockOfInstant } from '@ferretry/app';
import { Button, Loading, useBusyAction } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useConversationClient, useConversationDaemon } from '../client.ts';
import type { SendOutbox } from '../composer/send-outbox.ts';
import { useSendOutbox } from '../composer/send-outbox-wiring.ts';
import { RESEND_RISK_COPY } from '../chat/ledger-message.tsx';
import { HandoffFiles, type HandoffFileSource, LocalPictures } from '../chat/handoff-message.tsx';
import { editOf, type OwnMessageFiles, readOwnMessageFiles } from '../chat/own-message-files.ts';
import { daemonConnection } from '../composer/seam.ts';
import { replyLineOf } from '../../contract/reply-line.ts';
import { NOT_SURE_SENT } from '../../contract/send-words.ts';
import {
  DUE_NOW_COPY,
  ferretRows,
  fromLabel,
  groupNextSend,
  isWaitingRow,
  matchingRows,
  needsClamp,
  nextRowId,
  queueSections,
  type QueueSections,
  queuedAgo,
  type QueueGroup,
  type QueueRow,
  type RowSend,
  rowSend,
  searchTerm,
  TURN_ENDS_COPY,
  waitingCountLine,
  waitingCount,
  withOpenRows,
} from './queue-view.ts';
import {
  type QueueHistory,
  type QueuePageRead,
  queueActions,
  readFerretQueuePage,
  refreshQueueHistory,
} from './send-queue.ts';
import { isTooLate, savingLate, wordsToBox } from './late-edit.ts';
import { useOpenRows } from './open-rows.ts';
import { QueueProse } from './queue-prose.tsx';
import { QueueNoMatch, QueueSearch, QueueSearchStatus } from './queue-search.tsx';
import './queue-page.css';

/** Where a message is, in words; a queued one is on the machine's queue, which is what this page is. */
const STATE_LABEL: Readonly<Record<QueueRow['state'], string>> = {
  saved: 'On this device',
  queued: '',
  typing: 'Typing',
  delivered: 'Typed',
  read: 'Read',
  unconfirmed: NOT_SURE_SENT,
  cancelled: 'Cancelled',
  failed: 'Failed',
};

const STATE_TICKS: Readonly<Record<QueueRow['state'], number>> = {
  saved: 1,
  queued: 2,
  typing: 2,
  delivered: 3,
  unconfirmed: 3,
  read: 4,
  cancelled: 0,
  failed: 0,
};

/** "On this device · waiting for connection"; a message on the machine's queue says only why it waits. */
const statusLine = (row: QueueRow): string =>
  STATE_LABEL[row.state] === '' ? row.why : `${STATE_LABEL[row.state]} · ${row.why}`;

/** "sends by 11:20" / "due now" / "when its turn ends", on the reader's clock. */
const sendCopy = (send: RowSend, lead: string): string => {
  if ('due' in send) return DUE_NOW_COPY;
  if ('turn' in send) return TURN_ENDS_COPY;
  const clock = clockOfInstant(send.at);
  return clock === undefined ? TURN_ENDS_COPY : `${lead} ${clock.short}`;
};

/** The machine-readable twin of the copy: `due`, `turn`, or the hold's instant. */
const sendKey = (send: RowSend): string => ('due' in send ? 'due' : 'turn' in send ? 'turn' : send.at);

export interface QueueRowHandlers {
  /** `text` is the whole message; `words` are the person's own in it, when they changed them. */
  readonly edit: (row: QueueRow, text: string, words?: string) => Promise<void>;
  readonly cancel: (row: QueueRow) => Promise<void>;
  /** Told while a row's editor is open or it has something to say, so the page keeps it (`open-rows.ts`). */
  readonly hold?: (row: QueueRow, open: boolean) => void;
  /** Sends a message nothing proves arrived once more, after its warning; only the All-queues page lists such a message. */
  readonly sendAgain?: (row: QueueRow) => Promise<void>;
}

/** "Send again" on a message nothing proves arrived: the warning first, and nothing is sent until its own button is pressed. */
function QueueResend({
  onSend,
  pending,
  spinner,
}: {
  readonly onSend: () => Promise<void>;
  readonly pending: boolean;
  readonly spinner: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const keep = useRef<HTMLButtonElement | null>(null);
  // The warning is a new place to be, so focus goes to its safe button: a stray Enter sends nothing.
  useEffect(() => {
    if (asking) keep.current?.focus();
  }, [asking]);
  if (!asking)
    return (
      <div className="fy-queue-actions">
        <button className="fy-queue-action" data-queue-resend="" onClick={() => setAsking(true)} type="button">
          Send again
        </button>
      </div>
    );
  return (
    <div data-queue-resend-confirm="">
      <p className="fy-queue-note">{RESEND_RISK_COPY}</p>
      <div className="fy-queue-actions">
        <Button
          aria-busy={pending ? true : undefined}
          busy={spinner}
          busyLabel="Sending…"
          className="kt-btn"
          data-variant="danger"
          disabled={pending}
          onClick={() => void onSend()}
          type="button"
        >
          Send again anyway
        </Button>
        <button className="kt-btn" disabled={pending} onClick={() => setAsking(false)} ref={keep} type="button">
          Not now
        </button>
      </div>
    </div>
  );
}

/** A message's words, drawn as the chat draws them, folded behind "Show more" when they run long. */
function QueueBody({
  row,
  files,
  source,
}: {
  readonly row: QueueRow;
  readonly files: OwnMessageFiles | null;
  readonly source: HandoffFileSource;
}) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  // The words without the list the machine wrote under them; the files are drawn under the words, as in the chat. A reply waiting here is one
  // short line (what was done, the item's title): the item's question and choices are for the ferret, and Edit keeps only the person's own words.
  const text = replyLineOf(files === null ? row.text : files.message);
  const clamped = needsClamp(text);
  return (
    <div className="fy-queue-message">
      <div
        className="fy-queue-body"
        data-queue-body=""
        data-queue-clamped={clamped && !open ? '' : undefined}
        id={bodyId}
      >
        {text.trim() === '' ? null : <QueueProse from={row.senderId} own={row.sender === undefined} text={text} />}
      </div>
      {clamped ? (
        <button
          aria-controls={bodyId}
          aria-expanded={open}
          className="fy-queue-more"
          data-queue-more=""
          onClick={() => setOpen(current => !current)}
          type="button"
        >
          {open ? 'Show less' : 'Show more'}
        </button>
      ) : null}
      {/* The files stand under the folded words, never inside the fold: a long message cannot hide or cut its picture. */}
      {files === null ? null : <HandoffFiles attachments={files.attachments} source={source} />}
      {row.local === undefined ? null : <LocalPictures files={row.local} source={source} />}
    </div>
  );
}

function QueueRowView({
  row,
  handlers,
  next,
  now,
}: {
  readonly row: QueueRow;
  readonly handlers: QueueRowHandlers;
  readonly next: boolean;
  readonly now: number;
}) {
  const ago = queuedAgo(row.at, now);
  const send = rowSend(row, now);
  const [editing, setEditing] = useState(false);
  // The files this message carries, read as the chat reads them; Edit changes only the words and puts the list back as it was.
  const files = useMemo(
    () =>
      readOwnMessageFiles(row.text, {
        ferretId: row.ferretId,
        attachmentIds: row.attachmentIds,
        uploaded: row.uploaded,
      }),
    [row.text, row.ferretId, row.attachmentIds, row.uploaded],
  );
  // A reply keeps the item it is about: Edit changes the person's own words in it and nothing else.
  const edit = editOf(row.text, files);
  const words = edit?.words ?? '';
  const source = useMemo(
    () => ({ daemon: daemonConnection(row.daemonId), sessionId: row.ferretId }),
    [row.daemonId, row.ferretId],
  );
  const [text, setText] = useState(words);
  const [resent, setResent] = useState(false);
  const { sendAgain } = handlers;
  const {
    run: act,
    pending,
    spinner,
    error: note,
    clearError,
  } = useBusyAction(
    async (run: () => Promise<void>) => {
      await run();
    },
    { describeError: cause => (cause instanceof Error ? cause.message : 'That did not work.') },
  );
  const { hold } = handlers;
  const inHand = editing || pending || note !== null;
  const rowNow = useRef(row);
  rowNow.current = row;
  useEffect(() => {
    hold?.(rowNow.current, inHand);
  }, [hold, inHand]);
  return (
    <li
      className="fy-queue-row"
      data-queue-kind={row.kind}
      data-queue-next={next ? '' : undefined}
      data-queue-row={row.id}
      data-queue-state={row.state}
    >
      {/* One quiet line, plain words. The ferret is the heading and the owner is the default sender, so
          neither is repeated; the kind shows only when it is not the ordinary `action`. */}
      <p className="fy-queue-meta" data-queue-ticks={STATE_TICKS[row.state]}>
        {next ? (
          <span className="fy-queue-next" data-queue-meta="next">
            Next up
          </span>
        ) : null}
        {row.sender === undefined ? null : <span data-queue-meta="from">{fromLabel(row)}</span>}
        {row.kind === 'action' ? null : (
          <span className="fy-queue-kind" data-queue-meta="kind" data-queue-tone={row.kind}>
            {row.kind}
          </span>
        )}
        <span data-queue-meta="status">{statusLine(row)}</span>
        {send === undefined ? null : <span data-queue-send={sendKey(send)}>{sendCopy(send, 'sends by')}</span>}
        {ago === '' ? null : (
          <time dateTime={row.at} title={absoluteTime(row.at)}>
            {ago}
          </time>
        )}
      </p>
      {editing && edit !== undefined ? (
        <div className="fy-queue-edit">
          <textarea
            disabled={pending}
            aria-label="Message text"
            className="fy-queue-textarea"
            onChange={event => setText(event.target.value)}
            value={text}
          />
          {/* The files stay under the box while the words change: the list goes back as it was when this is saved. */}
          {files === null ? null : <HandoffFiles attachments={files.attachments} source={source} />}
          {row.local === undefined ? null : <LocalPictures files={row.local} source={source} />}
          <div className="fy-queue-actions">
            <Button
              aria-busy={pending ? true : undefined}
              busy={spinner}
              busyLabel="Saving…"
              className="kt-btn"
              data-variant="primary"
              disabled={pending || (text.trim().length === 0 && (files === null || files.list === ''))}
              onClick={() =>
                void act(async () => {
                  const mine = text.trim();
                  try {
                    await handlers.edit(row, edit.saved(mine), mine === words.trim() ? undefined : mine);
                  } catch (error) {
                    // Too late for ever: the new words are in the message box, and a second Save would put them there twice.
                    if (isTooLate(error) && mine !== words.trim()) setEditing(false);
                    throw error;
                  }
                }).then(done => done && setEditing(false))
              }
              type="button"
            >
              Save
            </Button>
            <button
              className="kt-btn"
              disabled={pending}
              onClick={() => {
                setText(words);
                setEditing(false);
              }}
              type="button"
            >
              Keep as is
            </button>
          </div>
        </div>
      ) : (
        <QueueBody files={files} row={row} source={source} />
      )}
      {note === null ? null : (
        <p className="fy-queue-note" role="status">
          {note}
        </p>
      )}
      {row.left === true && note !== null && !editing ? (
        <div className="fy-queue-actions">
          {/* The row is here only for what it says: read, it goes. */}
          <button className="fy-queue-action" onClick={clearError} type="button">
            OK
          </button>
        </div>
      ) : null}
      {row.resendable === true && sendAgain !== undefined && !resent ? (
        <QueueResend
          onSend={async () => {
            if (await act(() => sendAgain(row))) setResent(true);
          }}
          pending={pending}
          spinner={spinner}
        />
      ) : null}
      {row.editable && !editing ? (
        <div className="fy-queue-actions">
          {edit === undefined ? null : (
            <button
              className="fy-queue-action"
              disabled={pending}
              onClick={() => {
                setText(words);
                setEditing(true);
              }}
              type="button"
            >
              Edit
            </button>
          )}
          <Button
            busy={spinner}
            busyLabel="Cancelling…"
            aria-busy={pending ? true : undefined}
            size="sm"
            variant="ghost"
            disabled={pending}
            className="fy-queue-action"
            data-tone="danger"
            onClick={() => void act(() => handlers.cancel(row))}
            type="button"
          >
            Cancel message
          </Button>
        </div>
      ) : null}
    </li>
  );
}

/** The earliest next send of one ferret, beside its name. */
function GroupNextSend({ group, now }: { readonly group: QueueGroup; readonly now: number }) {
  const next = groupNextSend(group, now);
  if (next === undefined) return null;
  return (
    <span className="fy-queue-group-next" data-queue-group-send={sendKey(next)}>
      {sendCopy(next, 'next send')}
    </span>
  );
}

export interface QueuePageViewProps {
  readonly title: string;
  readonly groups: readonly QueueGroup[];
  readonly handlers: QueueRowHandlers;
  /** Named machine headings only matter when more than one machine shows. */
  readonly showMachine: boolean;
  readonly onOpenFerret: (group: QueueGroup) => void;
  readonly onShowAll?: () => void;
  readonly loading: boolean;
  /** Wraps one ferret's card — the host puts what its messages' references need (a machine's cards) around it. */
  readonly wrapGroup?: (group: QueueGroup, content: ReactNode) => ReactNode;
  /** Ferrets (by group key) whose queue has older messages on the machine than the page shows. */
  readonly olderKeys?: ReadonlySet<string>;
  /** The ferret whose older messages are being read now, and the one whose read failed. */
  readonly loadingOlder?: string | null;
  readonly olderFailed?: string | null;
  readonly onLoadOlder?: (group: QueueGroup) => void;
  /** The clock the "… ago" times read; the page passes the present, a test passes a fixed instant. */
  readonly now?: number;
  /** The daemon's sentence when the list of ferrets could not be read: said instead of the empty state. */
  readonly error?: string;
  /** Draw only what still waits, until something is searched for (then finished messages are found too). */
  readonly waitingOnly?: boolean;
}

/** What a ferret's card says when its queue could not be read; the daemon's own sentence follows. */
const UNREAD_QUEUE_COPY = 'Couldn’t read this queue:';

export function QueuePageView({
  title,
  groups,
  handlers,
  showMachine,
  onOpenFerret,
  onShowAll,
  loading,
  wrapGroup = (_group, content) => content,
  now = Date.now(),
  olderKeys,
  loadingOlder = null,
  olderFailed = null,
  onLoadOlder,
  error,
  waitingOnly = false,
}: QueuePageViewProps) {
  // The search box filters what is drawn; the counts, "Next up" and "next send" read every message, so a search never moves them.
  const [query, setQuery] = useState('');
  const searching = searchTerm(query) !== '';
  const rowsOf = (group: QueueGroup): readonly QueueRow[] =>
    searching ? matchingRows(group.rows, query) : waitingOnly ? group.rows.filter(isWaitingRow) : group.rows;
  // A ferret with nothing in its queue has no card: the page says so once, whether it shows one ferret or all. One
  // whose newest window shows nothing (every message in it cancelled) but whose machine holds older messages keeps its
  // card, because "Show older messages" lives there and would otherwise be unreachable.
  const hasOlder = (group: QueueGroup): boolean => onLoadOlder !== undefined && olderKeys?.has(group.key) === true;
  // A ferret whose queue could not be read keeps its card too: it is not empty, it is unknown.
  const shown = groups.filter(group => rowsOf(group).length > 0 || group.unread !== undefined || hasOlder(group));
  const matched = shown.some(group => rowsOf(group).length > 0);
  const canSearch = groups.some(group => group.rows.length > 0);
  const loadOlder = onLoadOlder;
  const waiting = groups.reduce((sum, group) => sum + waitingCount(group.rows), 0);
  const incomplete = error !== undefined || groups.some(group => group.unread !== undefined);
  const countLine = !incomplete
    ? waitingCountLine(waiting)
    : waiting === 0
      ? 'could not read every queue'
      : `${waitingCountLine(waiting)}; some queues could not be read`;
  return (
    <section aria-label={title} className="fy-queue-page scroll-thin" data-queue-page="">
      <div className="fy-queue-column">
        <header className="fy-queue-head">
          <h1 className="fy-queue-title">{title}</h1>
          <span className="fy-queue-count">
            {loading ? <Loading kind="bar" label="Reading the queues…" /> : countLine}
          </span>
          {onShowAll === undefined ? null : (
            <button className="kt-btn kt-btn--sm" onClick={onShowAll} type="button">
              All queues
            </button>
          )}
        </header>
        {error !== undefined && !loading ? (
          <p className="fy-queue-note" data-queue-error="" role="alert">
            {error}
          </p>
        ) : null}
        {canSearch ? (
          <div className="fy-queue-searchbox">
            <QueueSearch onChange={setQuery} query={query} />
            <QueueSearchStatus>
              {searching && !matched && !loading ? (
                <QueueNoMatch olderUnread={groups.some(hasOlder)} onClear={() => setQuery('')} query={query} />
              ) : null}
            </QueueSearchStatus>
          </div>
        ) : null}
        {shown.length === 0 && !searching && !loading && !incomplete ? (
          <div className="fy-queue-empty kt-panel" data-queue-empty="">
            <p className="fy-queue-empty-title">Nothing is waiting</p>
            <p className="fy-queue-empty-hint">
              Messages for a ferret show up here while they wait for its turn, then leave once it has read them.
            </p>
            {onShowAll === undefined ? null : (
              <button className="kt-btn" onClick={onShowAll} type="button">
                See all queues
              </button>
            )}
          </div>
        ) : null}
        {shown.map(group => {
          const next = nextRowId(group.rows, now);
          // The older messages belong where they will appear: just above the finished ones, below what still waits.
          const rows = rowsOf(group);
          const olderBefore = rows.find(row => !isWaitingRow(row))?.id;
          const older =
            loadOlder !== undefined && hasOlder(group) ? (
              <li className="fy-queue-older" key="older">
                <button
                  className="kt-btn kt-btn--sm"
                  data-queue-older=""
                  disabled={loadingOlder === group.key}
                  onClick={() => loadOlder(group)}
                  type="button"
                >
                  {loadingOlder === group.key ? 'Reading older messages…' : 'Show older messages'}
                </button>
                {olderFailed === group.key ? (
                  <span className="fy-queue-note" role="status">
                    Older messages could not be read. Try again.
                  </span>
                ) : null}
              </li>
            ) : null;
          return (
            <Fragment key={group.key}>
              {wrapGroup(
                group,
                <section aria-label={group.ferret} className="fy-queue-group" data-queue-group={group.key}>
                  <h2 className="fy-queue-group-head">
                    <button className="fy-queue-ferret" onClick={() => onOpenFerret(group)} type="button">
                      {group.ferret}
                    </button>
                    {showMachine ? <span className="fy-queue-machine">{group.machine}</span> : null}
                    <GroupNextSend group={group} now={now} />
                    {shown.length > 1 && group.unread === undefined ? (
                      <span className="fy-queue-group-count">{`${waitingCount(group.rows)} waiting`}</span>
                    ) : null}
                  </h2>
                  {group.unread === undefined ? null : (
                    <p className="fy-queue-note" data-queue-unread={group.key} role="status">
                      {`${UNREAD_QUEUE_COPY} ${group.unread}`}
                    </p>
                  )}
                  <ul className="fy-queue-list">
                    {rows.map(row => (
                      <Fragment key={row.id}>
                        {row.id === olderBefore ? older : null}
                        <QueueRowView handlers={handlers} next={row.id === next} now={now} row={row} />
                      </Fragment>
                    ))}
                    {olderBefore === undefined ? older : null}
                  </ul>
                </section>,
              )}
            </Fragment>
          );
        })}
      </div>
    </section>
  );
}

export const POLL_MS = 5000;

interface QueueTabViewProps {
  readonly sections: QueueSections;
  readonly handlers: QueueRowHandlers;
  /** The first read of the machine's queue has not answered yet. */
  readonly loading: boolean;
  /** The machine's queue could not be read and nothing is held: the Inbox says so instead of "nothing waiting". */
  readonly inboxUnread?: boolean;
  /** The clock the "… ago" times read; the page passes the present, a test passes a fixed instant. */
  readonly now?: number;
}

/** What each section says about itself, and its one line when it holds nothing. */
const OUTBOX_HINT = 'Written on this browser, not yet handed to the machine.';
const OUTBOX_EMPTY = 'Nothing is waiting on this browser.';
const INBOX_HINT = 'On the machine, waiting for this ferret’s turn.';
const INBOX_EMPTY = 'Nothing is waiting for this ferret.';
const INBOX_UNREAD = 'Couldn’t read this ferret’s inbox from the machine.';

function QueueSection({
  id,
  title,
  hint,
  empty,
  rows,
  handlers,
  now,
  next,
}: {
  readonly id: 'outbox' | 'inbox';
  readonly title: string;
  readonly hint: string;
  readonly empty: ReactNode;
  readonly rows: readonly QueueRow[];
  readonly handlers: QueueRowHandlers;
  readonly now: number;
  readonly next?: string | undefined;
}) {
  return (
    <section aria-label={title} className="fy-queue-group" data-queue-section={id}>
      <h2 className="fy-queue-group-head">
        <span className="fy-queue-section-title">{title}</span>
        <span className="fy-queue-group-count" data-queue-section-count="">
          {waitingCount(rows)}
        </span>
        <span className="sr-only"> waiting</span>
      </h2>
      <p className="fy-queue-section-hint">{hint}</p>
      {rows.length === 0 ? (
        <div className="fy-queue-empty-line" data-queue-empty={id}>
          {empty}
        </div>
      ) : (
        <ul className="fy-queue-list">
          {rows.map(row => (
            <QueueRowView handlers={handlers} key={row.id} next={row.id === next} now={now} row={row} />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * THE QUEUE TAB: exactly two sections, the browser's Outbox and the ferret's Inbox (`queueSections`). A message that has
 * been typed, read, failed or cancelled is a send's history and is in the chat, so nothing here lists it.
 */
function QueueTabView({ sections, handlers, loading, inboxUnread = false, now = Date.now() }: QueueTabViewProps) {
  return (
    <section aria-label="Queue" className="fy-queue-page scroll-thin" data-queue-page="" data-queue-tab="">
      <div className="fy-queue-column">
        <QueueSection
          empty={OUTBOX_EMPTY}
          handlers={handlers}
          hint={OUTBOX_HINT}
          id="outbox"
          now={now}
          rows={sections.outbox}
          title="Outbox"
        />
        <QueueSection
          empty={
            loading ? (
              <Loading compact kind="panel" label="Reading the queue…" />
            ) : inboxUnread ? (
              INBOX_UNREAD
            ) : (
              INBOX_EMPTY
            )
          }
          handlers={handlers}
          hint={INBOX_HINT}
          id="inbox"
          next={nextRowId(sections.inbox, now)}
          now={now}
          rows={sections.inbox}
          title="Inbox"
        />
      </div>
    </section>
  );
}

/** No entries; ONE array, because `useSyncExternalStore` re-renders for ever on a snapshot that is a new array each read. */
const NO_ENTRIES: ReturnType<SendOutbox['snapshot']> = [];
/** The never-changing outbox stand-in while the composer half has none for this daemon. */
export const NO_OUTBOX: Pick<SendOutbox, 'subscribe' | 'snapshot'> = {
  subscribe: () => () => undefined,
  snapshot: () => NO_ENTRIES,
};

/**
 * THE `queue` PANEL (slot `ferret.side`, order 10): today's queue page for one ferret, on the daemon this half was
 * built for. Its "All queues" button opens the `queues` screen (`all-queues-screen.tsx`), every ferret's queue on this
 * machine; today's read every machine this browser paired, a half reaches one daemon.
 */
export function QueuePanel({ subject }: { readonly subject?: string }) {
  const client = useConversationClient();
  const daemon = useConversationDaemon();
  if (subject === undefined || daemon === undefined) return null;
  return <QueuePage client={client} daemon={daemon} ferretId={subject} />;
}

/** Reads the queue of one ferret and keeps it current: its Outbox (this browser) and its Inbox (the machine). */
function QueuePage({
  client,
  daemon,
  ferretId,
}: {
  readonly client: Pick<PluginClient, 'call'>;
  readonly daemon: string;
  readonly ferretId: string;
}) {
  const outboxStore = useSendOutbox();
  const store = outboxStore ?? NO_OUTBOX;
  const outbox = useSyncExternalStore(store.subscribe, store.snapshot);
  const [queue, setQueue] = useState<QueueHistory | undefined>(undefined);
  // What the window held at the last read, so a failed poll keeps what was last read.
  const held = useRef<QueueHistory | undefined>(undefined);
  // The number of the newest window poll started; see `read`.
  const generation = useRef(0);
  // The number of the newest poll whose answer was applied; an older answer never replaces a newer one.
  const applied = useRef(0);
  const [loading, setLoading] = useState(true);
  const [unread, setUnread] = useState(false);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick(value => value + 1), []);
  const open = useOpenRows();

  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` re-reads after an edit or cancel.
  useEffect(() => {
    let live = true;
    const read = async (): Promise<void> => {
      // Every poll is numbered, and only the newest one still in the air may commit: a slower, older answer that
      // lands after a newer one has been applied must not put the window back the way it was.
      generation.current += 1;
      const mine = generation.current;
      let page: QueuePageRead | undefined;
      try {
        page = await readFerretQueuePage(client, ferretId);
      } catch {
        // An unreachable machine shows only what this device still holds for it.
      }
      if (!live) return;
      // Any answer NEWER than the newest one already applied is applied, even while a still newer poll is in the air: when
      // reads take longer than the poll, requiring "the latest started" would drop every answer and freeze the window at
      // the first one. Only an answer older than one already applied is dropped, so it can never put the window back.
      if (mine < applied.current) {
        setLoading(false);
        return;
      }
      applied.current = mine;
      const next = page === undefined ? held.current : refreshQueueHistory(held.current, page);
      held.current = next;
      setQueue(next);
      // A failed read with nothing held is unknown, not empty: the Inbox says so.
      setUnread(page === undefined && next === undefined);
      setLoading(false);
    };
    void read();
    const timer = setInterval(() => void read(), POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [client, ferretId, tick]);

  const sections = useMemo(
    () =>
      queueSections(
        withOpenRows(ferretRows(daemon, ferretId, ferretId, queue?.messages ?? [], outbox), open.rows.values()),
      ),
    [daemon, ferretId, open.rows, outbox, queue],
  );

  const handlers = useMemo<QueueRowHandlers>(() => {
    const actions = queueActions(client, ferretId, refresh, outboxStore ?? undefined);
    return {
      edit: async (row, text, words) => {
        await savingLate(
          async () => await actions.edit({ sendId: row.id }, text),
          () => wordsToBox(row, words),
        );
      },
      cancel: async row => {
        await actions.cancel({ sendId: row.id });
      },
      hold: open.hold,
    };
  }, [client, ferretId, open.hold, outboxStore, refresh]);

  return <QueueTabView handlers={handlers} inboxUnread={unread} loading={loading} sections={sections} />;
}
