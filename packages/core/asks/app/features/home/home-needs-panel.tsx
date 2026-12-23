/**
 * The `home.needs` panel `home-needs`: with Agenda OFF, the cards a person must act on (a code or password to type, a secret to
 * allow, a sign-in to approve) as lines of a computer's first page. Its button opens that card in the Requests modal. With Agenda
 * ON it draws nothing and says 0: Agenda draws the asks, and the owner never sees two copies.
 */
import { daemonOfClient, NavIcon, NeedLine, openRequest, useAppHook, useNeeds } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { useMemo } from 'react';
import { AGENDA_PLUGIN, AGENDA_PROVIDES } from '../asks/agenda-on.ts';
import { homeRequestLines } from './home-requests.ts';
import { useRequestCards } from './use-request-cards.ts';

export const HOME_NEEDS_ID = 'asks.home-needs';

export function HomeNeeds({ daemon }: { readonly daemon: string | undefined }) {
  const agendaOn = useAppHook(daemon, AGENDA_PROVIDES, AGENDA_PLUGIN) !== undefined;
  const read = useRequestCards(daemon ?? '', daemon !== undefined && !agendaOn);
  const lines = useMemo(() => (read.status === 'ready' ? homeRequestLines(read.cards) : []), [read]);
  useNeeds(
    HOME_NEEDS_ID,
    agendaOn
      ? 0
      : read.status === 'reading'
        ? undefined
        : read.status === 'failed'
          ? { failed: 'requests' }
          : lines.length,
  );
  if (daemon === undefined || agendaOn) return null;
  return (
    <>
      {lines.map(line => (
        <NeedLine icon={<NavIcon name="key-round" />} key={line.key} title={line.title} tone={line.tone} why={line.why}>
          <Button onClick={() => openRequest({ daemon, ask: line.ask })}>{line.act}</Button>
        </NeedLine>
      ))}
    </>
  );
}

export const createHomeNeedsPanel = (client: PluginClient) => {
  const daemon = daemonOfClient(client);
  return (_props: PanelProps) => <HomeNeeds daemon={daemon} />;
};
