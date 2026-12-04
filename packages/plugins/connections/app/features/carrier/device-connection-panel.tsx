/**
 * SETTINGS › THIS DEVICE › CONNECTION: how this device reaches each paired machine (`docs/relay-protocol.md` §15).
 *
 * The preference is this browser's, kept per machine and never sent to a daemon, so it needs no machine to be reachable:
 * this panel lists every paired machine with the same selector the machine's own Connection panel carries. It exists
 * because the machine's panel is a screen OF that machine — when a whole machine is blocked (its plugin list could not be
 * read through the carrier this device chose) the block screen links here, and the person can change the carrier from it.
 */

import type { DaemonList, PairedDaemon } from '@ferretry/app';
import { createElement, useSyncExternalStore } from 'react';
import type { CarrierPreferenceStore } from '../../lib/carrier-preference.ts';
import { settingOf } from '../../lib/carrier-preference.ts';
import { LinkModeToggle, type LinkModeToggleSource } from '../link-quality/link-mode-toggle.tsx';
import { CarrierDropsCard, type CarrierDropsSource } from './carrier-drops-card.tsx';
import { CarrierPreferenceSelector } from './carrier-preference-selector.tsx';

export interface DeviceConnectionPorts {
  readonly daemons: Pick<DaemonList, 'snapshot' | 'subscribe'>;
  readonly preferences: CarrierPreferenceStore;
  /** The sessions this browser lost; absent where nothing records them, which draws no card. */
  readonly drops?: CarrierDropsSource;
  /** This device's slow-connection switch; absent where nothing measures the link, which draws no switch. */
  readonly linkMode?: LinkModeToggleSource;
  /** Whether this build can dial WebRTC at all. */
  readonly webrtc: boolean;
}

const machineName = (daemon: PairedDaemon): string => daemon.machine;

/** Whether the carrier set stored for this machine names a tunnel. */
const publishesTunnel = (daemon: PairedDaemon): boolean =>
  daemon.carriers.some(carrier => (carrier as { kind?: unknown } | null)?.kind === 'tunnel');

export function DeviceConnectionPanel({ daemons, preferences, drops, linkMode, webrtc }: DeviceConnectionPorts) {
  const list = useSyncExternalStore(daemons.subscribe, daemons.snapshot, daemons.snapshot);
  const chosen = useSyncExternalStore(
    listener => preferences.subscribe(() => listener()),
    preferences.snapshot,
    preferences.snapshot,
  );
  // The slow-connection switch is this device's own, not a machine's: with the last machine unpaired the section still
  // draws it, or a device left on Always on would have no way to switch it off (the banner's Change lands here).
  const paired = list.daemons.length > 0;
  if (!paired && linkMode === undefined) return null;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="device-connection-heading" data-device-connection="">
      <h3 id="device-connection-heading" className="m-0 text-row font-semibold text-fg">
        Connection
      </h3>
      <p className="m-0 text-cell leading-base text-muted">
        {paired
          ? 'How this device reaches each machine. It is kept on this device only.'
          : 'No machine is paired with this device. These settings are kept on this device only.'}
      </p>
      {list.daemons.map(daemon =>
        createElement(CarrierPreferenceSelector, {
          key: daemon.daemon,
          legend: machineName(daemon),
          value: settingOf(chosen[daemon.daemon]),
          onChange: value =>
            value === 'default' ? preferences.reset(daemon.daemon) : preferences.set(daemon.daemon, value),
          // The set this device stores for the machine says whether a tunnel is published: with none, "Tunnel only" is greyed.
          availability: { webrtc, tunnelPublished: publishesTunnel(daemon) },
        }),
      )}
      {linkMode === undefined ? null : <LinkModeToggle source={linkMode} />}
      {drops === undefined
        ? null
        : list.daemons.map(daemon => (
            <CarrierDropsCard key={daemon.daemon} log={drops} daemonId={daemon.daemon} machine={machineName(daemon)} />
          ))}
    </section>
  );
}
