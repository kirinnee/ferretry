import type { SocketDownstream } from '@ferretry/kernel/contract';

/**
 * A socket as the kernel's session layer is one: a frame waits until it is sealed, and a close THROWS AWAY what still waits. A stand-in that
 * keeps every frame at once cannot show a last word that never arrives. `stuck`: the device reads nothing any more.
 */
export function waitingSocket(
  arrived: (frame: Uint8Array) => void,
  closed: (code: number, reason: string) => void,
  stuck = false,
): SocketDownstream {
  const waiting: Uint8Array[] = [];
  const listeners = new Set<() => void>();
  return {
    send(frame) {
      waiting.push(frame as Uint8Array);
      if (!stuck)
        queueMicrotask(() => {
          const next = waiting.shift();
          if (next === undefined) return;
          arrived(next);
          for (const listener of [...listeners]) if (listeners.delete(listener)) listener();
        });
      return (frame as Uint8Array).byteLength;
    },
    close(code, reason) {
      waiting.length = 0;
      closed(code, reason);
    },
    bufferedBytes: () => waiting.reduce((sum, frame) => sum + frame.byteLength, 0),
    drained(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
