/** A copy of one item and a registry invitation grant different things. Name each before either route. */
import { useState } from 'react';
import { Button } from '@ferretry/app/ui';
import type { OwnedRegistry, RegistryLinkPreviewRequest } from '../../../contract/wire/index.ts';
import type { DaemonConnection } from '../../lib/machine.ts';
import type { RegistryClientFactory } from './registries-api.ts';
import { RegistrySheet } from './registry-parts.tsx';
import { DownloadLinkSheet } from './download-link-sheet.tsx';
import { ShareSheet } from './share-sheet.tsx';

export function ShareChoiceSheet({
  connection,
  createClient,
  label,
  selection,
  registries,
  allRegistries = registries,
  onClose,
  onChanged,
}: {
  readonly connection: DaemonConnection;
  readonly createClient?: RegistryClientFactory;
  readonly label: string;
  /** Absent for a registry: a whole registry cannot be a public download today. */
  readonly selection?: RegistryLinkPreviewRequest;
  readonly registries: readonly OwnedRegistry[];
  readonly allRegistries?: readonly OwnedRegistry[];
  readonly onClose: () => void;
  readonly onChanged?: () => void;
}) {
  const [copying, setCopying] = useState(false);
  const [inviting, setInviting] = useState<OwnedRegistry | null>(null);
  if (copying && selection !== undefined)
    return (
      <DownloadLinkSheet
        connection={connection}
        createClient={createClient}
        selection={selection}
        label={label}
        onClose={onClose}
        onChanged={onChanged}
      />
    );
  if (inviting !== null)
    return (
      <ShareSheet
        connection={connection}
        createClient={createClient}
        registry={inviting}
        registries={allRegistries}
        onClose={onClose}
        onChanged={onChanged}
      />
    );
  return (
    <RegistrySheet name="share-choice" title={`Share ${label}`} closeLabel="Close sharing choices" onClose={onClose}>
      {selection === undefined ? (
        <p className="m-0 text-cell text-muted">
          Invite people to read this registry. To send a public copy, share one item inside it.
        </p>
      ) : (
        <section className="kt-panel flex min-w-0 flex-col gap-xs p-panel">
          <p className="m-0 text-cell text-muted">
            Send one frozen copy. The reader gets this item and no registry membership.
          </p>
          <div>
            <Button type="button" variant="primary" onClick={() => setCopying(true)} data-share-send-copy="">
              Send a copy
            </Button>
          </div>
        </section>
      )}
      {registries.map(registry => (
        <section key={registry.id} className="kt-panel flex min-w-0 flex-col gap-xs p-panel">
          <p className="m-0 text-cell text-muted">
            An invite gives access to every item in {registry.name}, including future updates.
          </p>
          <div>
            <Button type="button" onClick={() => setInviting(registry)} data-share-invite-registry="">
              Invite to {registry.name}
            </Button>
          </div>
        </section>
      ))}
      {selection === undefined || registries.length > 0 ? null : (
        <p className="m-0 text-meta text-muted">To invite someone to a registry, publish this item in one first.</p>
      )}
    </RegistrySheet>
  );
}
