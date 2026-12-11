/**
 * What **Sign in** shows for a tool whose OWN CLI holds the machine's sign-in (Antigravity): the plain steps, the tool's short program name
 * with a Copy button, and a Check again. Nothing runs from here and no credential passes through Ferretry.
 *
 * The short name is what is SHOWN; what Copy puts on the clipboard is the command that really runs in a fresh terminal on this machine
 * (the full command the machine resolved: Ferretry's own copy sits in its state folder and no `agy` is on the PATH for it). The full
 * command is behind a quiet "Show full command" and is never the main text. A phone cannot do this yet, and the page says so rather
 * than offering a button that would sign in the wrong place. Shown only on the press.
 *
 * When the daemon can drive the sign-in (`driven`: the tool's own panel, Antigravity's), that panel comes first and works from a phone;
 * the terminal steps stay below it, folded away, as the fallback.
 */
import { Button } from '@ferretry/app';
import { browserClipboardWriter, CopyButton } from '@ferretry/app/ui';
import type { ReactNode } from 'react';
import { commandWords } from './sign-in-model.ts';

const write = browserClipboardWriter();

/** The short program name a tool's own sign-in is known by (never a path). */
const PROGRAMS: Readonly<Record<string, string>> = { antigravity: 'agy' };

export const programOf = (key: string): string | undefined => PROGRAMS[key];

/** The file name at the end of a path, for a tool this page has no short name for. */
const baseName = (command: string): string => command.slice(command.lastIndexOf('/') + 1);

/** What Copy puts on the clipboard: the full command the machine resolved when it named one (it runs in a fresh terminal), else the short name. */
export const copyTextOf = (shown: string | undefined, command: string | undefined): string | undefined =>
  command === undefined ? shown : commandWords(command);

export function MachineSignIn({
  label,
  program,
  command,
  onCheck,
  driven,
}: {
  readonly label: string;
  /** The tool's short program name, when this page knows one. */
  readonly program: string | undefined;
  /** The absolute command this machine resolves for the tool, or `undefined` when it could not say. */
  readonly command: string | undefined;
  readonly onCheck: () => void;
  /** The tool's own driven sign-in, when there is one: drawn first, with the terminal steps folded beneath it. */
  readonly driven?: ReactNode;
}): ReactNode {
  const shown = program ?? (command === undefined ? undefined : baseName(command));
  const copied = copyTextOf(shown, command);
  const steps = (
    <>
      <p className="m-0 text-cell leading-base text-muted">
        {shown === undefined || copied === undefined
          ? `On the computer Ferretry runs on, open a terminal, run ${label} by its own command, follow its sign-in, then press Check again.`
          : 'On the computer Ferretry runs on, open a terminal, run this, follow its sign-in, then press Check again.'}
      </p>
      {shown === undefined || copied === undefined ? null : (
        <div className="flex min-w-0 items-center gap-2">
          <code
            data-sign-in-command=""
            className="min-w-0 flex-1 select-all break-all rounded-input border border-border-soft bg-surface-2 px-[max(0.5rem,var(--radius-input))] py-1 text-cell text-fg"
          >
            {shown}
          </code>
          <CopyButton text={copied} label={`Copy the ${label} sign-in command`} write={write} />
        </div>
      )}
      {command === undefined || copied === shown ? null : (
        <details className="min-w-0 text-cell text-muted" data-sign-in-full="">
          <summary className="cursor-pointer">Show full command</summary>
          <code className="mt-1 block min-w-0 select-all break-all text-fg" data-sign-in-full-command="">
            {copied}
          </code>
        </details>
      )}
      {driven === undefined ? (
        <p className="m-0 text-cell leading-base text-muted" data-sign-in-phone="">
          From a phone: not yet, coming next.
        </p>
      ) : null}
      <div>
        <Button variant="quiet" onClick={onCheck} data-sign-in-check="">
          Check again
        </Button>
      </div>
    </>
  );
  return (
    <div className="flex min-w-0 flex-col gap-2" data-sign-in-machine="">
      {driven === undefined ? (
        steps
      ) : (
        <>
          {driven}
          <details className="min-w-0 text-cell text-muted" data-sign-in-terminal="">
            <summary className="cursor-pointer">Or sign in at a terminal on this computer</summary>
            <div className="mt-2 flex min-w-0 flex-col gap-2">{steps}</div>
          </details>
        </>
      )}
    </div>
  );
}
