import { Button, Dialog } from '@ferretry/app/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import type { AccountSummary } from '../../../contract/routes/index.ts';
import { ExportAccountsRequestSchema } from '../../../contract/routes/export.ts';
import type { AccountsClient } from './accounts-api.ts';

/** Selection state holds names and ticks only. The CSV lives solely in the download's short-lived Blob. */
export function AccountExportSheet({
  accounts,
  client,
}: {
  readonly accounts: readonly AccountSummary[];
  readonly client: AccountsClient;
}) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [seeds, setSeeds] = useState(false);
  const [recoveryCodes, setRecoveryCodes] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const downloadUrl = useRef<string | null>(null);
  const releaseTimer = useRef<number | null>(null);
  const cleanup = useCallback(() => {
    if (releaseTimer.current !== null) window.clearTimeout(releaseTimer.current);
    releaseTimer.current = null;
    request.current?.abort();
    request.current = null;
    if (downloadUrl.current !== null) URL.revokeObjectURL(downloadUrl.current);
    downloadUrl.current = null;
  }, []);
  const close = useCallback(() => {
    cleanup();
    setOpen(false);
    setBusy(false);
    setError(null);
  }, [cleanup]);
  useEffect(() => cleanup, [cleanup]);
  const selected = accounts.filter(account => picked.includes(account.id));
  const included = (account: AccountSummary): string =>
    [
      'name, kind, favourite and sites',
      account.username === undefined ? '' : 'username',
      account.fields.password ? 'password' : '',
      account.note === undefined ? '' : 'note',
      ...(account.extras ?? []).map(field => field.label),
      ...(seeds ? account.factors.filter(key => key.automatic).map(key => `2FA seed: ${key.label}`) : []),
      recoveryCodes && account.recoveryCodes !== undefined ? 'recovery codes (used and unused)' : '',
    ]
      .filter(part => part !== '')
      .join(' · ');
  const download = async () => {
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      const body = ExportAccountsRequestSchema.parse({ accounts: picked, seeds, recoveryCodes });
      const csv = z
        .string()
        .parse(await client.call('POST /v1/accounts/export', { body, quiet: false, signal: controller.signal }));
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      downloadUrl.current = url;
      const link = document.createElement('a');
      link.href = url;
      link.download = 'accounts.csv';
      document.body.append(link);
      link.click();
      link.remove();
      // Let the browser take ownership of the download before releasing the app's object URL.
      releaseTimer.current = window.setTimeout(() => {
        releaseTimer.current = null;
        URL.revokeObjectURL(url);
        if (downloadUrl.current === url) downloadUrl.current = null;
      }, 1_000);
      setOpen(false);
      setPicked([]);
      setSeeds(false);
      setRecoveryCodes(false);
    } catch {
      if (!controller.signal.aborted) setError('Nothing was exported. Confirm again to retry.');
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  };
  return (
    <>
      <Button type="button" className="min-h-[44px] self-start" onClick={() => setOpen(true)}>
        Export accounts…
      </Button>
      <Dialog open={open} onClose={close} title="Export accounts" closeLabel="Cancel" width="36rem">
        <div className="flex min-w-0 flex-col gap-4" data-account-export="">
          <p className="m-0 text-cell text-muted">
            Choose what goes into the file. It contains readable secrets; keep it somewhere private.
          </p>
          <fieldset className="m-0 flex min-w-0 flex-col gap-1 border-0 p-0">
            <legend className="mb-2 text-cell font-medium text-fg">Accounts</legend>
            {accounts.map(account => (
              <label key={account.id} className="flex min-h-[44px] items-start gap-3 py-2 text-cell text-fg">
                <input
                  type="checkbox"
                  className="mt-1 accent-accent"
                  disabled={busy}
                  checked={picked.includes(account.id)}
                  onChange={event =>
                    setPicked(current =>
                      event.target.checked ? [...current, account.id] : current.filter(id => id !== account.id),
                    )
                  }
                />
                <span className="min-w-0 break-words">
                  {account.label}
                  <span className="block text-meta text-muted">{account.id}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <fieldset className="m-0 flex min-w-0 flex-col gap-1 border-0 p-0">
            <legend className="mb-2 text-cell font-medium text-fg">Also include</legend>
            <label className="flex min-h-[44px] items-center gap-3 text-cell text-fg">
              <input
                type="checkbox"
                className="accent-accent"
                disabled={busy}
                checked={seeds}
                onChange={event => setSeeds(event.target.checked)}
              />
              2FA seeds
            </label>
            <label className="flex min-h-[44px] items-center gap-3 text-cell text-fg">
              <input
                type="checkbox"
                className="accent-accent"
                disabled={busy}
                checked={recoveryCodes}
                onChange={event => setRecoveryCodes(event.target.checked)}
              />
              Recovery codes (used and unused)
            </label>
          </fieldset>
          <section aria-label="Export summary" className="rounded-control border border-border p-3">
            <h4 className="m-0 text-cell font-medium text-fg">What your passkey confirms</h4>
            {selected.length === 0 ? (
              <p className="mb-0 mt-2 text-cell text-muted">Choose at least one account.</p>
            ) : (
              <ul className="mb-0 mt-2 flex flex-col gap-2 pl-4 text-cell text-fg">
                {selected.map(account => (
                  <li key={account.id} className="break-words">
                    {account.label}
                    <span className="block text-meta text-muted">{included(account)}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="mb-0 mt-3 text-meta text-muted">
              {seeds ? '2FA seeds included.' : '2FA seeds excluded.'}{' '}
              {recoveryCodes ? 'Recovery codes included.' : 'Recovery codes excluded.'}
            </p>
          </section>
          {error === null ? null : (
            <p role="alert" className="m-0 text-cell text-err">
              {error}
            </p>
          )}
          <Button
            type="button"
            className="min-h-[44px]"
            variant="primary"
            disabled={busy || selected.length === 0}
            busy={busy}
            busyLabel="Confirming…"
            onClick={() => {
              void download();
            }}
          >
            Confirm with passkey and download
          </Button>
        </div>
      </Dialog>
    </>
  );
}
