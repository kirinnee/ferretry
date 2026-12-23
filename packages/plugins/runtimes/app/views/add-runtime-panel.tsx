/**
 * The Add runtime form as a panel (slot `settings`, id `add-runtime`), so another page asks login, harness, model and name with the same
 * form Settings › Runtimes has. It draws no title, no back button and no page. `subject` opens it on that login; `onMade` is called with
 * the new runtime's stored name once a ferret can be started on it.
 */

import { daemonOfClient, usePairedDaemons } from '@ferretry/app';
import { Loading } from '@ferretry/app/ui';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { AddRuntimeForm } from '../features/fleet/runtimes/add-runtime.tsx';
import { useMachineData } from '../features/fleet/runtimes/machine-data.ts';
import { useAccountChanges } from '../features/fleet/shell/apply-change-panel.tsx';
import type { LiveRuntimesClient } from '../lib/client.ts';
import { machineNameShown, useMachineView } from './machine-settings-host.tsx';

export const createAddRuntimePanel = (client: LiveRuntimesClient): AppComponent<PanelProps> =>
  function AddRuntimePanel(props: PanelProps) {
    const { read } = useMachineView(client);
    const { state, data, reload } = useMachineData(client);
    const changes = useAccountChanges({ client });
    const paired = usePairedDaemons();
    const machine = read.kind === 'ready' ? read.machine : read.last;
    const onMade = (props as { readonly onMade?: unknown }).onMade;
    // Which harnesses are installed is the machine's answer: the form waits for it rather than picking one that is not here.
    if (data === null || (machine === null && read.kind === 'checking'))
      return state.kind === 'failed' ? (
        <p role="alert" className="m-0 text-ui text-warn">
          {state.sentence}
        </p>
      ) : (
        <Loading kind="page" label="Reading your logins…" />
      );
    return (
      <div className="fy-fleet min-w-0">
        <AddRuntimeForm
          {...(props.subject === undefined ? {} : { on: props.subject })}
          key={props.subject ?? ''}
          data={data}
          reload={reload}
          changes={changes}
          machine={machine}
          machineName={machineNameShown(paired, daemonOfClient(client), machine?.name)}
          online
          onMade={name => {
            if (typeof onMade === 'function') (onMade as (name: string) => void)(name);
          }}
        />
      </div>
    );
  };
