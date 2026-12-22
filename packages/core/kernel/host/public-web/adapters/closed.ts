import type { Socket } from 'node:net';
const endings = new WeakMap<Socket, Promise<void>>();

/**
 * Register before destroy: a permit follows the actual close EVENT, not the request's earlier error event.
 * The promise this socket was first asked for is answered before anything is read off the socket: `socket.closed` turns
 * true when the socket is destroyed, a turn BEFORE its 'close' listeners run, so a read of it first handed the permit
 * on while the old socket was still counted open (a fifth socket under four permits, seen under load).
 */
export function socketEnded(socket: Socket | null | undefined): Promise<void> {
  if (socket === undefined || socket === null) return Promise.resolve();
  const seen = endings.get(socket);
  if (seen !== undefined) return seen;
  // A socket nobody registered at dial time: closed already means there is no later event to wait for.
  if (socket.closed) return Promise.resolve();
  const ended = new Promise<void>(resolve => socket.once('close', () => resolve()));
  endings.set(socket, ended);
  return ended;
}
