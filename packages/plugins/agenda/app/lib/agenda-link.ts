/**
 * THE ASK A LINK OPENS: `#agenda/A3?session=<ferret>&machine=<daemon id>` (printed by `fy plan approve` and
 * `fy account factor add`). The session is optional only because an id alone names no machine; the machine is optional
 * because a link from an older `fy` names none.
 */

import { agendaAskPath } from '../../contract/wire.ts';
import { agendaDeepLinkFromFragment } from '../shell.ts';
import { daemonHomeHref } from '../shell.ts';
import { type DaemonId, daemonId } from './machine.ts';

export interface AgendaDeepLink {
  readonly id: string;
  readonly sessionId?: string;
  readonly machine?: DaemonId;
}

/** The ask a location hash names, or `null` for any other hash (the join fragment among them): the protocol's one grammar. */
export const agendaDeepLinkFromHash = (hash: string): AgendaDeepLink | null => {
  const found = hash.startsWith('#agenda/') ? agendaDeepLinkFromFragment(hash) : null;
  if (found === null) return null;
  const { machine, ...rest } = found;
  return machine === undefined ? rest : { ...rest, machine: daemonId(machine) };
};

/**
 * Which paired machine runs the linked ferret: the machine the link names when this app has it paired, else the one whose
 * ferret list holds it. `'wait'` while a machine that might hold it has not been read yet; `undefined` when no machine does
 * (or the link names no ferret).
 */
export const machineForAgendaLink = (
  link: AgendaDeepLink,
  machines: readonly { readonly daemonId: DaemonId; readonly sessionIds: readonly string[] | null }[],
): DaemonId | 'wait' | undefined => {
  if (link.sessionId === undefined) return undefined;
  if (link.machine !== undefined && machines.some(machine => machine.daemonId === link.machine)) return link.machine;
  const held = machines.find(machine => machine.sessionIds?.includes(link.sessionId ?? '') === true);
  if (held !== undefined) return held.daemonId;
  return machines.some(machine => machine.sessionIds === null) ? 'wait' : undefined;
};

/** An ask's own page under its machine. */
export const askTargetPath = (daemon: DaemonId, ferret: string, ask: string): string =>
  `${daemonHomeHref(daemon)}${agendaAskPath(ferret, ask)}`;
