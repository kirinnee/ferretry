import { createServer } from 'node:net';

/**
 * Whether nothing holds `port` on `host` right now: a listener is opened and closed at once. A host that cannot be bound
 * for another reason than the port being taken (`EADDRNOTAVAIL`, `EACCES`) is not "taken": the daemon's own bind is the
 * judge of that, so only `EADDRINUSE` answers no.
 */
export async function portIsFree(host: string, port: number): Promise<boolean> {
  return await new Promise<boolean>(resolve => {
    const probe = createServer();
    probe.once('error', (error: NodeJS.ErrnoException) => resolve(error.code !== 'EADDRINUSE'));
    probe.listen({ host, port, exclusive: true }, () => probe.close(() => resolve(true)));
  });
}
