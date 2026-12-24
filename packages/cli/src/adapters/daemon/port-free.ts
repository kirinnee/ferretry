import { createServer } from 'node:net';

/**
 * What an error code of a failed bind means, in words a person can act on. `host` is named only where it is the
 * reason. Never the error's own text: it may carry a path or an address nobody chose to show.
 */
export function bindFailureWords(code: string | undefined, host: string): string {
  switch (code) {
    case 'EADDRINUSE':
      return 'is already in use by another process';
    case 'EACCES':
      return 'cannot be used: this user is not allowed to bind it';
    case 'EADDRNOTAVAIL':
      return `cannot be used: ${host} is not an address of this computer`;
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `cannot be used: the host ${host} does not resolve`;
    default:
      return `cannot be used: the bind failed (${code ?? 'no error code'})`;
  }
}

/**
 * Why nothing could listen on `port` of `host` right now, or `undefined` when it could: a listener is opened and
 * closed at once. EVERY failed bind is a problem, not only a taken port, because the new daemon would fail the same
 * way after the old one was stopped. The gap between this look and the daemon's own bind cannot be closed (the port is
 * free again the moment the probe closes), so a pass is "free when looked at", never a promise.
 */
export async function portProblem(host: string, port: number): Promise<string | undefined> {
  return await new Promise<string | undefined>(resolve => {
    const probe = createServer();
    probe.once('error', (error: NodeJS.ErrnoException) => resolve(bindFailureWords(error.code, host)));
    probe.listen({ host, port, exclusive: true }, () => probe.close(() => resolve(undefined)));
  });
}
