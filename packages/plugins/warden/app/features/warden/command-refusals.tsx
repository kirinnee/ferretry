import { useCallback, useState } from 'react';
import { readView, useWardenPoll } from '../../hooks/use-warden-poll.ts';
import type { DaemonConnection } from '../../lib/machine.ts';
import type { WardenClientFactory } from '../../lib/warden-client-context.tsx';

/** The masked refusal and its owner-only act stay together in Activity, on this daemon alone. */
export function CommandRefusals({
  connection,
  createClient,
}: {
  readonly connection: DaemonConnection;
  readonly createClient: WardenClientFactory;
}) {
  const [revision, refresh] = useState(0);
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<string>();
  const read = useCallback(
    async (daemon: DaemonConnection) => (await (await createClient(daemon)).commandRefusals?.()) ?? [],
    [createClient],
  );
  const state = useWardenPoll(connection, read, { revision });
  const rows = readView(state);
  if (state.status === 'loading' || rows?.length === 0) return null;
  const allow = async (refusal: string) => {
    setPending(refusal);
    setError(undefined);
    try {
      const client = await createClient(connection);
      if (client.overruleCommand === undefined) throw new Error('Allow once is unavailable on this daemon.');
      await client.overruleCommand(refusal);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The permission could not be saved.');
    } finally {
      setPending(undefined);
      refresh(value => value + 1);
    }
  };
  return (
    <section aria-label="Command refusal activity" className="flex min-w-0 flex-col gap-sm">
      <h3 className="m-0 text-ui font-semibold">Command refusals</h3>
      {state.status === 'error' || state.status === 'stale' ? (
        <p role="status" className="m-0 text-meta text-muted">
          Command refusals could not be refreshed.
        </p>
      ) : null}
      {error === undefined ? null : (
        <p role="alert" className="m-0 text-meta">
          {error}
        </p>
      )}
      <ul className="m-0 flex list-none flex-col divide-y divide-border-soft p-0">
        {(rows ?? []).map(row => (
          <li key={row.id} className="flex min-w-0 flex-wrap items-center gap-sm py-sm">
            <span className="text-meta text-muted">{row.ferret}</span>
            <code className="min-w-0 flex-1 whitespace-pre-wrap break-all text-meta">{row.command}</code>
            {row.state === 'refused' ? (
              <button
                type="button"
                className="kt-btn kt-btn--sm"
                disabled={pending !== undefined || state.status !== 'ready'}
                onClick={() => void allow(row.id)}
              >
                Allow once
              </button>
            ) : row.state === 'allowed' && row.told === false ? (
              <span className="flex items-center gap-sm">
                <span className="text-meta text-muted">Allowed · the ferret could not be told yet</span>
                <button
                  type="button"
                  className="kt-btn kt-btn--sm"
                  disabled={pending !== undefined || state.status !== 'ready'}
                  onClick={() => void allow(row.id)}
                >
                  Tell the ferret again
                </button>
              </span>
            ) : (
              <span className="text-meta text-muted">
                {row.state === 'masked'
                  ? 'Hidden text: it cannot be allowed'
                  : row.state === 'allowed'
                    ? 'Allowed once · 15 minutes'
                    : row.state === 'used'
                      ? 'Allowance spent'
                      : row.state === 'pressed'
                        ? 'Yes pressed'
                        : row.until === undefined
                          ? 'Expired'
                          : 'Expired unused'}
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
