import { ActionRow, Button, Dialog, SetupNote } from '@ferretry/app/ui';
import { useEffect, useState } from 'react';
import { SecretListSchema, RemovedSecretSchema, type SecretList } from '@ferretry/core-vault/contract';
import type { PoolEntry } from '../../contract/index.ts';
import { type CallClient, otherProxiesUsing, reasonOf } from '../lib/proxies-config.ts';
import type { Outcome } from './outcome.tsx';

/** What the person must know before ticking: a recipe is named as one; any other user of the sign-in is named by its origin. */
const stopsWorking = (origin: string): string => {
  const recipe = /secretEnvironment\.(.+)$/u.exec(origin)?.[1];
  return recipe === undefined
    ? `“${origin}” uses this sign-in and will stop working if you delete it.`
    : `The recipe “${recipe}” will stop working if you delete this sign-in.`;
};

/** Another pool proxy that names the same sign-in. */
const proxyStops = (proxy: string): string => `The proxy “${proxy}” will stop working if you delete this sign-in.`;

/** A person's explicit optional deletion, through the existing owner Secrets routes; no plugin cleanup authority. */
export function ProxyRemove({
  client,
  name,
  entry,
  poolText,
  remove,
  close,
}: {
  readonly client: CallClient;
  readonly name: string;
  readonly entry: PoolEntry | undefined;
  /** The pool file as the page read it: where the other proxies that name the same sign-in are found. */
  readonly poolText: string;
  readonly remove: () => Promise<Outcome>;
  readonly close: () => void;
}) {
  const names = [
    ...new Set(
      [entry?.username, entry?.password].flatMap(reference => {
        const match = /^\$\{secret:(PROXY_POOL_[A-Z0-9_]+)\}$/u.exec(reference ?? '');
        return match === null ? [] : [match[1]!];
      }),
    ),
  ];
  const [listing, setListing] = useState<SecretList | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [alsoDelete, setAlsoDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (names.length === 0) return;
    let live = true;
    client
      .call('GET /v1/secrets')
      .then(answer => {
        const checked = SecretListSchema.parse(answer);
        if (checked.health !== 'ready' || checked.marksProblem !== undefined)
          throw new Error('Secret use could not be checked. Remove only the proxy, or check Secrets first.');
        if (live) setListing(checked);
      })
      .catch(cause => {
        if (live) setProblem(reasonOf(cause));
      });
    return () => {
      live = false;
    };
  }, [client, names.length]);

  // One sentence per other proxy and per recipe, however many of this proxy's sign-in names it uses.
  const recipes = [
    ...otherProxiesUsing(poolText, name, names).map(proxyStops),
    ...new Set(
      listing === null
        ? []
        : listing.references
            .filter(reference => names.includes(reference.name))
            .map(reference => stopsWorking(reference.origin)),
    ),
  ];

  const confirm = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      const result = await remove();
      if (result.kind === 'refused') {
        setProblem(result.sentence);
        return;
      }
      if (result.kind !== 'saved' || !alsoDelete) {
        close();
        return;
      }
      // This client is the person at the app boundary: each existing delete keeps its own capability and step-up check.
      for (const secret of names) {
        try {
          RemovedSecretSchema.parse(await client.call('DELETE /v1/secrets/:name', { params: { name: secret } }));
        } catch (cause) {
          const failure =
            typeof cause === 'object' && cause !== null ? (cause as { status?: unknown; code?: unknown }) : undefined;
          if (failure?.status !== 404 || failure.code !== 'unknown_secret') throw cause;
        }
      }
      close();
    } catch (cause) {
      setProblem(reasonOf(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      title={`Remove ${name}?`}
      onClose={close}
      dismissible={!busy}
      width="30rem"
      footer={
        <ActionRow
          secondary={
            <Button type="button" size="lg" disabled={busy} onClick={close}>
              Cancel
            </Button>
          }
          primary={
            <Button
              type="button"
              size="lg"
              variant="destructive"
              disabled={busy}
              data-proxy-remove-confirm=""
              onClick={() => void confirm()}
            >
              {busy ? 'Removing…' : 'Remove proxy'}
            </Button>
          }
        />
      }
    >
      <div className="flex flex-col gap-3">
        <p className="m-0 text-ui text-fg">Remove this proxy from the pool.</p>
        {names.length === 0 ? null : (
          <>
            <label className="flex min-h-[44px] items-start gap-2 text-ui text-fg">
              <input
                type="checkbox"
                className="mt-1"
                data-proxy-remove-sign-in=""
                checked={alsoDelete}
                disabled={busy || listing === null}
                onChange={event => setAlsoDelete(event.target.checked)}
              />
              <span className="min-w-0 [overflow-wrap:anywhere]">Also delete its sign-in ({names.join(', ')})</span>
            </label>
            <p className="m-0 text-cell text-muted">
              Without this tick, its credentials stay in Secrets until you delete them there. Deleting a sign-in cannot
              be undone. Runtimes and MCP servers are not checked: anything else that uses these names will stop
              working.
            </p>
            {listing === null ? (
              <p className="m-0 text-cell text-muted">
                {problem === null
                  ? 'Checking sign-in names…'
                  : 'Sign-in deletion is unavailable until its use can be checked.'}
              </p>
            ) : (
              names.map(secret => (
                <div key={secret} className="min-w-0 text-cell text-muted [overflow-wrap:anywhere]">
                  {listing.secrets.some(row => row.name === secret && row.scope === undefined && row.everyTerminal) ? (
                    <p className="m-0">{secret} is marked “In every terminal”. Deleting it also removes that mark.</p>
                  ) : null}
                </div>
              ))
            )}
            {recipes.length === 0 ? null : recipes.length === 1 ? (
              <p className="m-0 text-cell text-muted [overflow-wrap:anywhere]">{recipes[0]}</p>
            ) : (
              <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-cell text-muted [overflow-wrap:anywhere]">
                {recipes.map(recipe => (
                  <li key={recipe}>{recipe}</li>
                ))}
              </ul>
            )}
          </>
        )}
        {problem === null ? null : (
          <SetupNote live tone="warn" name="proxy-owner-remove-refusal">
            {problem}
          </SetupNote>
        )}
      </div>
    </Dialog>
  );
}
