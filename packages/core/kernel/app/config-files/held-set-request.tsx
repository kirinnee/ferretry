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
import { type RequestCard, useOptionalRouter } from '@ferretry/app';
import { Button, RouteLink } from '@ferretry/app/ui';
import { useState } from 'react';
import type { KernelClient } from '../lib/client.ts';
import { type ConfigIssue, type ConfigPending, confirmSetHeld, discardSetHeld, type SetFileResult } from './api.ts';
import { cannotBeAllowedHere } from './cannot-allow.ts';
import { ConfigIssueList } from './config-issue-list.tsx';

/** Asks the passkey for a list: proved for the subject the daemon named (it made it from the list). `true` once confirmed. */
export type AskSetPasskey = (subject: string, files: number) => Promise<boolean>;

/** What the card says when no passkey was confirmed: nothing was sent, so every file still waits. */
export const SET_NOT_CONFIRMED = 'No passkey was confirmed, so these changes still wait.';

/** What a file of the list says of itself when it moved after the owner opened the page. */
export const SET_EDITED_WORDS = 'Edited since you opened it. Look at it again: it is not ticked until you have.';

/** What a file that joined while the owner was reading says. */
export const SET_JOINED_WORDS = 'Added while you were reading. Look at it: it is not ticked until you have.';

const OUTCOME_WORDS: Readonly<Record<string, string>> = {
  changed: 'changed since this page was drawn, so it still waits. Look at it again.',
  gone: 'is no longer waiting: it was decided elsewhere.',
  alone: 'is allowed on its own only: open it in Settings › Files.',
  cannot: 'cannot be allowed here: open the file and add it yourself.',
  refused: 'cannot be changed from this device.',
};

/** The one line that says what became of the files that were not decided. */
export const leftOverWords = (results: readonly SetFileResult[]): readonly string[] =>
  results.flatMap(result => {
    const words = OUTCOME_WORDS[result.outcome];
    return words === undefined ? [] : [`${result.path} ${words}`];
  });

type Doing =
  | { readonly status: 'idle' }
  | { readonly status: 'busy'; readonly act: 'allow' | 'refuse' }
  | { readonly status: 'done'; readonly act: 'allow' | 'refuse'; readonly decided: number }
  | { readonly status: 'left'; readonly act: 'allow' | 'refuse'; readonly lines: readonly string[] }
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
  const author = files.find(file => file.madeByLine !== undefined)?.madeByLine;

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
      return lines.length === 0 ? { status: 'done', act, decided } : { status: 'left', act, lines };
    };
    void send().then(next => {
      setDoing(next);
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
  return (
    <section className="flex min-w-0 flex-col gap-3" data-held-set={String(files.length)}>
      <p className="m-0 break-words text-ui leading-base text-fg">
        {String(files.length)} files loosen what this machine allows, so they are held. The earlier versions stay in
        effect until you decide.
      </p>
      {author === undefined ? null : (
        <p className="m-0 break-words text-cell leading-base text-fg-muted" data-held-set-author="">
          {author}
        </p>
      )}
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {files.map(file => {
          const mark = markOf(file);
          const needsLook = blocked(file);
          const key = `${file.path}@${file.etag}`;
          return (
            <li key={key} className="flex min-w-0 flex-col gap-1" data-held-set-file={file.path}>
              <label className="flex min-h-[44px] min-w-0 items-center gap-2 text-ui">
                <input
                  type="checkbox"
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
                <strong className="min-w-0 break-words">{file.path}</strong>
                {file.removal === true ? <span className="text-cell text-fg-muted">removes the file</span> : null}
              </label>
              <ul className="m-0 flex list-disc flex-col gap-0.5 pl-10">
                {file.changes.map(change => (
                  <li key={change} className="break-words text-ui leading-base text-fg">
                    {change}
                  </li>
                ))}
              </ul>
              {mark === undefined ? null : (
                <p
                  className="m-0 break-words pl-10 text-ui leading-base text-err"
                  role="alert"
                  data-held-set-mark={mark}
                >
                  {mark === 'edited' ? SET_EDITED_WORDS : SET_JOINED_WORDS}
                </p>
              )}
              {needsLook ? (
                <Button
                  type="button"
                  className="ml-10 min-h-[44px] w-fit"
                  data-held-set-looked={file.path}
                  onClick={() => {
                    setLooked(before => new Set(before).add(key));
                    onLooked?.(file);
                  }}
                >
                  I have looked at {file.path} as it is now
                </Button>
              ) : null}
              {cannot(file) ? (
                <p className="m-0 break-words pl-10 text-cell leading-base text-fg-muted">
                  This one cannot be allowed here: open the file and add it yourself, or refuse it from Settings ›
                  Files.
                </p>
              ) : null}
              {reviewTo === undefined ? null : (
                <RouteLink
                  to={reviewTo}
                  className="w-fit pl-10 text-cell text-accent"
                  data-held-set-review={file.path}
                  onNavigate={to => {
                    setLooked(before => new Set(before).add(key));
                    onLooked?.(file);
                    router?.navigate(to);
                  }}
                >
                  Review {file.path} in Settings › Files
                </RouteLink>
              )}
            </li>
          );
        })}
      </ul>
      {warnings.length === 0 ? null : <ConfigIssueList issues={warnings} />}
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
      <p className="m-0 break-words text-cell leading-base text-fg-muted">
        One passkey touch covers exactly the files ticked above, as they are now. A file left unticked keeps waiting.
      </p>
      {doing.status === 'left' ? (
        <ul className="m-0 flex list-disc flex-col gap-0.5 pl-6" role="alert" data-held-set-left="">
          {doing.lines.map(line => (
            <li key={line} className="break-words text-cell leading-base text-err">
              {line}
            </li>
          ))}
        </ul>
      ) : null}
      {doing.status === 'failed' ? (
        <span role="alert" className="min-w-0 break-words text-cell leading-base text-err" data-held-set-failed="">
          {doing.sentence}
        </span>
      ) : null}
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
    pending: true,
    rank: 1,
    raisedAt: input.raisedAt,
    title: `Allow ${String(changes)} ${changes === 1 ? 'change' : 'changes'} to ${area}?`,
    leaveAfterMs: DECIDED_STAYS_MS,
    render: ({ onDone, onRefresh }) => (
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
        onRefresh={onRefresh}
      />
    ),
  };
}
