/**
 * THE AGENDA OUTBOX'S BACKGROUND HOST. The shell mounts this ONCE PER PAIRED DAEMON at the frame root, outside the router,
 * so an answer saved while the machine could not be reached goes out when it can — after a reload too, with no Agenda page
 * open. It draws nothing. It offers the fleet this machine's BACKGROUND client to send through when no page has made the
 * machine's own (a call to a locked machine waits for its unlock and never raises a prompt) and tries again at the moments an answer could now get
 * through: the browser comes back online, and this machine's event feed comes live (the bus reopened, the machine answers).
 *
 * Nothing can be sent twice by it: every entry travels under the request id it was saved with, so an answer the machine
 * already has is answered from its first result (`replayed: true`).
 */

import { type BackgroundViewProps, usePairedDaemons } from '@ferretry/app';
import { useEffect } from 'react';
import { type AgendaFleet, fleetIn } from '../../lib/agenda-fleet.ts';
import { daemonId } from '../../lib/machine.ts';

/** Wires one daemon's outbox host: the sender it offers, and the moments that make the outbox try again. Returns the way to stop. */
export const hostAgendaOutbox = (fleet: AgendaFleet, { daemon, client }: BackgroundViewProps): (() => void) => {
  const id = daemonId(daemon);
  const withdraw = fleet.offerBackground(id, client);
  const live = client.feed?.subscribeLive(isLive => {
    fleet.answers.replies.connected(id, isLive);
    if (isLive) void fleet.answers.outbox.drainDaemon(id);
  });
  return () => {
    live?.();
    // Nobody says any more how the machine stands: nothing is held up by the last word.
    fleet.answers.replies.connected(id, true);
    withdraw();
  };
};

/** The host view over the half's fleet (`holder`, the half's own). */
export function agendaOutboxHost(holder: object) {
  const fleet = fleetIn(holder);
  return function AgendaOutboxHost({ daemon, client }: BackgroundViewProps): null {
    useEffect(() => hostAgendaOutbox(fleet, { daemon, client }), [daemon, client]);
    // The machine makes some answers' ids of who gives them, so the ferret's chat needs this device's name there.
    const deviceId = usePairedDaemons().find(each => each.daemon === daemon)?.deviceId;
    useEffect(() => fleet.answers.calledAt(daemonId(daemon), deviceId), [daemon, deviceId]);
    return null;
  };
}
