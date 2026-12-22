/**
 * What a paired machine installed from a publisher that no longer accepts this browser: each copy, named, with the one
 * sentence — "The publisher ended your access. No more updates." — and **Remove**. The copy keeps working until the person
 * removes it; showing the line removes nothing.
 *
 * It shows only on the Access refused card. A browser cannot tell a removal from a dropped connection (a relay could forge
 * the refusal), so the card above it still says "It may have revoked access" and keeps the key.
 */
import type { InstallHost } from '../registries/install-from-file-sheet.tsx';
import type { InstalledItem } from './shared-installs.ts';
import { endedAccessInstalledLine } from './shared-screens-model.ts';
import { revealHidden } from '../../../contract/wire/index.ts';
import { WithdrawnInstalled } from './withdrawn-installed.tsx';

export function EndedAccessInstalls({
  copies,
  installHost,
  onRemoved,
}: {
  readonly copies: readonly InstalledItem[];
  readonly installHost?: InstallHost;
  readonly onRemoved: () => void;
}) {
  if (copies.length === 0) return null;
  return (
    <ul className="m-0 flex min-w-0 list-none flex-col gap-xs p-0" aria-label="Installed from this publisher">
      {copies.map(copy => (
        <li
          key={`${copy.machine.name}/${copy.install.installId}`}
          className="min-w-0"
          data-ended-access-install={
            copy.install.provenance.source === 'registry' ? copy.install.provenance.itemId : ''
          }
        >
          <WithdrawnInstalled
            itemId={copy.install.installId}
            installed={copy}
            line={endedAccessInstalledLine(revealHidden(copy.name))}
            {...(installHost === undefined ? {} : { installHost })}
            onRemoved={onRemoved}
          />
        </li>
      ))}
    </ul>
  );
}
