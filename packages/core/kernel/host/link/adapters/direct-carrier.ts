/**
 * THE DIRECT CARRIER, host side: a WebSocket to the daemon's own listener at `/v1/rendezvous/<daemonId>/client`, which plays the
 * rendezvous's part, so everything above the socket is the same sealed session a relay carries (docs/relay-protocol.md §3, §15).
 * One WebSocket message is exactly one session frame, in either direction.
 *
 * The socket constructor is injected, so nothing here reaches a global: Bun's `WebSocket` in production, a loopback fake in a suite.
 */
import type { Cancel } from '../../../contract/ports/clock.ts';
import type { CarrierEnd, ClientCarrier } from '../../session/client/lib/client.ts';

/** A WebSocket's close code when the far end sent no close frame (RFC 6455 §7.4.1). */
const ABNORMAL_CLOSURE = 1006;

/** The part of a WebSocket this adapter uses. Bun's and the DOM's both satisfy it. */
export interface DirectSocket {
  binaryType: string;
  onopen: (() => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  onerror: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
}

/** The session URL on a daemon's own address: `http` becomes `ws`, `https` becomes `wss`. */
export function directLinkUrl(address: string, daemonId: string): string {
  const url = new URL(`/v1/rendezvous/${encodeURIComponent(daemonId)}/client`, address);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

/** Open the socket; answers a carrier once it is open, or `undefined` when it could not be (the next carrier is tried). */
export function dialDirect(
  address: string,
  daemonId: string,
  openSocket: (url: string) => DirectSocket,
): Promise<ClientCarrier | undefined> {
  return new Promise(resolve => {
    let socket: DirectSocket;
    try {
      socket = openSocket(directLinkUrl(address, daemonId));
    } catch {
      resolve(undefined);
      return;
    }
    // `arraybuffer` is load-bearing: a Blob's read is asynchronous, and a frame read out of order is a torn-down session.
    socket.binaryType = 'arraybuffer';
    const frames = new Set<(bytes: Uint8Array) => void>();
    const ends = new Set<(end: CarrierEnd) => void>();
    let opened = false;
    let ended = false;
    const finish = (end: CarrierEnd): void => {
      if (ended) return;
      ended = true;
      if (!opened) resolve(undefined);
      for (const listener of [...ends]) listener(end);
      frames.clear();
      ends.clear();
    };
    const add = <T>(set: Set<T>, listener: T): Cancel => {
      set.add(listener);
      return () => set.delete(listener);
    };
    socket.onopen = () => {
      opened = true;
      resolve({
        send: bytes => socket.send(bytes),
        onFrame: listener => add(frames, listener),
        onEnd: listener => add(ends, listener),
        close: (code, reason) => {
          socket.close(code, reason);
          finish({ code, reason });
        },
      });
    };
    socket.onmessage = event => {
      if (!(event.data instanceof ArrayBuffer)) return;
      const bytes = new Uint8Array(event.data);
      for (const listener of [...frames]) listener(bytes);
    };
    socket.onclose = event => {
      const abnormal = event.code === ABNORMAL_CLOSURE || event.code === 0;
      finish({ code: abnormal ? ABNORMAL_CLOSURE : event.code, reason: event.reason });
    };
    socket.onerror = () => finish({ code: ABNORMAL_CLOSURE, reason: 'the connection to the daemon failed' });
  });
}
