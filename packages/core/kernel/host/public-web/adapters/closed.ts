import type { Socket } from 'node:net';
const endings = new WeakMap<Socket, Promise<void>>();

/** Register before destroy: a permit follows the actual close event, not the request's earlier error event. */
export function socketEnded(socket: Socket | null | undefined): Promise<void> {
  if (socket === undefined || socket === null || socket.closed) return Promise.resolve();
  const seen = endings.get(socket);
  if (seen !== undefined) return seen;
  const ended = new Promise<void>(resolve => socket.once('close', () => resolve()));
  endings.set(socket, ended);
  return ended;
}
