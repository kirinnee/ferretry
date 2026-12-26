/**
 * THE NEEDS YOU PANEL (`shell.navPanels['needs-you']`, S4): the ferrets that wait on the owner, under the nav entries.
 * It is the DEVICE's, drawn once with no daemon and no client, so it lists every machine this plugin may run on
 * (`useEveryDaemon`) and reads each one's `in: 'me'` list through that machine's own runtime. A locked machine is not read.
 * The shell says which form it is drawn in (`useNavForm`): the full group in a column, an icon per ferret in a rail.
 */

import { useEveryDaemon, useNavForm, useOptionalRouter, useOverlayRoute } from '@ferretry/app';
import { useCallback, useMemo } from 'react';
import { NeedsYouGroup, type NeedsYouMore, type NeedsYouRow, NeedsYouRail } from '../features/agenda/needs-you-nav.tsx';
import { useNeedsYou } from '../hooks/use-needs-you.ts';
import { type AgendaFleet, fleetIn } from '../lib/agenda-fleet.ts';
import { ferretLabel } from '../lib/ferret-names.ts';
import { needsYouFerrets } from '../lib/needs-you-rows.ts';
import { agendaAskPath } from '../../contract/wire.ts';
import { daemonHomeHref } from '../shell.ts';

/** The panel over the half's fleet (`holder`, the half's own): its machines' runtimes are the half's. */
export function agendaNeedsYouPanel(holder: object) {
  const fleet = fleetIn(holder);
  return function AgendaNeedsYouPanel() {
    return <NeedsYou fleet={fleet} />;
  };
}

function NeedsYou({ fleet }: { readonly fleet: AgendaFleet }) {
  const reach = useEveryDaemon();
  const form = useNavForm();
  const router = useOptionalRouter();
  const open = useMemo(() => reach.filter(row => !row.locked), [reach]);
  const runtimes = useMemo(() => open.map(row => fleet.runtimeOf(row.client)), [fleet, open]);
  const needs = useNeedsYou(runtimes);
  const rows = useMemo(
    () =>
      needs
        .flatMap(({ runtime, list, names }, i): readonly NeedsYouRow[] =>
          // A held page is what this device remembers, not what waits: it is never drawn as a need.
          list.held
            ? []
            : needsYouFerrets(list.rows).map(ferret => ({
                ...ferret,
                daemonId: runtime.connection.daemonId,
                name: ferretLabel(names, ferret.ferret) ?? ferret.ferret,
                to: `${daemonHomeHref(runtime.connection.daemonId)}${agendaAskPath(ferret.ferret, ferret.first)}`,
                ...(needs.length > 1 ? { machine: open[i]?.machine ?? runtime.name } : {}),
              })),
        )
        .sort((a, b) => b.latestAt.localeCompare(a.latestAt)),
    [needs, open],
  );
  const more = useMemo(
    () =>
      needs.flatMap(({ runtime, list }, i): readonly NeedsYouMore[] =>
        list.held || typeof list.next !== 'string'
          ? []
          : [
              {
                daemonId: runtime.connection.daemonId,
                to: `${daemonHomeHref(runtime.connection.daemonId)}/agenda`,
                ...(needs.length > 1 ? { machine: open[i]?.machine ?? runtime.name } : {}),
              },
            ],
      ),
    [needs, open],
  );
  // An item opens OVER the page, and the router answers with the page under it here.
  const over = useOverlayRoute();
  const route = over ?? router?.route;
  const isActive = useCallback(
    (row: NeedsYouRow): boolean =>
      route?.kind === 'screen' &&
      route.screen.plugin === 'agenda' &&
      route.screen.id === 'agenda-ask' &&
      route.daemon === row.daemonId &&
      route.params.ferret === row.ferret,
    [route],
  );
  const onNavigate = useCallback((to: string) => router?.navigate(to), [router]);
  return form === 'rail' ? (
    <NeedsYouRail isActive={isActive} more={more} onNavigate={onNavigate} rows={rows} />
  ) : (
    <NeedsYouGroup isActive={isActive} more={more} onNavigate={onNavigate} rows={rows} />
  );
}
