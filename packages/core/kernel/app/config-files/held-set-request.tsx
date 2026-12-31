/**
 * THE KERNEL'S REQUEST KIND FOR A LIST (`config-held`, several files): what ONE ferret made is asked about once, and the owner
 * approves the whole list with ONE passkey touch (`POST /v1/config/confirm-set`, docs/config-files.md "One approval for several
 * changes").
 *
 * - NOTHING THAT LOOSENS IS HIDDEN. Every sentence of every file stands open above "Approve", whole, as the single card draws it
 *   (money, rights, tools), with who made it. A count over a closed list is never what the owner decides on.
 * - THE LIST SENT IS THE LIST DRAWN: each ticked file, with the etag it was drawn with. The daemon binds the passkey to exactly
 *   that list; a file that moves after this page was drawn is left held by the daemon and said here, never approved.
 * - A FILE THAT MOVED while the owner looks, and a file that JOINED, are marked and are NOT ticked by themselves: a mark stays
 *   until the owner has looked at that file again, and only then may it be ticked.
 * - A FILE THAT CANNOT BE ALLOWED HERE has no tick. One that is only ever allowed alone says where.
 * - ONE REFUSAL NEVER STOPS THE OTHERS: the answer says per file what became of it; what is left stays on the page.
 * The page belongs to the set, not to one file's item: a file that joins changes this list, never the key of the card.
 */
import { NavIcon, RequestButtons, type RequestCard, useOptionalRouter } from '@ferretry/app';
import { Button, RouteLink } from '@ferretry/app/ui';
import { useState } from 'react';
import type { KernelClient } from '../lib/client.ts';
import { type ConfigIssue, type ConfigPending, confirmSetHeld, discardSetHeld, type SetFileResult } from './api.ts';
import { cannotBeAllowedHere } from './cannot-allow.ts';
import { ConfigIssueList } from './config-issue-list.tsx';
import { asSentence, fileIsKnownHarmless } from './held-set-weight.ts';

/** Asks the passkey for a list: proved for the subject the daemon named (it made it from the list). `true` once confirmed. */
export type AskSetPasskey = (subject: string, files: number) => Promise<boolean>;

/** What the card says when no passkey was confirmed: nothing was sent, so every file still waits. */
export const SET_NOT_CONFIRMED = 'No passkey was confirmed, so these changes still wait.';

/** What a file of the list says of itself when it moved after the owner opened the page. */
export const SET_EDITED_WORDS = 'Changed since you opened it.';

/** What a file that joined while the owner was reading says. */
export const SET_JOINED_WORDS = 'Added while you were reading.';

const OUTCOME_WORDS: Readonly<Record<string, string>> = {
  changed: 'changed since this page was drawn, so it still waits. Look at it again.',
  gone: 'is no longer waiting: it was decided elsewhere.',
  alone: 'is allowed on its own only: answer its own request.',
  cannot: 'cannot be allowed here: open the file and add it yourself.',
  refused: 'cannot be changed from this device.',
};

/** The one line that says what became of the files that were not decided. */
const leftOverWords = (results: readonly SetFileResult[]): readonly string[] =>
  results.flatMap(result => {
    const words = OUTCOME_WORDS[result.outcome];
    return words === undefined ? [] : [`${result.path} ${words}`];
  });

/** The ferret's name as the card's head says it: read from the line the daemon wrote ("the ferret :wren"), never invented. */
const makerName = (line: string | undefined): string => {
  const found = line === undefined ? undefined : /ferret :([\w.-]+)/u.exec(line)?.[1];
  return found ?? 'A ferret';
};

type Doing =
  | { readonly status: 'idle' }
  | { readonly status: 'busy'; readonly act: 'allow' | 'refuse' }
  | { readonly status: 'done'; readonly act: 'allow' | 'refuse'; readonly decided: number }
  | {
      readonly status: 'left';
      readonly act: 'allow' | 'refuse';
      readonly lines: readonly string[];
      /** How many of the files the machine did decide with this press; the rest are the lines. */
      readonly decided: number;
    }
  | { readonly status: 'failed'; readonly sentence: string };

