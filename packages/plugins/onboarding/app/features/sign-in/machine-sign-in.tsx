/**
 * What **Sign in** shows for a tool whose OWN CLI holds the machine's sign-in (Antigravity): the exact command, a Copy button, and
 * what to do with it. Nothing runs from here and no credential passes through Ferretry: the person runs the command in a terminal on
 * this machine, signs in there, and presses Check again. Shown only on the press.
 */
import { Button } from '@ferretry/app';
import { browserClipboardWriter, CopyButton } from '@ferretry/app/ui';
import type { ReactNode } from 'react';
import { commandWords } from './sign-in-model.ts';

const write = browserClipboardWriter();

export function MachineSignIn({
  label,
  command,
  onCheck,
}: {
  readonly label: string;
  /** The absolute command this machine resolves for the tool, or `undefined` when it could not say. */
  readonly command: string | undefined;
  readonly onCheck: () => void;
}): ReactNode {
  const words = command === undefined ? undefined : commandWords(command);
  return (
    <div className="flex min-w-0 flex-col gap-2" data-sign-in-machine="">
      <p className="m-0 text-cell leading-base text-muted">
        {words === undefined
          ? `Run ${label} by its own command in a terminal on this machine, follow its sign-in, then press Check again.`
          : 'Run this in a terminal on this machine, follow its sign-in, then press Check again.'}
      </p>
      {words === undefined ? null : (
        <div className="flex min-w-0 items-center gap-2">
          <code
            data-sign-in-command=""
            className="min-w-0 flex-1 select-all break-all rounded-input border border-border-soft bg-surface-2 px-[max(0.5rem,var(--radius-input))] py-1 text-cell text-fg"
          >
            {words}
          </code>
          <CopyButton text={words} label={`Copy the ${label} sign-in command`} write={write} />
        </div>
      )}
      <div>
        <Button variant="quiet" onClick={onCheck} data-sign-in-check="">
          Check again
        </Button>
      </div>
    </div>
  );
}
