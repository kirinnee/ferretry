/**
 * An installed item its publisher withdrew, on a store page: the sentence, and **Remove** with the ordinary one-confirm
 * uninstall ("Uninstall ‹item› from ‹place›?"). It needs no passkey. The copy keeps working until the person removes it,
 * unless it carries a code plugin: that is parked, and the sentence says so.
 */
import { useState } from 'react';
import { Button, useBusyAction } from '@ferretry/app/ui';
import { revealHidden } from '../../../contract/wire/index.ts';
import { useDaemonClient } from '../../lib/client-context.tsx';
import { FailureLine } from '../registries/registry-parts.tsx';
import type { InstallHost } from '../registries/install-from-file-sheet.tsx';
import { installRefusal } from '../registries/registry-install-model.ts';
import { removeRegistryInstall } from '../registries/registry-installs-api.ts';
import type { InstalledItem } from './shared-installs.ts';
import { withdrawnInstalledLine } from './shared-screens-model.ts';

export function WithdrawnInstalled({
  itemId,
  installed,
  installHost,
  line,
  onRemoved,
}: {
  readonly itemId: string;
  readonly installed: InstalledItem;
  /** Said instead of the withdrawn sentence: the same copy, the same Remove, another reason (access ended). */
  readonly line?: string;
  readonly installHost?: InstallHost;
  readonly onRemoved: () => void;
}) {
  const routed = useDaemonClient();
  const createClient = installHost?.createClient ?? routed;
  const [confirming, setConfirming] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const remove = useBusyAction(async () => {
    setFailure(null);
    try {
      const { install, machine } = installed;
      await removeRegistryInstall(await createClient(machine.connection), install.target.scope, install.installId);
      setConfirming(false);
      onRemoved();
    } catch (error) {
      setFailure(installRefusal(error).sentence);
    }
  });
  const name = revealHidden(installed.name);
  return (
    <div className="flex min-w-0 flex-col items-start gap-xs" data-withdrawn-installed-row={itemId}>
      <p className="m-0 break-words text-meta text-muted" data-shared-withdrawn-installed={itemId}>
        {line ?? withdrawnInstalledLine(name, installed.install.codePlugin === true)}
      </p>
      {confirming ? (
        <fieldset className="m-0 flex min-w-0 flex-col items-start gap-xs border-0 p-0" aria-label="Remove it">
          <p className="m-0 break-words text-cell font-semibold text-fg">
            Uninstall {name} from {installed.install.destination}?
          </p>
          <div className="flex flex-wrap gap-xs">
            <Button
              type="button"
              size="sm"
              variant="danger"
              busy={remove.spinner}
              busyLabel="Uninstalling…"
              disabled={remove.pending}
              onClick={() => void remove.run()}
              data-withdrawn-remove-yes=""
            >
              Uninstall it
            </Button>
            <Button type="button" size="sm" disabled={remove.pending} onClick={() => setConfirming(false)}>
              Keep it
            </Button>
          </div>
        </fieldset>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="min-h-[44px]"
          onClick={() => setConfirming(true)}
          data-withdrawn-remove=""
        >
          Remove
          <span className="sr-only"> {name}</span>
        </Button>
      )}
      {failure === null ? null : <FailureLine sentence={failure} />}
    </div>
  );
}