/** What a file shows beside its name: a mark the owner must look at first, or nothing. */
export type Mark = 'edited' | 'joined' | undefined;

export function HeldSetCard({
  client,
  files,
  markOf,
  warnings = [],
  reviewTo,
  askSetPasskey,
  onLooked,
  onDone,
  onTaken,
  onRefresh,
}: {
  readonly client: KernelClient;
  /** The files of the maker as they wait NOW, each with every sentence of what it changes. */
  readonly files: readonly ConfigPending[];
  readonly markOf: (file: ConfigPending) => Mark;
  readonly warnings?: readonly ConfigIssue[];
  readonly reviewTo?: string;
  readonly askSetPasskey?: AskSetPasskey;
  /** The owner looked at this file again: it may be ticked. */
  readonly onLooked?: (file: ConfigPending) => void;
  readonly onDone: () => void;
  /** The machine took his press, all of it or a part of it: the words he left in the host's message box follow it. */
  readonly onTaken?: (() => void) | undefined;
  readonly onRefresh: () => void;
}) {
  const router = useOptionalRouter();
  const [doing, setDoing] = useState<Doing>({ status: 'idle' });
  const [looked, setLooked] = useState<ReadonlySet<string>>(new Set());
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const cannot = (file: ConfigPending): boolean => cannotBeAllowedHere(file.changes);
  /** A file is ticked when the owner has not taken it out and nothing waits on a look at it. */
  const blocked = (file: ConfigPending): boolean =>
    markOf(file) !== undefined && !looked.has(`${file.path}@${file.etag}`);
  const ticked = files.filter(file => !cannot(file) && !blocked(file) && !unticked.has(file.path));
  const busy = doing.status === 'busy';
  const maker = makerName(files.find(file => file.madeByLine !== undefined)?.madeByLine);
  const onTop = files.filter(file => !fileIsKnownHarmless(file.changes, file.removal));
  const rest = files.filter(file => fileIsKnownHarmless(file.changes, file.removal));

  const run = (act: 'allow' | 'refuse'): void => {
    if (ticked.length === 0) return;
    setDoing({ status: 'busy', act });
    const send = async (): Promise<Doing> => {
      const first = await (act === 'allow' ? confirmSetHeld(client, ticked) : discardSetHeld(client, ticked));
      let answer = first;
      if (first.kind === 'step-up') {
        // A refuse never asks a passkey and never sends an approve: a step-up on it is a failed answer, whatever the daemon names.
        if (act === 'refuse') return { status: 'failed', sentence: SET_NOT_CONFIRMED };
        if (askSetPasskey === undefined || !(await askSetPasskey(first.subject, ticked.length)))
          return { status: 'failed', sentence: SET_NOT_CONFIRMED };
        // The same list again, now that a passkey for exactly it was proved.
        answer = await confirmSetHeld(client, ticked);
      }
      if (answer.kind === 'failed') return { status: 'failed', sentence: answer.sentence };
      if (answer.kind === 'step-up') return { status: 'failed', sentence: SET_NOT_CONFIRMED };
      const lines = leftOverWords(answer.results);
      const decided = answer.results.length - lines.length;
      return lines.length === 0 ? { status: 'done', act, decided } : { status: 'left', act, lines, decided };
    };
    void send().then(next => {
      setDoing(next);
      // A press that decided some of the files was taken, though others are left: his words follow it once, and the next press finds the box empty.
      if (next.status === 'done' || (next.status === 'left' && next.decided > 0)) onTaken?.();
      if (next.status === 'done') onDone();
      else onRefresh();
    });
  };

  if (doing.status === 'done')
    return (
      <p
        className="m-0 break-words text-ui font-semibold leading-base text-ok"
        role="status"
        data-held-set-decided={doing.act}
      >
        {doing.act === 'refuse'
          ? `Refused ${String(doing.decided)} ${doing.decided === 1 ? 'change' : 'changes'}. The earlier versions stay in effect.`
          : `${String(doing.decided)} ${doing.decided === 1 ? 'change is' : 'changes are'} saved; what they name takes hold when the daemon or a ferret next reads them.`}
      </p>
    );
  const row = (file: ConfigPending) => {
    const mark = markOf(file);
    const needsLook = blocked(file);
    const key = `${file.path}@${file.etag}`;
    return (
      <li key={key} className="flex min-w-0 flex-col" data-held-set-file={file.path}>
        <label className="flex min-h-[52px] min-w-0 cursor-pointer items-start gap-3 py-1.5">
          <input
            type="checkbox"
            className="mt-0.5 size-5 shrink-0 accent-accent"
            checked={!cannot(file) && !needsLook && !unticked.has(file.path)}
            disabled={cannot(file) || needsLook || busy}
            onChange={event =>
              setUnticked(before => {
                const next = new Set(before);
                if (event.target.checked) next.delete(file.path);
                else next.add(file.path);
                return next;
              })
            }
          />
          <span className="flex min-w-0 flex-col">
            {file.changes.map(change => (
              <span key={change} className="break-words text-ui leading-snug text-fg">
                {asSentence(change)}
              </span>
            ))}
            <span className="break-all text-cell leading-snug text-fg-muted">
              {file.path}
              {file.removal === true ? ' · removes the file' : ''}
            </span>
          </span>
        </label>
        {mark === undefined ? null : (
          <span className="flex min-w-0 flex-wrap items-center gap-2 pb-1 pl-8" data-held-set-mark={mark} role="alert">
            <span className="break-words text-cell leading-snug text-err">
              {mark === 'edited' ? SET_EDITED_WORDS : SET_JOINED_WORDS}
            </span>
            {needsLook ? (
              <Button
                type="button"
                className="min-h-[44px] w-fit"
                aria-label={`I have looked at ${file.path}`}
                data-held-set-looked={file.path}
                onClick={() => {
                  setLooked(before => new Set(before).add(key));
                  onLooked?.(file);
                }}
              >
                I have looked
              </Button>
            ) : null}
          </span>
        )}
        {cannot(file) ? (
          <p className="m-0 break-words pb-1 pl-8 text-cell leading-snug text-fg-muted">
            This one cannot be allowed here: add it to the file yourself, or refuse it together with the others.
          </p>
        ) : null}
      </li>
    );
  };
  const group = (title: string | undefined, list: readonly ConfigPending[], shield: boolean) =>
    list.length === 0 ? null : (
      <div className="flex min-w-0 flex-col gap-1" data-held-set-group={shield ? 'top' : 'rest'}>
        {title === undefined ? null : (
          <h3 className="m-0 flex items-center gap-1.5 text-cell font-semibold leading-snug text-fg">
            {shield ? <NavIcon name="shield" className="size-4 shrink-0 text-err" /> : null}
            {title}
          </h3>
        )}
        <ul className="m-0 flex list-none flex-col gap-0 p-0">{list.map(row)}</ul>
      </div>
    );
  return (
    <section className="flex min-w-0 flex-col gap-3" data-held-set={String(files.length)}>
      <p className="m-0 break-words text-ui font-semibold leading-base text-fg" data-held-set-head="">
        {maker} wants to change {String(files.length)} {files.length === 1 ? 'thing' : 'things'}. Nothing changes until
        you say yes.
      </p>
      {group('Can cost money or give a right', onTop, true)}
      {group(onTop.length === 0 ? undefined : 'Also needs your yes', rest, false)}
      {warnings.length === 0 ? null : <ConfigIssueList issues={warnings} />}
      <RequestButtons
        says={
          doing.status === 'left' ? (
            <ul className="m-0 flex list-disc flex-col gap-0.5 pl-6" role="alert" data-held-set-left="">
              {doing.lines.map(line => (
                <li key={line} className="break-words text-cell leading-base text-err">
                  {line}
                </li>
              ))}
            </ul>
          ) : doing.status === 'failed' ? (
            <span role="alert" className="min-w-0 break-words text-cell leading-base text-err" data-held-set-failed="">
              {doing.sentence}
            </span>
          ) : null
        }
      >
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="primary"
            className="min-h-[44px]"
            data-held-set-allow=""
            disabled={busy || ticked.length === 0}
            onClick={() => run('allow')}
          >
            {doing.status === 'busy' && doing.act === 'allow'
              ? 'Allowing…'
              : `Approve ${String(ticked.length)} ${ticked.length === 1 ? 'change' : 'changes'}`}
          </Button>
          <Button
            type="button"
            className="min-h-[44px]"
            data-held-set-refuse=""
            disabled={busy || ticked.length === 0}
            onClick={() => run('refuse')}
          >
            {doing.status === 'busy' && doing.act === 'refuse' ? 'Refusing…' : `Refuse ${String(ticked.length)}`}
          </Button>
        </span>
      </RequestButtons>
      <p className="m-0 break-words text-cell leading-snug text-fg-muted">
        One touch approves what is ticked. The rest keeps waiting.
        {reviewTo === undefined ? null : (
          <>
            {' '}
            <RouteLink
              to={reviewTo}
              className="text-accent"
              data-held-set-review=""
              onNavigate={to => {
                for (const file of files) {
                  setLooked(before => new Set(before).add(`${file.path}@${file.etag}`));
                  onLooked?.(file);
                }
                router?.navigate(to);
              }}
            >
              Review in Settings › Files
            </RouteLink>
          </>
        )}
      </p>
    </section>
  );
}

