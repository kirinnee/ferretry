/**
 * Updates' two places on a computer's first page: the line in "Needs you" (`home.needs`) when this computer is behind a
 * release, and its version at the foot (`home.foot`). Both read through ONE shared read (`lib/home-read.ts`). The button
 * leads to Settings › Updates, where the update itself is started (the old notice was only a sentence).
 */
import { daemonOfClient, daemonSettingsHref, NeedLine, QuietFact, useNeeds, useOptionalRouter } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { Download } from 'lucide-react';
import manifest from '../../manifest.ts';
import { useUpdatesHomeRead } from '../lib/home-read.ts';
import { updatesFact, updatesNeed } from '../lib/home-words.ts';

const settingsOf = (client: PluginClient): string =>
  daemonSettingsHref(daemonOfClient(client) ?? 'this', manifest.id, 'updates');

export const createNeedsPanel = (client: PluginClient) =>
  function UpdatesNeedsPanel(_props: PanelProps) {
    const read = useUpdatesHomeRead(client);
    const router = useOptionalRouter();
    const need = read.kind === 'ok' ? updatesNeed(read.view) : undefined;
    useNeeds(
      'updates.updates-needs',
      read.kind === 'reading'
        ? undefined
        : read.kind === 'failed'
          ? { failed: 'updates' }
          : read.newestFailed === true
            ? { failed: 'updates', drawn: need === undefined ? 0 : 1 }
            : read.checking === true
              ? { reading: true, drawn: need === undefined ? 0 : 1 }
              : need === undefined
                ? 0
                : 1,
    );
    if (need === undefined) return null;
    return (
      <NeedLine icon={<Download size={17} />} title={need.title} tone="quiet" why={need.why}>
        <Button onClick={() => router?.navigate(settingsOf(client))}>Look</Button>
      </NeedLine>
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
