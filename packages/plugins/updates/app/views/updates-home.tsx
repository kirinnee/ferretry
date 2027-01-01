/**
 * Updates' two places on a computer's first page: the line in "Needs you" (`home.needs`) when this computer is behind a
 * release, and its version at the foot (`home.foot`). Both read through ONE shared read (`lib/home-read.ts`). The button
 * leads to Settings › Updates, where the update itself is started (the old notice was only a sentence).
 *
 * The same "Needs you" place also holds the ONE quiet line that offers to install Ferretry as an app: on a phone that is set up already,
 * drawn by the FIRST paired computer only (the offer is the device's), and put away for good by any answer (the shell's
 * `useInstallOffer`, shared with the setup's last page). It stands ONLY when nothing else waits for the person: every other place of
 * "Needs you" has answered with no line (none still reading, held or failed), this computer's update read is settled and there is no
 * update line. It goes away when something comes, and a place that has not spoken yet is not "nothing" (`useNeedsAnswers` holds the
 * others and the places the page waits for; this panel leaves its own id out, so it never waits for itself).
 */
import {
  daemonOfClient,
  daemonSettingsHref,
  NeedLine,
  QuietFact,
  useDevicePaired,
  useInstallOffer,
  useNeeds,
  useNeedsAnswers,
  type NeedsAnswer,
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

const OWN_ID = 'updates.updates-needs';

/** A place that said, and surely, that it draws no line: a 0, or a word with nothing drawn, held, failed or still being read. */
const saysNothing = (said: NeedsAnswer): boolean =>
  said === 0 ||
  (typeof said === 'object' &&
    said.failed === undefined &&
    said.reading !== true &&
    said.held !== true &&
    (said.drawn ?? 0) === 0 &&
    (said.asks ?? 0) === 0);

export const createNeedsPanel = (client: PluginClient) =>
  function UpdatesNeedsPanel(_props: PanelProps) {
    const read = useUpdatesHomeRead(client);
    const router = useOptionalRouter();
    const offer = useInstallOffer();
    const paired = useDevicePaired().daemons.map(machine => machine.daemon);
    const daemon = daemonOfClient(client);
    const need = read.kind === 'ok' ? updatesNeed(read.view, read.builds) : undefined;
    // What every OTHER place said (this one leaves its own id out): an undefined (not spoken yet, or reading), a line, a failure or a
    // read still out means something may wait, and the offer is not made over it.
    const others = [...useNeedsAnswers()].filter(([id]) => id !== OWN_ID);
    const nothingElseWaits =
      read.kind === 'ok' &&
      read.checking !== true &&
      read.newestFailed !== true &&
      need === undefined &&
      others.every(([, said]) => saysNothing(said));
    // The install line is this device's, so only the first paired computer draws it.
    const install =
      nothingElseWaits && offer.kind !== null && daemon !== undefined && speaksForDevice(paired, daemon)
        ? offer.kind
        : null;
    const drawn = (need === undefined ? 0 : 1) + (install === null ? 0 : 1);
    useNeeds(
      'updates.updates-needs',
      read.kind === 'reading'
        ? undefined
        : read.kind === 'failed'
          ? { failed: 'updates' }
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
    const fact = updatesFact(read.view, read.builds);
    return (
      <QuietFact tone={fact.tone} to={settingsOf(client)}>
        {fact.words}
      </QuietFact>
    );
  };
