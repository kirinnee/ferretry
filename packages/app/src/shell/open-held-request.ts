import { daemonOfClient } from '../connect/daemon-of.ts';
import { openRequest } from './request-kinds.ts';

/**
 * The press of a page's "Decide" line: opens the Requests window on the ask the daemon raised for the held change, on the machine the
 * page's client talks to. Nothing is opened for a client the shell did not make or a change with no ask (it is then in Requests only).
 */
export function openHeldRequest(client: object, ask: string | undefined): void {
  const daemon = daemonOfClient(client);
  if (daemon !== undefined && ask !== undefined) openRequest({ daemon, ask });
}
