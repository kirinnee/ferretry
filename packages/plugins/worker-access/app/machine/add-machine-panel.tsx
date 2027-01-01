/**
 * IN "ADD A MACHINE" (the remotes plugin's own dialog): may ferrets ask to run commands on the new one? A yes here makes this device's passkey
 * for worker computers, once, and puts its word into the install line the dialog shows.
 */
import { Button } from '@ferretry/app/ui';
import type { AddMachineSlotProps } from '@ferretry/plugin-remotes/contract';
import { useState } from 'react';
import type { YesPasskeyPorts } from '../lib/kept-passkey.ts';
import { Mark, useYesPasskey, WHY_SECOND } from './let-me-say-yes.tsx';

export function AddMachinePanel({
  onYesFrom,
  passkeys,
}: AddMachineSlotProps & { readonly passkeys?: () => YesPasskeyPorts }) {
  const { made, busy, failure, make } = useYesPasskey(passkeys);
  const [on, setOn] = useState(false);
  const press = async () => {
    const word = made ?? (await make());
    if (word === undefined) return;
    setOn(true);
    onYesFrom(word.text);
  };
  return (
    <section className="grid min-w-0 gap-2 border-t border-border-soft pt-3" data-worker-add="">
      <p className="m-0 text-ui font-medium text-fg">May ferrets ask to run commands on it?</p>
      {on && made !== undefined ? (
        <>
          <p className="m-0 text-ui text-muted">
            Yes. The line above now says whose yes the computer takes: yours. Each time a ferret asks, you answer with
            that passkey.
          </p>
          <Mark mark={made.mark} />
          <p className="m-0 text-meta text-faint">
            Then name it when you keep the computer connected: <code>fyw install --offer terminal</code> (more with a
            comma: <code>browser,terminal</code>).
          </p>
        </>
      ) : (
        <>
          {made === undefined ? <p className="m-0 text-ui text-muted">{WHY_SECOND}</p> : null}
          <Button
            className="justify-self-start"
            type="button"
            busy={busy}
            busyLabel="Confirming…"
            onClick={() => void press()}
            data-worker-add-yes=""
          >
            {made === undefined ? 'Yes, make the passkey' : 'Yes, with my passkey for worker computers'}
          </Button>
        </>
      )}
      {failure === null ? null : (
        <p role="alert" className="m-0 break-words text-ui text-err">
          {failure}
        </p>
      )}
    </section>
  );
}
