/**
 * THE INBOX WITHOUT AN AGENDA, AS ROWS: only what stops a ferret or this machine and waits on the owner (a password, a permission, a held setting, a login that ended, a ferret's own question), each as
 * ONE calm row in the same tinted group the Agenda's Inbox puts its Requests in: a sign, the title (two lines at most), under it one quiet line (the
 * ferret and how long ago), and a button at the right. A press opens the row's answer controls in place (the card each kind always had), so a
 * ferret that waits is never hidden. Nothing here speaks of agendas.
 *
 * Two lists feed it: the ferrets' asks and questions, and the machine's own Requests (`use-request-rows.ts`), which also know what is on no ferret's
 * board. Each thing stands once. One with a card on top (a password, an approval on the phone) opens that card with its button.
 */
import { openRequest, SurePresses, useCloseOverlay } from '@ferretry/app';
import { Button, ConfirmToSee, Loading } from '@ferretry/app/ui';
import { type ReactNode, useEffect, useState } from 'react';
import type { OpenQuestion } from '../../../contract/v2/index.ts';
import { AskCard } from './ask-card.tsx';
import { UNFIT_ANSWER } from './asks-api.ts';
import { type WaitingAsk, controlOf, headingOf, oldestFirst } from './asks-model.ts';
import { QuestionCard } from './question-card.tsx';
import type { AsksView } from './use-asks.ts';
import type { QuestionsView } from './use-questions.ts';
import { RequestAbout, RequestFolds } from '../requests/request-parts.tsx';
import { callsignWords, whoAsks } from '../requests/requests-who.ts';
import type { RequestRowsView } from '../requests/use-request-rows.ts';

const CONFIRM_LINE = 'This machine asks for your passkey before it shows what is waiting on you.';
const TWO_LINES = {
  display: '-webkit-box',
  WebkitLineClamp: 2,
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
} as const;

/** The tinted ground Requests stand on, as in the Agenda's Inbox. */
const GROUND = {
  // The Agenda's group: pulled out by its own padding and border so the rows inside stand on the page's lines.
  marginInline: 'calc(-1 * (var(--gap-sm) + 1px))',
  gap: 'var(--gap-sm)',
  padding: 'var(--gap-sm)',
  background: 'color-mix(in srgb, var(--accent) 9%, transparent)',
  border: '1px solid color-mix(in srgb, var(--accent) 28%, transparent)',
} as const;

