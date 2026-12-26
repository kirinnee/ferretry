/**
 * Updates' two places on a computer's first page: the line in "Needs you" (`home.needs`) when this computer is behind a
 * release, and its version at the foot (`home.foot`). Both read through ONE shared read (`lib/home-read.ts`). The button
 * leads to Settings › Updates, where the update itself is started (the old notice was only a sentence).
 *
 * The same "Needs you" place also holds the ONE quiet line that offers to install Ferretry as an app, below an update line if both:
 * on a phone that is set up already, drawn by the FIRST paired computer only (the offer is the device's), and put away for good by
 * any answer (the shell's `useInstallOffer`, shared with the setup's last page). It counts as a line drawn whatever the update
 * read is doing, so the page never says all clear under it and a failed read never hides it.
 */
import {
  daemonOfClient,
  daemonSettingsHref,
  NeedLine,
  QuietFact,
  useDevicePaired,
  useInstallOffer,
  useNeeds,
  useOptionalRouter,
} from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { Download, Smartphone } from 'lucide-react';
import manifest from '../../manifest.ts';
import { useUpdatesHomeRead } from '../lib/home-read.ts';
import { updatesFact, updatesNeed } from '../lib/home-words.ts';
import { speaksForDevice } from '../lib/install-prompt.ts';

const settingsOf = (client: PluginClient): string =>
  daemonSettingsHref(daemonOfClient(client) ?? 'this', manifest.id, 'updates');

export const createNeedsPanel = (client: PluginClient) =>
  function UpdatesNeedsPanel(_props: PanelProps) {
    const read = useUpdatesHomeRead(client);
    const router = useOptionalRouter();
    const offer = useInstallOffer();
    const paired = useDevicePaired().daemons.map(machine => machine.daemon);
    const daemon = daemonOfClient(client);
    const need = read.kind === 'ok' ? updatesNeed(read.view) : undefined;
    // The install line is this device's, so only the first paired computer draws it; it is drawn whatever the update read is doing.
    const install = offer.kind !== null && daemon !== undefined && speaksForDevice(paired, daemon) ? offer.kind : null;
    const drawn = (need === undefined ? 0 : 1) + (install === null ? 0 : 1);
    useNeeds(
      'updates.updates-needs',
      read.kind === 'reading'
        ? install === null
          ? undefined
          : { reading: true, drawn }
        : read.kind === 'failed'
          ? { failed: 'updates', ...(drawn === 0 ? {} : { drawn }) }
          : read.newestFailed === true
            ? { failed: 'updates', drawn }
            : read.checking === true
              ? { reading: true, drawn }
              : drawn,
    );
    return (
      <>
        {need === undefined ? null : (
          <NeedLine icon={<Download size={17} />} title={need.title} tone="quiet" why={need.why}>
            <Button onClick={() => router?.navigate(settingsOf(client))}>Look</Button>
          </NeedLine>
        )}
        {install === null ? null : (
          <NeedLine
            icon={<Smartphone size={17} />}
            title="Install Ferretry as an app"
            tone="quiet"
            {...(install === 'ios-hint' ? { why: 'Tap Share, then Add to Home Screen.' } : {})}
          >
            {install === 'prompt' ? (
              <>
                <Button data-install-accept="" onClick={() => void offer.install()}>
                  Install
                </Button>
                <Button data-install-dismiss="" onClick={offer.dismiss}>
                  Not now
                </Button>
              </>
            ) : (
              <Button data-install-dismiss="" onClick={offer.dismiss}>
                Got it
              </Button>
            )}
          </NeedLine>
        )}
      </>
    );
  };

export const createFootPanel = (client: PluginClient) =>
  function UpdatesFootPanel(_props: PanelProps) {
    const read = useUpdatesHomeRead(client);
    if (read.kind !== 'ok') return null;
    const fact = updatesFact(read.view);
    return (
      <QuietFact tone={fact.tone} to={settingsOf(client)}>
        {fact.words}
      </QuietFact>
    );
  };
