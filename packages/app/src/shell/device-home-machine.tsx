/**
 * SETTINGS › THIS DEVICE › PLUGINS ON THIS DEVICE: which machine may change the whole app, and whether this device uses
 * its plugin layout. Kept in this browser, never on a machine, and never settable by a machine's data. One paired machine
 * is home with nothing to choose; with several, none is home until the person picks one.
 */
import { SettingGroup, SettingRow, SettingSwitch } from '../compose/setting-row.tsx';
import { SelectBox } from '../ui/select-box.tsx';
import { distinctDaemonName } from '../daemons/machine-names.ts';
import { useSyncExternalStore } from 'react';
import { useRuntimeVersion, useShell } from './context.tsx';

export function HomeMachineSettings() {
  const { runtime } = useShell();
  useRuntimeVersion(runtime);
  useSyncExternalStore(runtime.home.subscribe, runtime.home.version);
  const machines = runtime.daemons.groups().flatMap(group => group.daemons);
  const everyone = runtime.daemons.snapshot().daemons;
  const home = runtime.home.get();
  if (machines.length === 0) return null;
  const homeName = machines.find(entry => entry.daemon === home);
  return (
    <SettingGroup label="Plugins on this device" settingId="home-machine">
      {machines.length > 1 ? (
        <SettingRow
          settingId="home-machine-choice"
          name="Home machine"
          hint={
            homeName === undefined
              ? 'None chosen: no machine may add an overlay or a layout to this app'
              : `${distinctDaemonName(homeName, everyone)} may add an overlay or a layout to this app`
          }
          explanation="Only the home machine can add an overlay or a layout to the whole app, and only if you pick it here. Other machines' plugins still add panels, menu rows and text changes for the ferrets on that machine. Removing or unpairing the home machine takes its overlay and layout away."
          control={() => (
            // A list, not a row of buttons: a long machine name or many machines never grows a control into many lines.
            <SelectBox
              label="Home machine"
              onChange={choice => runtime.home.choose(choice === NONE ? undefined : choice)}
              options={[
                { value: NONE, label: 'None' },
                ...machines.map(entry => ({ value: entry.daemon, label: distinctDaemonName(entry, everyone) })),
              ]}
              value={home ?? NONE}
            />
          )}
        />
      ) : null}
      <SettingRow
        settingId="plugin-layout"
        name="Use the plugin layout"
        hint={
          home === undefined
            ? 'Needs a home machine'
            : runtime.home.layoutOn()
              ? 'The home machine’s layout fills the main area when it offers one'
              : 'Off: the normal layout'
        }
        explanation="When this is on and the home machine's plugin offers a layout, the main area draws that layout's views instead of the page. The machine list, Settings and “Use normal layout” stay outside it and always work, and a layout that is slow, broken or revoked falls back to the normal layout by itself."
        control={labelId => (
          <SettingSwitch
            checked={runtime.home.layoutOn()}
            disabled={home === undefined}
            labelledBy={labelId}
            onChange={on => runtime.home.setLayoutOn(on)}
          />
        )}
      />
    </SettingGroup>
  );
}

const NONE = '__none__';
