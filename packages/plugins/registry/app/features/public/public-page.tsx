import { useEffect, useMemo, useState } from 'react';
import { Button, Loading } from '@ferretry/app/ui';
import type { InstallHost } from '../registries/install-from-file-sheet.tsx';
import type { GuestSubscription } from '../../lib/member-keys.ts';
import { fingerprintHead } from '../../lib/member-keys.ts';
import { FailureLine } from '../registries/registry-parts.tsx';
import { SharedPage, Fingerprint } from '../shared/shared-parts.tsx';
import { SharedItemSheet, type OpenedSharedItem, type InstallMachine } from '../shared/shared-item-sheet.tsx';
import { useInstalledFromPublisher } from '../shared/shared-installs.ts';
import { StoreOfferRow } from '../shared/store-offer-row.tsx';
import type { SharedRegistryView } from '../shared/shared-controller.ts';
import { revealHidden } from '../../../contract/wire/index.ts';
import {
  parsePublicFragment,
  PUBLIC_UNAVAILABLE,
  type PublicRegistryController,
  type PublicRegistrySeed,
} from './public-registry.ts';

export type PublicRegistryPort = Pick<PublicRegistryController, 'browse' | 'openItem' | 'follow' | 'list'>;
export const PUBLIC_SUBSCRIPTIONS_HINT = 'Open an invite or public link to add a registry here.';
export function PublicRegistryPage({
  fragment,
  registries,
  machines,
  installHost,
}: {
  readonly fragment: string;
  readonly registries: PublicRegistryPort;
  readonly machines: readonly InstallMachine[];
  readonly installHost?: InstallHost;
}) {
  const seed = useMemo(() => {
    try {
      return parsePublicFragment(fragment);
    } catch {
      return undefined;
    }
  }, [fragment]);
  return (
    <SharedPage title="Public registry">
      {seed === undefined ? (
        <FailureLine sentence={PUBLIC_UNAVAILABLE} />
      ) : (
        <PublicRegistryStore
          seed={seed}
          registries={registries}
          machines={machines}
          {...(installHost === undefined ? {} : { installHost })}
        />
      )}
    </SharedPage>
  );
}

