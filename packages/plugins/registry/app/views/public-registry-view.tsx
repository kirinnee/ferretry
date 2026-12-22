import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { type DaemonlessPorts, type DaemonlessScreenProps, useFragment } from '@ferretry/app';
import { PublicRegistryPage } from '../features/public/public-page.tsx';
import { publicRegistries } from '../lib/public-registries.ts';
import { installChooser } from '../lib/choose-install.ts';
import { ChooseInstallContext } from '../features/shared/shared-item-sheet.tsx';

/** The shell strips the fragment before loading this chunk, exactly as it does for /join. */
export function createPublicRegistryScreen(ports: Pick<DaemonlessPorts, 'daemons'>) {
  return function PublicRegistryRoute({ chooseDaemon }: DaemonlessScreenProps) {
    const { arrival, take } = useFragment('registry');
    const [link, setLink] = useState<{ fragment: string; nonce: number } | null>(null);
    useEffect(() => {
      if (arrival === 0) return;
      const fragment = take();
      if (fragment !== undefined) setLink(previous => ({ fragment, nonce: (previous?.nonce ?? 0) + 1 }));
      else setLink(previous => previous ?? { fragment: '', nonce: 0 });
    }, [arrival, take]);
    const paired = useSyncExternalStore(ports.daemons.subscribe, ports.daemons.snapshot, ports.daemons.snapshot);
    const choose = useMemo(() => installChooser(chooseDaemon), [chooseDaemon]);
    if (arrival > 0 && link === null)
      return (
        <p role="status" className="m-0 p-4 text-cell text-muted">
          Opening registry…
        </p>
      );
    return (
      <ChooseInstallContext.Provider value={paired.daemons.length === 0 ? undefined : choose}>
        <PublicRegistryPage
          key={link?.nonce ?? 0}
          fragment={link?.fragment ?? ''}
          registries={publicRegistries()}
          machines={[]}
        />
      </ChooseInstallContext.Provider>
    );
  };
}
