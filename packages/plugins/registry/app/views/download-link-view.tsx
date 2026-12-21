import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  HOME_HREF,
  useFragment,
  usePairedDaemons,
  useRouter,
  useReportUnsaved,
  type DaemonlessPorts,
  type DaemonlessScreenProps,
  type DeviceViewProps,
} from '@ferretry/app';
import { browserDownloadTab } from './download-link-state.ts';
import { pendingDownloadAfterPair } from '../lib/download-link-tab.ts';
import { downloadOpening } from '../lib/download-opening.ts';
import type { DownloadLinkTab } from '../lib/download-link-tab.ts';
import { defaultDownloadStore, downloadLinkNetwork } from '../lib/download-link-network.ts';
import { installChooser } from '../lib/choose-install.ts';
import { sharedMembers } from '../lib/members.ts';
import { OpenDownloadLink } from '../features/registries/open-download-link.tsx';
import { parseLinkFragment } from '../../contract/wire/index.ts';

export function createDownloadLinkScreen(ports: Pick<DaemonlessPorts, 'daemons'>) {
  return function DownloadRoute({ navigate, chooseDaemon }: DaemonlessScreenProps) {
    const arrival = useFragment('get');
    const [received, setReceived] = useState(0);
    const [invalid, setInvalid] = useState(false);
    const [tab] = useState(browserDownloadTab);
    const [network] = useState(downloadLinkNetwork);
    const paired = useSyncExternalStore(ports.daemons.subscribe, ports.daemons.snapshot, ports.daemons.snapshot);
    const choose = useMemo(() => installChooser(chooseDaemon), [chooseDaemon]);
    useEffect(() => {
      if (arrival.arrival > 0) {
        const taken = arrival.take();
        if (taken !== undefined) {
          try {
            tab.seed(parseLinkFragment(taken));
            setInvalid(false);
          } catch {
            tab.clear();
            setInvalid(true);
          }
          // Keep only a non-secret arrival number in React; the raw fragment is never a prop or retained state.
          setReceived(arrival.arrival);
        }
      }
    }, [arrival.arrival, arrival.take, tab]);
    const knownName = useCallback(
      async (publisher: string) =>
        (await sharedMembers().list()).find(subscription => subscription.daemonId === publisher)?.ownLabel,
      [],
    );
    if (arrival.arrival > received)
      return (
        <p role="status" className="m-0 p-4 text-cell text-muted">
          Opening link…
        </p>
      );
    return (
      <OpenDownloadLink
        key={received}
        invalid={invalid}
        tab={tab}
        network={network}
        defaultStore={defaultDownloadStore()}
        pairedCount={paired.daemons.length}
        choose={choose}
        knownName={knownName}
        onPair={() => navigate('/pair')}
        onClose={() => navigate(HOME_HREF)}
      />
    );
  };
}

/** Pairing receives no link seed. Its completion returns to /get using only this tab's pending marker. */
export function DownloadLinkPairReturn({ navigate }: DeviceViewProps) {
  const tab = browserDownloadTab();
  const paired = usePairedDaemons();
  const { route } = useRouter();
  const atMachineHome = route.kind === 'daemon-home';
  useEffect(() => {
    const tab = browserDownloadTab();
    const entry = tab.read();
    if (!pendingDownloadAfterPair(entry, paired.length, atMachineHome)) return;
    tab.pairing();
    navigate('/get');
  }, [paired.length, atMachineHome, navigate]);
  return <DownloadOpeningGuard tab={tab} />;
}

/** Mounted by the device slot across route changes, so reload/close stays guarded until the opaque id is saved. */
export function DownloadOpeningGuard({ tab }: { readonly tab: DownloadLinkTab }) {
  useSyncExternalStore(
    tab.subscribe,
    () => tab.arrival,
    () => tab.arrival,
  );
  const owner = downloadOpening(tab);
  const opening = useSyncExternalStore(owner.subscribe, owner.snapshot, owner.snapshot);
  useReportUnsaved(opening.busy || opening.retry);
  return null;
}