/** How long the card says what was decided before the window closes by itself. */
const DECIDED_STAYS_MS = 3_000;

/** One maker's held files as ONE card of the Requests modal; its key is the maker's, so a file that joins never changes it. */
export function heldSetCard(input: {
  readonly client: KernelClient;
  readonly set: string;
  readonly files: readonly ConfigPending[];
  readonly raisedAt: string;
  /** The asking ferret's session id: its chat knows the card is there (and offers to open it: the tick boxes are drawn in the window only). */
  readonly from?: string;
  readonly markOf: (file: ConfigPending) => Mark;
  readonly warnings: readonly ConfigIssue[];
  readonly reviewTo?: string;
  readonly askSetPasskey?: AskSetPasskey;
  readonly onLooked?: (file: ConfigPending) => void;
  readonly onForgotten?: () => void;
}): RequestCard {
  const changes = input.files.reduce((total, file) => total + file.changes.length, 0);
  const all = (prefixes: readonly string[]): boolean =>
    input.files.every(file => prefixes.some(prefix => file.path.startsWith(prefix)));
  const area = all(['models/', 'model-sets/'])
    ? 'your models'
    : all(['logins/'])
      ? 'your logins'
      : all(['runtimes/', 'profiles/', 'logins/', 'models/', 'model-sets/'])
        ? 'your runtimes'
        : 'your settings';
  const ask = input.files.find(file => file.ask !== undefined)?.ask;
  return {
    key: `config-held-set:${input.set}`,
    ...(ask === undefined ? {} : { ask }),
    ...(input.from === undefined ? {} : { from: input.from }),
    pending: true,
    raisedAt: input.raisedAt,
    title: `Allow ${String(changes)} ${changes === 1 ? 'change' : 'changes'} to ${area}?`,
    leaveAfterMs: DECIDED_STAYS_MS,
    render: ({ onDone, onRefresh, onTaken }) => (
      <HeldSetCard
        client={input.client}
        files={input.files}
        markOf={input.markOf}
        warnings={input.warnings}
        {...(input.reviewTo === undefined ? {} : { reviewTo: input.reviewTo })}
        {...(input.askSetPasskey === undefined ? {} : { askSetPasskey: input.askSetPasskey })}
        {...(input.onLooked === undefined ? {} : { onLooked: input.onLooked })}
        onDone={() => {
          input.onForgotten?.();
          onDone();
        }}
        onTaken={onTaken}
        onRefresh={onRefresh}
      />
    ),
  };
}
