import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  HOME_HREF,
  useFragment,
  usePairedDaemons,
  type DaemonlessPorts,
  type DaemonlessScreenProps,
  type DeviceViewProps,
} from '@ferretry/app';
import { browserDownloadTab } from './download-link-state.ts';
import { defaultDownloadStore, downloadLinkNetwork } from '../lib/download-link-network.ts';
import { installChooser } from '../lib/choose-install.ts';
import { sharedMembers } from '../lib/members.ts';
import { OpenDownloadLink } from '../features/registries/open-download-link.tsx';

export function createDownloadLinkScreen(ports: Pick<DaemonlessPorts, 'daemons'>) {
  return function DownloadRoute({ navigate, chooseDaemon }: DaemonlessScreenProps) {
    const arrival = useFragment('get');
    const [fragment, setFragment] = useState<string | undefined>();
    const [tab] = useState(browserDownloadTab);
    const [network] = useState(downloadLinkNetwork);
    const paired = useSyncExternalStore(ports.daemons.subscribe, ports.daemons.snapshot, ports.daemons.snapshot);
    const choose = useMemo(() => installChooser(chooseDaemon), [chooseDaemon]);
    useEffect(() => {
      if (arrival.arrival > 0) {
        const taken = arrival.take();
        if (taken !== undefined) setFragment(taken);
      }
    }, [arrival.arrival, arrival.take]);
    const knownName = useCallback(
      async (publisher: string) =>
        (await sharedMembers().list()).find(subscription => subscription.daemonId === publisher)?.ownLabel,
      [],
    );
    return (
      <OpenDownloadLink
        {...(fragment === undefined ? {} : { fragment })}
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
  const paired = usePairedDaemons();
  useEffect(() => {
    const tab = browserDownloadTab();
    const entry = tab.read();
    if (entry?.state !== 'seed' || entry.pairingFrom === undefined || paired.length <= entry.pairingFrom) return;
    tab.pairing();
    navigate('/get');
  }, [paired.length, navigate]);
  return null;
}
