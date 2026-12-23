/**
 * Where a machine's setup moves between machines: **Export settings** (a zip of its configuration files, no secrets) and
 * **Copy settings from another machine**, as a Settings tab; and the first run's "Bring your setup over?" step, which
 * offers the same Copy as its first row (the page itself is `features/import-kit/your-setup-page.tsx`).
 */

import type { AppComponent, PanelProps, SettingsProps } from '@ferretry/kernel/manifest';
import { COPY_LATER, COPY_OFFERED } from '../features/fleet/setup/copy-offered.ts';
import { CopySettings } from '../features/fleet/setup/copy-settings.tsx';
import { YourSetup } from '../features/import-kit/your-setup-page.tsx';
import { ExportSettings } from '../features/fleet/setup/export-settings.tsx';
import { useAccountChanges } from '../features/fleet/shell/apply-change-panel.tsx';
import type { MachineTabProps } from '../features/fleet/shell/machine-tab.ts';
import type { LiveRuntimesClient } from '../lib/client.ts';
import { machineSettingsView } from './machine-settings-host.tsx';

function Heading({ children }: { readonly children: string }) {
  return <h3 className="m-0 px-1 text-meta font-semibold uppercase tracking-wide text-muted">{children}</h3>;
}

/** Settings › Export & copy. */
function TransferTab({ client, machineName, machine }: MachineTabProps) {
  const changes = useAccountChanges({ client });
  return (
    <div className="fy-fleet flex min-w-0 flex-col gap-8" data-setup-transfer="">
      <ExportSettings client={client} machineName={machineName} />
      <section className="flex min-w-0 flex-col gap-3" data-copy-settings="">
        <Heading>Copy settings from another machine</Heading>
        {COPY_OFFERED ? (
          <CopySettings
            client={client}
            machineName={machineName}
            hasSetup={machine?.setUp === true}
            changes={changes}
          />
        ) : (
          <p className="m-0 px-1 text-cell leading-base text-muted" data-copy-later="">
            {COPY_LATER}
          </p>
        )}
      </section>
    </div>
  );
}

export const createTransferSettings = (client: LiveRuntimesClient): AppComponent<SettingsProps> =>
  machineSettingsView(client, props => <TransferTab {...props} />);

/** The first run's "Bring your setup over?" page. */
export const createYourSetupStep = (client: LiveRuntimesClient): AppComponent<PanelProps> =>
  machineSettingsView(client, ({ client: machineClient, machineName, machine, step }) => (
    <YourSetup client={machineClient} machineName={machineName} hasSetup={machine?.setUp === true} step={step} />
  ));