/** "7m", "3h", "2d": how long ago, in the fewest words. */
const agoOf = (instant: string, now: Date): string => {
  const minutes = Math.max(0, Math.round((now.getTime() - new Date(instant).getTime()) / 60_000));
  if (Number.isNaN(minutes)) return '';
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h`;
  return `${Math.round(minutes / (60 * 24))}d`;
};

interface Entry {
  readonly key: string;
  /** The ask it is (`A3`); a question has none. */
  readonly ask?: string;
  readonly at: string;
  readonly kind: 'secret' | 'permission' | 'question';
  readonly title: string;
  readonly who: string | undefined;
  readonly card: ReactNode;
  /** Opens the card on top; absent: the button opens the row. */
  readonly onCard?: (() => void) | undefined;
}

/** A sign for what is asked (drawn here, so the core needs no icon package): a key, a shield, a speech mark. */
const SIGN_PATHS = {
  secret: 'M15 7a4 4 0 1 1-3.9 4.9L3 20v-3h3v-3h3l2.1-2.1A4 4 0 0 1 15 7z',
  permission: 'M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6l7-3z',
  question: 'M4 5h16v11H9l-5 4V5z',
} as const;
function Sign({ kind }: { readonly kind: keyof typeof SIGN_PATHS }) {
  return (
    <svg
      aria-hidden="true"
      fill="none"
      height="18"
      stroke="currentColor"
      strokeLinejoin="round"
      strokeWidth="1.7"
      viewBox="0 0 24 24"
      width="18"
    >
      <path d={SIGN_PATHS[kind]} />
    </svg>
  );
}
const WORDS = { secret: 'Enter', permission: 'Open', question: 'Open' } as const;

function Row({ entry, now }: { readonly entry: Entry; readonly now: Date }) {
  const [open, setOpen] = useState(false);
  const ago = agoOf(entry.at, now);
  return (
    <li className="kt-panel min-w-0" data-request={entry.ask} data-request-kind={entry.kind} data-request-row="">
      <div
        className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center"
        style={{ gap: 'var(--gap-xs)', paddingInlineStart: 'var(--gap-md)' }}
      >
        <span aria-hidden="true" className="inline-flex" style={{ color: 'var(--accent)' }}>
          <Sign kind={entry.kind} />
        </span>
        <button
          aria-expanded={open}
          className="flex min-w-0 flex-col gap-0.5 border-0 bg-transparent py-2 text-left text-fg"
          onClick={() => setOpen(was => !was)}
          style={{ paddingInlineStart: 'var(--gap-xs)' }}
          type="button"
        >
          <span className="break-words text-cell font-medium" style={TWO_LINES}>
            {entry.title}
          </span>
          <span className="text-xs text-muted">
            {[entry.who, entry.kind === 'question' ? 'Question' : undefined, ago === '' ? undefined : ago]
              .filter(part => part !== undefined)
              .join(' · ')}
          </span>
        </button>
        <Button
          data-request-open=""
          onClick={() => (entry.onCard === undefined ? setOpen(was => !was) : entry.onCard())}
          size="sm"
          style={{ marginInlineEnd: 'calc(-1 * var(--gap-xs))' }}
          type="button"
        >
          {open && entry.onCard === undefined ? 'Close' : WORDS[entry.kind]}
        </Button>
      </div>
      {/* The card stays in the page (shut), so what answers it is always there to be found; opening shows it under the row. */}
      <div className="min-w-0 border-t border-border p-3" hidden={!open}>
        {entry.card}
      </div>
    </li>
  );
}

/**
 * THE ONE LINE ON TOP, as in the Agenda's Inbox (same ground, same height, same margins; this page cannot use the Agenda's stylesheet, so it says them
 * itself): "Requests 2" at the left (nothing to choose between, so no chips) and the sheet's X at the right. The sheet draws no bar of its own above it.
 */
const LINE = {
  position: 'sticky',
  top: 0,
  zIndex: 4,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  minHeight: '3.0625rem',
  padding: '2px var(--gap-xs) 2px var(--gap-sm)',
  borderBottom: 'var(--divider-width) solid var(--divider-color)',
  background: 'var(--surface)',
} as const;
const COUNT = {
  display: 'inline-flex',
  alignItems: 'center',
  minHeight: '2.25rem',
  padding: '0 0.375rem',
  borderRadius: 'var(--radius-control)',
  background: 'var(--accent-soft)',
  color: 'var(--accent)',
  fontSize: 'var(--text-sm)',
  fontWeight: 600,
} as const;
function RequestsLine({ count }: { readonly count: number }) {
  const close = useCloseOverlay();
  return (
    <header data-requests-line="" style={LINE}>
      {count === 0 ? <span /> : <span style={COUNT}>Requests {count}</span>}
      {close === undefined ? null : (
        <button
          aria-label="Close"
          className="inline-flex items-center justify-center border-0 bg-transparent text-fg"
          data-overlay-close=""
          onClick={close}
          style={{
            width: '2.25rem',
            minWidth: '2.25rem',
            height: '2.75rem',
            borderRadius: 'var(--radius-control)',
            cursor: 'pointer',
          }}
          type="button"
        >
          <svg
            aria-hidden="true"
            fill="none"
            height="20"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth="2"
            viewBox="0 0 24 24"
            width="20"
          >
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      )}
    </header>
  );
}

/** The page: the line on top, then the rows on the Inbox's margins. */
function Page({ count, children }: { readonly count: number; readonly children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col" data-asks-list="" data-questions="" style={{ gap: 'var(--gap-sm)' }}>
      <RequestsLine count={count} />
      <div className="flex min-w-0 flex-col gap-2" style={{ padding: '0 var(--gap-md) var(--gap-md)' }}>
        {children}
      </div>
    </div>
  );
}

export interface RequestRowsProps {
  readonly asks: AsksView;
  readonly questions: QuestionsView;
  readonly requests: RequestRowsView;
  /** The asks that have a card on top. */
  readonly cards: ReadonlySet<string>;
  readonly daemon: string | undefined;
  /** The ferret's name as a link to its chat (the list across ferrets names each). */
  readonly ferretLink: (ask: WaitingAsk) => ReactNode;
  /** The way to the message box where a question answered in words is answered. */
  readonly answerLink: (ask: WaitingAsk) => ReactNode;
}

/** A list refused although the asks were read: it is read again quietly once, and asks for the passkey itself only when it is refused still. */
function useRefusedStill<Read extends { readonly status: string }>(
  waits: boolean,
  view: { readonly read: Read; readonly refresh: (loud: boolean) => void },
): boolean {
  const { read, refresh } = view;
  const [retried, setRetried] = useState<Read | null>(null);
  useEffect(() => {
    if (waits) return setRetried(null);
    if (read.status !== 'confirm' || retried !== null) return;
    setRetried(read);
    refresh(false);
  }, [waits, read, retried, refresh]);
  return read.status === 'confirm' && retried !== null && retried !== read;
}

/** Not read yet, or refused and tried again by itself. */
const coming = (read: { readonly status: string }): boolean => read.status === 'loading' || read.status === 'confirm';

export function RequestRows({ asks, questions, requests, cards, daemon, ferretLink, answerLink }: RequestRowsProps) {
  const a = asks.read;
  const q = questions.read;
  const r = requests.read;
  // The asks ask for the passkey first; the other two then read again quietly.
  const asksFirst = a.status === 'confirm' || a.status === 'loading';
  const questionsRefused = useRefusedStill(asksFirst, questions);
  const requestsRefused = useRefusedStill(asksFirst, requests);
  if (a.status === 'confirm')
    return (
      <Page count={0}>
        <ConfirmToSee line={CONFIRM_LINE} onConfirm={() => asks.refresh(true)} />
      </Page>
    );
  // Refused even after the asks were read: one button stands above the rows, and the rows still show.
  const confirmRest =
    questionsRefused || requestsRefused ? (
      <ConfirmToSee
        line={CONFIRM_LINE}
        onConfirm={() => {
          if (questionsRefused) questions.refresh(true);
          if (requestsRefused) requests.refresh(true);
        }}
      />
    ) : null;
  if (a.status === 'loading')
    return (
      <Page count={0}>
        <Loading kind="page" compact label="Reading what waits on you" />
      </Page>
    );
  // A machine's own sentence follows a colon; an answer that did not fit says one plain sentence ("Could not read your requests. Update this computer or try again.").
  const said = (what: string, message: string): string =>
    message === UNFIT_ANSWER ? `Could not read ${what}. ${UNFIT_ANSWER}` : `Could not read ${what}: ${message}`;
  const failures = [
    a.status === 'failed' ? said('your asks', a.message) : '',
    q.status === 'failed' ? said('the questions for you', q.message) : '',
    r.status === 'failed' ? said('your requests', r.message) : '',
  ].filter(line => line !== '');
  // "Nothing is waiting on you" is said only when ALL THREE lists were read and nothing was left unread (not a request either), never while one is still coming.
  const allRead =
    a.status === 'ready' &&
    q.status === 'ready' &&
    r.status === 'ready' &&
    a.unread.length === 0 &&
    !q.more &&
    // A request this app could not read is said under the rows: the page never says nothing waits above it.
    r.unreadable === 0;
  const now = new Date();
  const onCard = (id: string): (() => void) | undefined =>
    daemon !== undefined && cards.has(id) ? () => openRequest({ daemon, ask: id }) : undefined;
  const onBoards = new Set<string>(a.status === 'ready' ? a.asks.map(ask => ask.item.id) : []);
  const entries: Entry[] = [
    // What is on no ferret's board: the machine's own Requests (a held setting, a login that ended, an approval on the phone).
    ...(r.status === 'ready' ? r.open.filter(row => !onBoards.has(row.id)) : []).map(
      (row): Entry => ({
        key: `r/${row.id}`,
        ask: row.id,
        at: row.at,
        kind: row.type === 'input' ? 'secret' : 'permission',
        title: row.title,
        who: whoAsks(row, requests.names),
        card: <RequestAbout row={row} view={requests} />,
        onCard: onCard(row.id),
      }),
    ),
    ...(q.status === 'ready' ? q.questions : []).map(
      (question: OpenQuestion): Entry => ({
        key: `q/${question.read.id}`,
        at: question.at,
        kind: 'question',
        title: question.read.agenda.title,
        who: undefined,
        card: <QuestionCard answer={questions.answer} question={question} />,
      }),
    ),
    ...(a.status === 'ready' ? oldestFirst(a.asks) : []).map((ask): Entry => {
      const control = controlOf(ask.item);
      return {
        key: `a/${ask.ferret.id}/${ask.item.id}`,
        ask: ask.item.id,
        at: ask.item.waitingSince,
        kind: control.kind === 'reply' ? 'secret' : control.kind === 'permission' ? 'permission' : 'question',
        title: headingOf(ask.item),
        who: callsignWords(ask.ferret.name),
        card: <AskCard answer={asks.answer} answerLink={answerLink(ask)} ask={ask} ferretLink={ferretLink(ask)} />,
        onCard: onCard(ask.item.id),
      };
    }),
  ].sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
  return (
    <Page count={entries.length}>
      {confirmRest}
      {failures.map(line => (
        <p className="m-0 min-w-0 break-words text-cell leading-base text-err" key={line} role="alert">
          {line}
        </p>
      ))}
      {entries.length === 0 && failures.length === 0 && confirmRest === null && allRead ? (
        <p className="m-0 min-w-0 text-cell leading-base text-muted" data-asks-empty="">
          Nothing is waiting on you.
        </p>
      ) : entries.length === 0 ? (
        // A list is still being read (or its passkey is being tried again) and nothing else stands: neither a sentence nor an empty group.
        confirmRest === null && (coming(q) || coming(r)) ? (
          <Loading kind="page" compact label="Reading what waits on you" />
        ) : null
      ) : (
        <section aria-label="Requests" className="flex min-w-0 flex-col rounded-panel" style={GROUND}>
          <SurePresses>
            <ul className="m-0 flex min-w-0 list-none flex-col gap-2 p-0">
              {entries.map(entry => (
                <Row entry={entry} key={entry.key} now={now} />
              ))}
            </ul>
          </SurePresses>
        </section>
      )}
      {a.status === 'ready' && a.unread.length > 0 ? (
        <p className="m-0 min-w-0 break-words text-cell leading-base text-err" data-asks-unread="" role="alert">
          Some asks could not be read — {a.unread.join('; ')}
        </p>
      ) : null}
      <RequestFolds view={requests} />
      {(q.status === 'ready' && q.more) || (r.status === 'ready' && r.moreOpen) ? (
        <p className="m-0 text-cell leading-base text-muted">Older ones wait too. They show when these are answered.</p>
      ) : null}
    </Page>
  );
}
