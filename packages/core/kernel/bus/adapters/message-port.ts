import type { Cancel } from '../../contract/ports/clock.ts';
import type { ByteLink } from '../lib/framed.ts';

/** The part of a `MessagePort` (a worker's `self`, a `MessageChannel` port) the bus uses. */
export interface MessagePortLike {
  postMessage(message: ArrayBuffer, transfer: ArrayBuffer[]): void;
  addEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void;
  removeEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void;
  start?(): void;
  close(): void;
}

/**
 * A message port as a byte link. A port takes every message at once (`postMessage` never waits), so a write is always
 * whole; what keeps it bounded is the engine's own caps and the credit on streams. Only binary messages are bus bytes:
 * anything else on the port is not ours and is ignored.
 *
 * DECLARED GAP: structured clone has allocated a message before this adapter sees its length, so the frame cap on a
 * port is checked on bytes already in memory. A port peer is a worker the host launched itself, never a stranger.
 */
export function messagePortLink(port: MessagePortLike): ByteLink {
  return {
    write(bytes) {
      const copy = bytes.slice();
      port.postMessage(copy.buffer, [copy.buffer]);
      return bytes.length;
    },
    onData(listener): Cancel {
      const onMessage = (event: { readonly data: unknown }): void => {
        if (event.data instanceof ArrayBuffer) listener(new Uint8Array(event.data));
      };
      port.addEventListener('message', onMessage);
      port.start?.();
      return () => port.removeEventListener('message', onMessage);
    },
    // A port is never full, so there is nothing to wait for.
    onWritable: () => () => undefined,
    onClose: () => () => undefined,
    close: () => port.close(),
  };
}
