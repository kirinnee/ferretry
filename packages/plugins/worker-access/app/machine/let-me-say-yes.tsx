/**
 * WHOSE YES A COMPUTER TAKES. The page makes a passkey for worker computers and shows the word the computer is told. The word holds no secret,
 * but it goes through a clipboard: the computer shows the same short signs, and the one look that compares them makes it this person's.
 */
import { Button, browserClipboardWriter, CopyButton } from '@ferretry/app/ui';
import { useState } from 'react';
import { browserPasskeys, type YesPasskeyPorts } from '../lib/kept-passkey.ts';
import { type MadePasskey, makeYesPasskey } from '../lib/make-passkey.ts';
import { sentenceOf } from '../lib/yes.ts';

/** The one line on why there is a second passkey. */
export const WHY_SECOND =
  'This makes a second passkey, for worker computers only. The computer itself checks it, so nobody can say yes in your place, not even this machine.';

/** The word of this device's passkey, making one on a press where there is none. */
export function useYesPasskey(passkeys: () => YesPasskeyPorts = browserPasskeys) {
  const [made, setMade] = useState<MadePasskey | undefined>(() => passkeys().store.read()?.key);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const make = async (): Promise<MadePasskey | undefined> => {
    const ports = passkeys();
    setBusy(true);
    setFailure(null);
    try {
      const word = await makeYesPasskey(ports);
      setMade(word);
      return word;
    } catch (cause) {
      setFailure(sentenceOf(cause, ports.origin));
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  return { made, busy, failure, make };
}

/** The signs to compare. */
export function Mark({ mark }: { readonly mark: string }) {
  return (
    <p className="m-0 text-ui text-muted" data-worker-key-mark="">
      The computer then shows these signs and asks whether they are the same:{' '}
      <span className="whitespace-nowrap font-mono font-semibold text-fg">{mark}</span>
    </p>
  );
}

export function LetMeSayYes({ passkeys }: { readonly passkeys?: () => YesPasskeyPorts }) {
  const { made, busy, failure, make } = useYesPasskey(passkeys);
  const line = made === undefined ? undefined : `fyw yes-from ${made.text}`;
  return (
    <div className="grid min-w-0 gap-2" data-worker-say-yes="">
      {line === undefined || made === undefined ? (
        <>
          <p className="m-0 text-ui text-muted">{WHY_SECOND}</p>
          <Button
            className="justify-self-start"
            type="button"
            busy={busy}
            busyLabel="Confirming…"
            onClick={() => void make()}
            data-worker-make-passkey=""
          >
            Make the passkey
          </Button>
        </>
      ) : (
        <>
          <p className="m-0 text-ui text-muted">Run this on the computer:</p>
          <div className="flex min-w-0 items-start gap-2">
            <code className="block min-w-0 flex-1 select-all break-all rounded-control border border-border bg-surface p-2 font-mono text-meta">
              {line}
            </code>
            <CopyButton text={line} label="Copy the line" write={browserClipboardWriter()} touch />
          </div>
          <Mark mark={made.mark} />
          <p className="m-0 text-meta text-faint">
            With <code>sudo</code> before it, only root there can change whose yes counts. Without, a command that ran
            there once could.
          </p>
        </>
      )}
      {failure === null ? null : (
        <p role="alert" className="m-0 break-words text-ui text-err">
          {failure}
        </p>
      )}
    </div>
  );
}
