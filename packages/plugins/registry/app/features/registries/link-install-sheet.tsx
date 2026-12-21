import { useMemo, useState } from 'react';
import type { RegistryLinkOpened, RegistryInstallTarget, RegistryInstallScope } from '../../../contract/wire/index.ts';
import { linkOriginWords } from '../../../contract/wire/provenance-words.ts';
import type { DaemonConnection } from '../../lib/machine.ts';
import { useDaemonClient } from '../../lib/client-context.tsx';
import type { InstallHost } from './install-from-file-sheet.tsx';
import { RegistrySheet } from './registry-parts.tsx';
import { MarkedText } from './registry-review-view.tsx';
import { PublicReview, PublicTargetStep } from './public-install-sheet.tsx';

/** A verified link enters the SAME target/review/Confirm/apply components as every public download. */
export function LinkInstallSheet({
  connection,
  host,
  opened,
  scopes,
  onClose,
}: {
  readonly connection: DaemonConnection;
  readonly host: InstallHost;
  readonly opened: RegistryLinkOpened;
  readonly scopes: readonly RegistryInstallScope[];
  readonly onClose: () => void;
}) {
  const routed = useDaemonClient();
  const createClient = host.createClient ?? routed;
  const locator = useMemo(
    () => ({ openedId: opened.openedId, expiresAt: opened.expiresAt }),
    [opened.openedId, opened.expiresAt],
  );
  const [target, setTarget] = useState<RegistryInstallTarget | null>(
    opened.provenance.kind === 'mcp' && scopes.includes('machine') ? { scope: 'machine' } : null,
  );
  if (opened.provenance.kind === 'mcp' && !scopes.includes('machine'))
    return (
      <RegistrySheet
        touchControls
        name="link-install"
        title="This copy needs machine permission"
        closeLabel="Close link review"
        onClose={onClose}
      >
        <p className="m-0 text-cell">
          This is an MCP setup. This device may not configure the machine; ask for a new link on a device that may.
        </p>
      </RegistrySheet>
    );
  if (target !== null)
    return (
      <PublicReview
        connection={connection}
        createClient={createClient}
        locator={locator}
        target={target}
        name={opened.provenance.name}
        isMcp={opened.provenance.kind === 'mcp'}
        queryOmitted={false}
        branchNote={undefined}
        onClose={onClose}
      />
    );
  return (
    <RegistrySheet
      touchControls
      name="link-install"
      title={opened.provenance.name}
      closeLabel="Close link review"
      onClose={onClose}
    >
      <p className="m-0 break-words text-cell text-muted">
        <MarkedText text={linkOriginWords(opened.provenance)} />
      </p>
      <p className="m-0 text-meta text-muted">
        The signer chose this name. The fingerprint identifies the signing machine.
      </p>
      <p className="m-0 text-cell text-muted">
        Review ends at {new Date(opened.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.
      </p>
      <PublicTargetStep
        connection={connection}
        host={host}
        createClient={createClient}
        machine={false}
        scopes={scopes}
        onTarget={setTarget}
      />
    </RegistrySheet>
  );
}
