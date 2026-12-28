/**
 * THE `gh` OF THIS COMPUTER, under the account a project is linked to. Ferretry fetches it by itself, so there is nothing to press and
 * mostly nothing to read: how far the download is while it runs, and why it did not work, with "Try again". With `gh` in its place it
 * draws nothing.
 *
 * Nobody asked for the read, so it opens no passkey prompt; one that fails claims nothing.
 */
import { useRead } from '@ferretry/app';
import { endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useMemo, useState } from 'react';
import { type GhProgram, GhProgramEndpoints } from '../../../contract/index.ts';

/** How often it is read again: a download moves, a failure is tried again by the daemon, and a project just linked starts one. */
const LOOK_AGAIN_MS: Readonly<Record<GhProgram['state'], number | undefined>> = {
  here: undefined,
  unknown: undefined,
  none: 5_000,
  getting: 2_000,
  failed: 15_000,
};

export function GhProgramLine({ client }: { readonly client: PluginClient }): ReactNode {
  const api = useMemo(() => endpointsClient(GhProgramEndpoints, client), [client]);
  const read = useRead(call => api.program({ ...call, quiet: true }), [api], {
    every: value => (value === undefined ? undefined : LOOK_AGAIN_MS[value.state]),
    onReturn: true,
  });
  const [busy, setBusy] = useState(false);
  const program = read.value;
  if (program?.state === 'getting')
    return (
      <p className="m-0 text-ui text-muted" data-gh-program="getting" role="status">
        Getting gh for your ferrets: {program.receivedMb} of {program.totalMb} MB.
      </p>
    );
  if (program?.state !== 'failed') return null;
  const again = async (): Promise<void> => {
    setBusy(true);
    // A press that failed changes nothing on the screen: the reason that stands there is still true.
    await api.again().catch(() => undefined);
    read.reload();
    setBusy(false);
  };
  return (
    <div className="grid min-w-0 justify-items-start gap-sm" data-gh-program="failed">
      <p className="m-0 min-w-0 break-words text-ui text-warn" role="status">
        Ferrets cannot open pull requests yet, because gh is not here. {program.reason} Ferretry tries again by itself.
      </p>
      <button className="kt-btn" disabled={busy} onClick={() => void again()} type="button">
        Try again
      </button>
    </div>
  );
}
