/**
 * `skills.row` — Registries' part of each skill's row in a ferret's Skills tab: where the skill came from ("from Ines · v2"),
 * the version one of this machine's registries holds, and a ⋯ with Publish and Uninstall. Skills draws the row (name, scope,
 * Open) and offers this slot at the end of its first line; the row's registry logic is `RegistryItemRow` in its `controls`
 * form. Every row of one daemon shares ONE read of the installs and registries (`createRegistryRowsStore`), so sixteen skills
 * ask the daemon twice, not thirty-two times.
 */
import { daemonOfClient, daemonTitle, usePairedDaemons } from '@ferretry/app';
import { isSkillsRowSlotProps, type SkillsRowSlotProps } from '@ferretry/plugin-skills/contract';
import type { AppComponent, PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { RegistryItemRow } from '../features/registries/registry-item-row.tsx';
import { useRegistryRowsStore } from '../features/registries/registry-row-tools.tsx';
import {
  type RegistryRowsStore,
  createRegistryRowsStore,
  readRegistryRows,
} from '../features/registries/registry-rows-store.ts';
import { type RegistryClient, registryClientOf } from '../lib/registry-client.ts';
import { RegistryClientProvider } from '../lib/client-context.tsx';
import { daemonConnection } from '../lib/machine.ts';

function SkillsRow({
  own,
  daemon,
  store,
  skill,
}: {
  readonly own: RegistryClient;
  readonly daemon: string;
  readonly store: RegistryRowsStore;
  readonly skill: SkillsRowSlotProps;
}) {
  const read = useRegistryRowsStore(store);
  const paired = usePairedDaemons().find(entry => entry.daemon === daemon);
  const connection = daemonConnection({
    daemonId: daemon,
    daemonName: paired === undefined ? 'This machine' : daemonTitle(paired),
  });
  return (
    <RegistryClientProvider client={own}>
      <RegistryItemRow
        controls
        host={{ connection }}
        read={read}
        kind="skill"
        itemName={skill.name}
        location={{ path: skill.path, scope: skill.scope, runtimes: skill.runtimes }}
        label={skill.invocation}
        source={{ kind: 'skill', skill: skill.path }}
      />
    </RegistryClientProvider>
  );
}

/** One daemon's `skills.row` panel: built once per client, and every row it draws shares the one store. */
export const createSkillsRowPanel = (client: PluginClient): AppComponent<PanelProps> => {
  const own = registryClientOf(client);
  const store = createRegistryRowsStore(async () => await readRegistryRows(async () => own));
  return function SkillsRowPanel(props: PanelProps) {
    const daemon = daemonOfClient(client);
    return isSkillsRowSlotProps(props) && daemon !== undefined ? (
      <SkillsRow own={own} daemon={daemon} store={store} skill={props} />
    ) : null;
  };
};
