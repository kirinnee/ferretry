/**
 * THE INBOX WITHOUT AN AGENDA, AS ROWS: only what stops a ferret and waits on the owner (a password, a permission, a ferret's own question), each as
 * ONE calm row in the same tinted group the Agenda's Inbox puts its Requests in: a sign, the title (two lines at most), under it one quiet line (the
 * ferret and how long ago), and a button at the right. A press opens the row's answer controls in place (the card each kind always had), so a
 * ferret that waits is never hidden. Nothing here speaks of agendas.
 */
import { Button, ConfirmToSee, Loading } from '@ferretry/app/ui';
import { type ReactNode, useEffect, useState } from 'react';
import type { OpenQuestion } from '../../../contract/v2/index.ts';
import { AskCard } from './ask-card.tsx';
import { type WaitingAsk, controlOf, headingOf, newestFirst } from './asks-model.ts';
import { QuestionCard } from './question-card.tsx';
import type { AsksView } from './use-asks.ts';
import type { QuestionsView } from './use-questions.ts';

const CONFIRM_LINE = 'This machine asks for your passkey before it shows what is waiting on you.';
const TWO_LINES = {
  display: '-webkit-box',
  WebkitLineClamp: 2,
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
} as const;

/** The tinted ground Requests stand on, as in the Agenda's Inbox. */
const GROUND = {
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
  readonly at: string;
  readonly kind: 'secret' | 'permission' | 'question';
  readonly title: string;
  readonly who: string | undefined;
  readonly card: ReactNode;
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
      height="20"
      stroke="currentColor"
      strokeLinejoin="round"
      strokeWidth="1.7"
      viewBox="0 0 24 24"
      width="20"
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
    <li className="kt-panel min-w-0" data-request-row="" data-request-kind={entry.kind}>
      <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 pl-3 pr-2">
        <span aria-hidden="true" className="inline-flex text-fg-soft">
          <Sign kind={entry.kind} />
        </span>
        <button
          aria-expanded={open}
          className="flex min-w-0 flex-col gap-0.5 border-0 bg-transparent py-2 text-left text-fg"
          onClick={() => setOpen(was => !was)}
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
        <Button data-request-open="" onClick={() => setOpen(was => !was)} size="sm" type="button">
          {open ? 'Close' : WORDS[entry.kind]}
        </Button>
      </div>
      {/* The card stays in the page (shut), so what answers it is always there to be found; opening shows it under the row. */}
      <div className="min-w-0 border-t border-border p-3" hidden={!open}>
        {entry.card}
      </div>
    </li>
  );
}

export interface RequestRowsProps {
  readonly asks: AsksView;
  readonly questions: QuestionsView;
  /** The ferret's name as a link to its chat (the list across ferrets names each). */
  readonly ferretLink: (ask: WaitingAsk) => ReactNode;
}

export function RequestRows({ asks, questions, ferretLink }: RequestRowsProps) {
  const a = asks.read;
  const q = questions.read;
  // The asks ask for the passkey first; the questions then read again quietly, and ask themselves only when refused still.
  const [retried, setRetried] = useState<typeof q | null>(null);
  useEffect(() => {
    if (a.status === 'confirm' || a.status === 'loading') return setRetried(null);
    if (q.status !== 'confirm' || retried !== null) return;
    setRetried(q);
    questions.refresh(false);
  }, [a.status, q, retried, questions]);
  if (a.status === 'confirm') return <ConfirmToSee line={CONFIRM_LINE} onConfirm={() => asks.refresh(true)} />;
  // The questions were refused even after the asks were read: their own button stands above the rows, and the rows still show.
  const confirmQuestions =
    q.status === 'confirm' && retried !== null && retried !== q ? (
      <ConfirmToSee line={CONFIRM_LINE} onConfirm={() => questions.refresh(true)} />
    ) : null;
  if (a.status === 'loading') return <Loading kind="page" compact label="Reading what waits on you" />;
  const failures = [
    a.status === 'failed' ? `Could not read your asks: ${a.message}` : '',
    q.status === 'failed' ? `Could not read the questions for you: ${q.message}` : '',
  ].filter(line => line !== '');
  // "Nothing is waiting on you" is said only when BOTH lists were read and nothing was left unread, never while one is still coming.
  const bothRead = a.status === 'ready' && q.status === 'ready' && a.unread.length === 0 && !q.more;
  const now = new Date();
  const entries: Entry[] = [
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
    ...(a.status === 'ready' ? newestFirst(a.asks) : []).map((ask): Entry => {
      const control = controlOf(ask.item);
      return {
        key: `a/${ask.ferret.id}/${ask.item.id}`,
        at: ask.item.waitingSince,
        kind: control.kind === 'reply' ? 'secret' : control.kind === 'permission' ? 'permission' : 'question',
        title: headingOf(ask.item),
        who: ask.ferret.name,
        card: <AskCard answer={asks.answer} ask={ask} ferretLink={ferretLink(ask)} />,
      };
    }),
  ].sort((left, right) => Date.parse(right.at) - Date.parse(left.at));
  return (
    <div className="flex min-w-0 flex-col gap-2" data-asks-list="" data-questions="">
      {confirmQuestions}
      {failures.map(line => (
        <p className="m-0 min-w-0 break-words text-cell leading-base text-err" key={line} role="alert">
          {line}
        </p>
      ))}
      {entries.length === 0 && failures.length === 0 && confirmQuestions === null && bothRead ? (
        <p className="m-0 min-w-0 text-cell leading-base text-muted" data-asks-empty="">
          Nothing is waiting on you.
        </p>
      ) : entries.length === 0 ? (
        // The questions are still being read (or their passkey is being tried again) and nothing else stands: neither a sentence nor an empty group.
        q.status === 'loading' || (q.status === 'confirm' && confirmQuestions === null) ? (
          <Loading kind="page" compact label="Reading what waits on you" />
        ) : null
      ) : (
        <section aria-label="Requests" className="flex min-w-0 flex-col gap-2 rounded-panel p-2" style={GROUND}>
          <h2 className="m-0 text-sm font-semibold uppercase tracking-wide">
            Requests <span className="font-medium">{entries.length}</span>
          </h2>
          <ul className="m-0 flex min-w-0 list-none flex-col gap-2 p-0">
            {entries.map(entry => (
              <Row entry={entry} key={entry.key} now={now} />
            ))}
          </ul>
        </section>
      )}
      {a.status === 'ready' && a.unread.length > 0 ? (
        <p className="m-0 min-w-0 break-words text-cell leading-base text-err" data-asks-unread="" role="alert">
          Some asks could not be read — {a.unread.join('; ')}
        </p>
      ) : null}
      {q.status === 'ready' && q.more ? (
        <p className="m-0 text-cell leading-base text-muted">Older ones wait too. They show when these are answered.</p>
      ) : null}
    </div>
  );
}