function PublicRegistryStore({
  seed,
  registries,
  machines,
  installHost,
  followed = false,
}: {
  readonly seed: PublicRegistrySeed;
  readonly registries: PublicRegistryPort;
  readonly machines: readonly InstallMachine[];
  readonly installHost?: InstallHost;
  readonly followed?: boolean;
}) {
  const [view, setView] = useState<SharedRegistryView | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [itemFailure, setItemFailure] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [following, setFollowing] = useState(followed);
  const [shown, setShown] = useState<OpenedSharedItem | null>(null);
  const [busy, setBusy] = useState(false);
  const installed = useInstalledFromPublisher(seed.daemonId, machines, installHost);
  useEffect(() => {
    let live = true;
    void tick;
    setView(null);
    setFailure(null);
    setShown(null);
    void registries.browse(seed).then(
      answer => {
        if (!live) return;
        if (answer.kind === 'ok') setView(answer.value);
        else setFailure(PUBLIC_UNAVAILABLE);
      },
      () => {
        if (live) setFailure(PUBLIC_UNAVAILABLE);
      },
    );
    void registries.list().then(
      subs => {
        if (live)
          setFollowing(
            followed || subs.some(sub => sub.daemonId === seed.daemonId && sub.registryId === seed.registryId),
          );
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [seed, registries, tick, followed]);
  const follow = async (): Promise<void> => {
    if (view === null || busy) return;
    setBusy(true);
    setItemFailure(null);
    try {
      await registries.follow(seed, view);
      setFollowing(true);
    } catch {
      setItemFailure('This registry could not be followed. Try again.');
    } finally {
      setBusy(false);
    }
  };
  const open = async (itemId: string): Promise<void> => {
    const entry = view?.manifest?.items.find(item => item.itemId === itemId);
    if (entry === undefined || view === null || busy) return;
    setBusy(true);
    setItemFailure(null);
    try {
      const result = await registries.openItem(seed, view, entry);
      if (result.kind === 'ok') setShown(result.value);
      else setItemFailure(PUBLIC_UNAVAILABLE);
    } catch {
      setItemFailure(PUBLIC_UNAVAILABLE);
    } finally {
      setBusy(false);
    }
  };
  if (failure !== null)
    return (
      <div className="flex flex-col items-start gap-sm">
        <FailureLine sentence={failure} />
        <Button type="button" className="min-h-[44px]" onClick={() => setTick(value => value + 1)} data-public-again="">
          Try again
        </Button>
      </div>
    );
  if (view === null) return <Loading kind="page" label="Reading public registry…" />;
  return (
    <section className="flex min-w-0 flex-col gap-sm" aria-label={view.name} data-public-store="">
      <div className="flex min-w-0 flex-wrap items-center gap-xs">
        <h2 className="m-0 break-words text-row font-semibold text-fg">{revealHidden(view.name)}</h2>
        <span className="fy-info-chip" data-tone="accent">
          Public
        </span>
      </div>
      <p className="m-0 text-cell text-muted">Anyone can read and install this registry. No code, no sign-in.</p>
      <p className="m-0 text-meta text-muted">Online only. Following installs nothing.</p>
      <Fingerprint head={fingerprintHead(seed.daemonId)} full={seed.daemonId} label="Publisher ID" />
      <Button
        type="button"
        className="min-h-[44px] self-start"
        disabled={following || busy}
        onClick={() => void follow()}
        data-public-follow=""
      >
        {following ? 'Following' : 'Follow'}
      </Button>
      <ul className="m-0 flex min-w-0 list-none flex-col gap-xs p-0" aria-label="Items in this public registry">
        {view.manifest?.items.map(entry => {
          const held = installed.forRegistry(seed.registryId).get(entry.itemId);
          return (
            <li key={entry.itemId}>
              <StoreOfferRow
                marker={entry.itemId}
                title={revealHidden(entry.name)}
                summary={revealHidden(entry.summary)}
                onOpen={() => void open(entry.itemId)}
                disabled={busy}
              >
                <span className="text-meta text-muted">
                  {held === undefined ? `v${entry.version}` : `v${held.version} installed`}
                </span>
                <Button
                  type="button"
                  size="sm"
                  className="min-h-[44px]"
                  disabled={busy}
                  onClick={() => void open(entry.itemId)}
                >
                  {held === undefined ? 'Install' : 'Review'}
                </Button>
              </StoreOfferRow>
            </li>
          );
        })}
      </ul>
      {view.manifest?.items.length === 0 ? (
        <p className="m-0 text-cell text-muted">There are no items here yet.</p>
      ) : null}
      {itemFailure === null ? null : <FailureLine sentence={itemFailure} />}
      {shown === null ? null : (
        <SharedItemSheet
          shown={shown}
          publisherLabel={view.name}
          machines={machines}
          {...(installHost === undefined ? {} : { installHost })}
          onClose={() => {
            setShown(null);
            installed.refresh();
          }}
        />
      )}
    </section>
  );
}

export function PublicSubscriptions({
  registries,
  machines,
  installHost,
}: {
  readonly registries: PublicRegistryPort & Pick<PublicRegistryController, 'forget'>;
  readonly machines: readonly InstallMachine[];
  readonly installHost?: InstallHost;
}) {
  const [subs, setSubs] = useState<readonly GuestSubscription[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [removing, setRemoving] = useState<GuestSubscription | null>(null);
  useEffect(() => {
    void registries.list().then(setSubs, () => undefined);
  }, [registries]);
  const forget = async (sub: GuestSubscription): Promise<void> => {
    if (removing !== null) return;
    setRemoving(sub);
    setFailure(null);
    try {
      await registries.forget(sub);
      setSubs(current => current.filter(held => held !== sub));
    } catch {
      setFailure('This registry could not be removed. Try again.');
    } finally {
      setRemoving(null);
    }
  };
  return (
    <>
      {subs.map(sub => (
        <section className="flex min-w-0 flex-col gap-sm" key={`${sub.daemonId}/${sub.registryId}`}>
          <PublicRegistryStore
            seed={sub}
            registries={registries}
            machines={machines}
            followed
            {...(installHost === undefined ? {} : { installHost })}
          />
          <Button
            type="button"
            size="sm"
            className="min-h-[44px] self-start"
            busy={removing === sub}
            busyLabel="Removing…"
            disabled={removing !== null}
            onClick={() => void forget(sub)}
          >
            Stop following
          </Button>
        </section>
      ))}
      {failure === null ? null : <FailureLine sentence={failure} />}
    </>
  );
}
