/**
 * THE PASSWORD VIEW, ONE PART FOR EXPRESS AND CUSTOM (and Settings): the field where sudo asks, its rules and its words. It is asked AFTER the
 * press, on a view of its own ("Your computer's password"), so the list above it stays a list. The field's code is the tools page's own,
 * moved here unchanged: UNCONTROLLED (React never holds what is typed), no autofill, Enter sends. The page that draws it owns what
 * happens to the value (it reads the field once, by the press, and empties it), the two minutes, the pause and the tries left.
 */
import { CodeBlock } from '@ferretry/app';
import { Lock } from 'lucide-react';
import { type ReactNode, type RefObject, useEffect } from 'react';
import { PASSWORD_LABEL, PASSWORD_WORDS, SUDO_LINE, sentenceNames } from './tools-model.ts';

/** The sentence under the heading: where, and what gets installed. (Not "as anna": the commands run as root; whose password it is stands in the field's label.) */
export function passwordLine(computer: string, names: readonly string[]): string {
  return `To install on ${computer}: ${sentenceNames(names)}.`;
}

export function PasswordAsk({
  secret,
  user,
  onInput,
  onEnter,
  runs,
}: {
  readonly secret: RefObject<HTMLInputElement | null>;
  /** Whose password it is (the account sudo asks for); without a name the label says only "Password". */
  readonly user: string | undefined;
  /** Whatever is typed: the page keeps only whether the field is filled, and restarts its two minutes. */
  readonly onInput: (filled: boolean) => void;
  /** Enter in a filled field. */
  readonly onEnter: () => void;
  /** The exact lines that run, closed under "What runs". */
  readonly runs: { readonly from: readonly string[]; readonly lines: string } | undefined;
}): ReactNode {
  // The view opens by a press (and opens again after a wrong password): the cursor is in the field at once.
  useEffect(() => {
    secret.current?.focus();
  }, [secret]);
  return (
    <div className="flex min-w-0 flex-col gap-2" data-tools-password="">
      <label className="text-cell font-medium text-fg" htmlFor="tools-password-field">
        {user === undefined ? PASSWORD_LABEL : `${PASSWORD_LABEL} of ${user}`}
      </label>
      <input
        id="tools-password-field"
        ref={secret}
        type="password"
        name="tools-sudo-password"
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        data-1p-ignore=""
        data-lpignore="true"
        className="kt-input min-h-[44px] min-w-0 rounded-control border border-border bg-surface-2 px-2 text-fg"
        onInput={event => onInput(event.currentTarget.value !== '')}
        onKeyDown={event => {
          if (event.key === 'Enter' && secret.current?.value !== '') {
            event.preventDefault();
            onEnter();
          }
        }}
      />
      <p className="m-0 flex items-center gap-1 text-meta text-muted" data-tools-password-words="">
        <Lock size={16} aria-hidden="true" /> {PASSWORD_WORDS}
      </p>
      {runs === undefined ? null : (
        <details className="min-w-0" data-tools-what-runs="">
          <summary className="cursor-pointer text-cell text-muted">What runs</summary>
          <div className="mt-2 flex min-w-0 flex-col gap-2">
            <ul className="m-0 list-none p-0 text-meta text-muted">
              {runs.from.map(from => (
                <li key={from}>{from}</li>
              ))}
            </ul>
            <p className="m-0 text-meta text-muted">{SUDO_LINE}</p>
            <CodeBlock code={runs.lines} lang="bash" />
          </div>
        </details>
      )}
    </div>
  );
}
