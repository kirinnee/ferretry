/** One pasted address, followed by the public sites this machine reads for Find. */
import { useEffect, useId, useRef, useState } from 'react';
import { Badge, Button, Loading, readPress } from '@ferretry/app/ui';
import { REGISTRY_SITE_ADDRESS_MAX, type RegistrySite, type SiteOffers } from '../../../contract/wire/registry-site.ts';
import { useDaemonClient } from '../../lib/client-context.tsx';
import type { DaemonConnection } from '../../lib/machine.ts';
import { relativeWords } from '../../shell.ts';
import { FailureLine } from '../registries/registry-parts.tsx';
import type { RegistryClientFactory } from '../registries/registries-api.ts';
import { secondTicker, useClock } from '../shared/use-clock.ts';
import { addSite, listSites, removeSite, siteOffers } from './sites-api.ts';
import { siteFailure } from './sites-model.ts';
import { WillInstallList } from './will-install-list.tsx';

const now = (): Date => new Date();
type Read =
  | { kind: 'loading' }
  | { kind: 'failed'; sentence: string }
  | { kind: 'ready'; sites: readonly RegistrySite[] };

export function MarketplaceSites({
  connection,
  createClient: injected,
}: {
  readonly connection: DaemonConnection;
  readonly createClient?: RegistryClientFactory;
}) {
  const routed = useDaemonClient();
  const createClient = injected ?? routed;
  const inputId = useId();
  const helpId = useId();
  const [address, setAddress] = useState('');
  const [read, setRead] = useState<Read>({ kind: 'loading' });
  const [revision, setRevision] = useState(0);
  const pressed = useRef(false);
  const locked = useRef(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  /** The address the daemon refused: Add stays grey until the address changes. */
  const [refused, setRefused] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  /** What the pasted address offers, read once and shown before it is added. */
  const [offers, setOffers] = useState<SiteOffers | null>(null);
  const clock = useClock(now, secondTicker, read.kind === 'ready' && read.sites.length > 0);
  useEffect(() => {
    void revision;
    let live = true;
    const press = readPress(pressed.current);
    pressed.current = false;
    void createClient(connection)
      .then(client => listSites(client, press))
      .then(
        answer => {
          if (live) setRead({ kind: 'ready', sites: answer.sites });
        },
        error => {
          if (live) setRead({ kind: 'failed', sentence: siteFailure(error) });
        },
      );
    return () => {
      live = false;
    };
  }, [connection, createClient, revision]);

  const refresh = (): void => {
    pressed.current = true;
    setRevision(n => n + 1);
  };
  const act = async (id?: string): Promise<void> => {
    if (locked.current) return;
    locked.current = true;
    setBusy(id ?? 'add');
    setFailure(null);
    try {
      const client = await createClient(connection);
      if (id === undefined && offers === null) {
        setOffers(await siteOffers(client, address));
        return;
      }
      if (id === undefined) {
        await addSite(client, address);
        setAddress('');
        setOffers(null);
      } else {
        await removeSite(client, id);
        setRemoving(null);
      }
      refresh();
    } catch (error) {
      setFailure(siteFailure(error));
      if (id === undefined) setRefused(address);
    } finally {
      locked.current = false;
      setBusy(null);
    }
  };

  return (
    <section className="flex min-w-0 flex-col gap-sm" aria-label="Marketplace sites" data-marketplace-sites="">
      <form
        className="flex min-w-0 flex-col gap-xs"
        onSubmit={event => {
          event.preventDefault();
          void act();
        }}
      >
        <label htmlFor={inputId} className="text-meta font-semibold text-muted">
          Marketplace site
        </label>
        <p id={helpId} className="m-0 text-meta text-muted">
          Add a public list to Find: the address of a site, or of a GitHub repository. You choose what to install.
        </p>
        <div className="flex min-w-0 items-center gap-xs">
          <input
            id={inputId}
            className="kt-input min-w-0 flex-1"
            inputMode="url"
            type="url"
            required
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            maxLength={REGISTRY_SITE_ADDRESS_MAX}
            placeholder="https://… or github.com/owner/repo"
            aria-describedby={helpId}
            value={address}
            disabled={busy !== null}
            onChange={event => {
              setAddress(event.target.value);
              setFailure(null);
              setOffers(null);
            }}
            data-site-address=""
          />
          {offers === null ? (
            <Button
              type="submit"
              variant="primary"
              busy={busy === 'add'}
              busyLabel="Reading…"
              disabled={busy !== null || address.trim() === '' || address === refused}
              data-site-add=""
            >
              See what it offers
            </Button>
          ) : null}
        </div>
        {offers === null ? null : (
          <>
            <WillInstallList offers={offers} />
            {offers.added ? (
              <p className="m-0 text-cell text-muted" data-site-already="">
                This site is already added.
              </p>
            ) : null}
            <div className="flex flex-wrap gap-xs">
              {offers.added ? null : (
                <Button
                  type="submit"
                  variant="primary"
                  busy={busy === 'add'}
                  busyLabel="Adding…"
                  disabled={busy !== null}
                  data-site-confirm=""
                >
                  Add this list
                </Button>
              )}
              <Button type="button" disabled={busy !== null} onClick={() => setOffers(null)} data-site-cancel="">
                {offers.added ? 'Close' : 'Cancel'}
              </Button>
            </div>
          </>
        )}
        {failure === null ? null : <FailureLine sentence={failure} />}
      </form>
      <div className="flex flex-wrap items-center gap-xs">
        <h4 className="m-0 flex-1 text-cell font-semibold text-fg">Added sites</h4>
        <Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={refresh}>
          Refresh sites
        </Button>
      </div>
      {read.kind === 'loading' ? (
        <Loading kind="page" label="Reading sites…" />
      ) : read.kind === 'failed' ? (
        <FailureLine sentence={read.sentence} again againLabel="Try again" onAgain={refresh} />
      ) : read.sites.length === 0 ? (
        <p className="m-0 text-meta text-muted">No marketplace sites added yet.</p>
      ) : (
        <ul className="kt-groupcard m-0 list-none p-0" aria-label="Added sites">
          {read.sites.map(site => (
            <li key={site.id} className="kt-grouprow min-w-0" data-site-row={site.id}>
              <div className="flex w-full min-w-0 flex-col gap-xs">
                <div className="flex min-w-0 flex-wrap items-center gap-xs">
                  <strong className="min-w-0 flex-1 break-all text-cell text-fg">{site.name}</strong>
                  <Badge tone={site.state === 'on' ? 'ok' : site.state === 'failed' ? 'err' : 'pend'}>
                    {site.state}
                  </Badge>
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy !== null}
                    aria-label={`Remove ${site.name}`}
                    onClick={() => setRemoving(site.id)}
                    data-site-remove=""
                  >
                    Remove
                  </Button>
                </div>
                <p className="m-0 text-meta text-muted">
                  {site.rows} servers ·{' '}
                  {site.readAt === undefined ? 'Not read yet' : `read ${relativeWords(site.readAt, clock.getTime())}`}
                </p>
                {site.note === undefined ? null : <p className="m-0 break-words text-meta text-warn">{site.note}</p>}
                {removing !== site.id ? null : (
                  <div className="flex flex-col gap-xs" role="alertdialog" aria-label={`Remove ${site.name}`}>
                    <p className="m-0 text-cell text-fg">Remove this site from Find? Copies already installed stay.</p>
                    <div className="flex flex-wrap gap-xs">
                      <Button
                        type="button"
                        variant="danger"
                        busy={busy === site.id}
                        busyLabel="Removing…"
                        disabled={busy !== null}
                        onClick={() => void act(site.id)}
                        data-site-remove-confirm=""
                      >
                        Remove site
                      </Button>
                      <Button type="button" disabled={busy !== null} onClick={() => setRemoving(null)}>
                        Keep site
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
