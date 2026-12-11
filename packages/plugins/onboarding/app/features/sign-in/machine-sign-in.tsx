/**
 * What **Sign in** shows for a tool whose OWN CLI holds the machine's sign-in (Antigravity): the plain steps, the tool's own program
 * name with a Copy button, and a Check again. Nothing runs from here and no credential passes through Ferretry. It never shows a
 * path on the host: a person at a phone cannot use one, and a path is not an instruction. A phone cannot do this yet, and the page
 * says so rather than offering a button that would sign in the wrong place. Shown only on the press.
 */
import { Button } from '@ferretry/app';
import { browserClipboardWriter, CopyButton } from '@ferretry/app/ui';
import type { ReactNode } from 'react';

const write = browserClipboardWriter();

/** The program a tool's own sign-in is run with (the name a person types in a terminal, never a path). */
const PROGRAMS: Readonly<Record<string, string>> = { antigravity: 'agy' };

export const programOf = (key: string): string | undefined => PROGRAMS[key];

export function MachineSignIn({
  label,
  program,
  onCheck,
}: {
  readonly label: string;
  /** The program's name, or `undefined` when the tool has none this page knows. */
  readonly program: string | undefined;
  readonly onCheck: () => void;
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-col gap-2" data-sign-in-machine="">
      <p className="m-0 text-cell leading-base text-muted">
        {program === undefined
          ? `On the computer Ferretry runs on, open a terminal, run ${label} by its own command, follow its sign-in, then press Check again.`
          : 'On the computer Ferretry runs on, open a terminal, run this, follow its sign-in, then press Check again.'}
      </p>
      {program === undefined ? null : (
        <div className="flex min-w-0 items-center gap-2">
          <code
            data-sign-in-command=""
            className="min-w-0 flex-1 select-all break-all rounded-input border border-border-soft bg-surface-2 px-[max(0.5rem,var(--radius-input))] py-1 text-cell text-fg"
          >
            {program}
          </code>
          <CopyButton text={program} label={`Copy the ${label} sign-in command`} write={write} />
        </div>
      )}
      <p className="m-0 text-cell leading-base text-muted" data-sign-in-phone="">
        From a phone: not yet, coming next.
      </p>
      <div>
        <Button variant="quiet" onClick={onCheck} data-sign-in-check="">
          Check again
        </Button>
      </div>
    </div>
  );
}
