import type { Socket } from 'node:net';

export interface Destination {
  readonly host: string;
  readonly port: number;
}

/**
 * Reads from `socket` until `ready` says how many bytes of what has arrived it needs (a head, a reply), then PAUSES it,
 * so the rest stays for whoever splices next. Rejects when the stream ends, errors or stays quiet for `timeoutMs` first.
 */
export function readUntil(
  socket: Socket,
  ready: (buffer: Buffer) => number | undefined,
  timeoutMs: number,
): Promise<{ readonly head: Buffer; readonly rest: Buffer }> {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const finish = (error?: Error, used?: number): void => {
      socket.off('data', onData).off('error', onEnd).off('close', onEnd).setTimeout(0).pause();
      if (error !== undefined || used === undefined) reject(error ?? new Error('closed'));
      else resolve({ head: buffer.subarray(0, used), rest: buffer.subarray(used) });
    };
    const onData = (chunk: Buffer): void => {
      buffer = Buffer.concat([buffer, chunk]);
      const used = ready(buffer);
      if (used !== undefined) finish(undefined, used);
    };
    const onEnd = (): void => finish(new Error('the connection ended'));
    socket.on('data', onData).once('error', onEnd).once('close', onEnd).setTimeout(timeoutMs, onEnd);
    socket.resume();
  });
}

/** Both directions at once, byte for byte, as each chunk arrives: no buffering, no framing. One end going ends both. */
export function splice(a: Socket, b: Socket, pending?: { readonly toA?: Buffer; readonly toB?: Buffer }): void {
  for (const socket of [a, b]) socket.setNoDelay(true);
  const end = (): void => {
    a.destroy();
    b.destroy();
  };
  a.on('error', end).on('close', end);
  b.on('error', end).on('close', end);
  if (pending?.toA !== undefined && pending.toA.length > 0) a.write(pending.toA);
  if (pending?.toB !== undefined && pending.toB.length > 0) b.write(pending.toB);
  a.pipe(b);
  b.pipe(a);
}
