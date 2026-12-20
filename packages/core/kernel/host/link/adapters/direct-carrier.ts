/**
 * THE DIRECT CARRIER, host side: a WebSocket to the daemon's own listener at `/v1/rendezvous/<daemonId>/client`, which plays the
 * rendezvous's part, so everything above the socket is the same sealed session a relay carries (docs/relay-protocol.md §3, §15).
 * One WebSocket message is exactly one session frame, in either direction.
 *
 * The socket constructor is injected, so nothing here reaches a global: Bun's `WebSocket` in production, a loopback fake in a suite.
 */
import { z } from 'zod';
import {
  decodeFrame,
  FRAME_KINDS,
  RELAY_PROTOCOL_ID,
  SESSION_CLOSE_CODES,
  utf8Text,
} from '../../session/wire/index.ts';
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

const Control = z.discriminatedUnion('t', [
  z.object({ t: z.literal('ready'), protocol: z.literal(RELAY_PROTOCOL_ID), limits: z.object({}).passthrough() }),
  z.strictObject({
    t: z.enum(['closed', 'error']),
    code: z.number().int().min(4000).max(4999),
    reason: z.string().max(200),
  }),
]);

const AbortEnd = z.object({ code: z.number().int().min(4000).max(4999), reason: z.string() });

/** Open the socket; answers a carrier once it is open, or `undefined` when it could not be (the next carrier is tried). */
export function dialDirect(
  address: string,
  daemonId: string,
  openSocket: (url: string) => DirectSocket,
  signal?: AbortSignal,
): Promise<ClientCarrier | undefined> {
  if (signal?.aborted) return Promise.resolve(undefined);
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
      signal?.removeEventListener('abort', abort);
      if (!opened) resolve(undefined);
      for (const listener of [...ends]) listener(end);
      frames.clear();
      ends.clear();
    };
    const add = <T>(set: Set<T>, listener: T): Cancel => {
      set.add(listener);
      return () => set.delete(listener);
    };
    const abort = (): void => {
      const parsed = AbortEnd.safeParse(signal?.reason);
      const end = parsed.success
        ? parsed.data
        : { code: SESSION_CLOSE_CODES.protocolError, reason: 'the host cancelled its dial' };
      socket.close(end.code, end.reason);
      finish(end);
    };
    signal?.addEventListener('abort', abort, { once: true });
    socket.onopen = () => undefined;
    const accept = (sessionId: NonNullable<ClientCarrier['sessionId']>): void => {
      opened = true;
      signal?.removeEventListener('abort', abort);
      resolve({
        sessionId,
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
      if (ended || !(event.data instanceof ArrayBuffer)) return;
      const bytes = new Uint8Array(event.data);
      const decoded = decodeFrame(bytes);
      if (decoded.ok && decoded.frame.kind === FRAME_KINDS.control) {
        let control: z.infer<typeof Control> | undefined;
        try {
          const parsed = Control.safeParse(JSON.parse(utf8Text(decoded.frame.payload) ?? ''));
          if (parsed.success) control = parsed.data;
        } catch {
          /* An unreadable control has no authority over a session. */
        }
        if (!opened && control?.t === 'ready' && decoded.frame.sequence === 0) {
          accept(decoded.frame.sessionId);
          return;
        }
        if (control?.t === 'closed' || control?.t === 'error') {
          finish({ code: control.code, reason: control.reason });
          socket.close(control.code);
          return;
        }
        socket.close(SESSION_CLOSE_CODES.protocolError, 'unreadable carrier control');
        finish({ code: SESSION_CLOSE_CODES.protocolError, reason: 'unreadable carrier control' });
        return;
      }
      if (!opened) {
        socket.close(SESSION_CLOSE_CODES.protocolError, 'the carrier did not assign a session');
        finish({ code: SESSION_CLOSE_CODES.protocolError, reason: 'the carrier did not assign a session' });
        return;
      }
      for (const listener of [...frames]) listener(bytes);
    };
    socket.onclose = event => {
      const abnormal = event.code === ABNORMAL_CLOSURE || event.code === 0;
      finish({ code: abnormal ? ABNORMAL_CLOSURE : event.code, reason: event.reason });
    };
    socket.onerror = () => finish({ code: ABNORMAL_CLOSURE, reason: 'the connection to the daemon failed' });
    if (signal?.aborted) abort();
  });
}
