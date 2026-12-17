/**
 * WebSocket (RFC 6455) as pure byte functions and one incremental reader.
 *
 * The daemon reaches `codex app-server` through `codex app-server proxy --sock <path>`, a raw byte pipe to the
 * server's unix socket, so WE speak the WebSocket protocol over its stdin and stdout: an HTTP upgrade, then frames.
 * Nothing here touches a pipe, a clock or a random source: the caller supplies the handshake key and every
 * frame's masking key (a client's frames must be masked, with a fresh unpredictable key each).
 *
 * The reader is a client's reader: server frames are unmasked, may arrive in any number of pieces, may be
 * fragmented (with control frames between the fragments), and are held to the protocol — a violation ends the
 * reader with a `protocol-error` carrying the close code the peer should be sent, and everything after it is ignored.
 */
import { createHash } from 'node:crypto';

export const WS_OPCODE = { continuation: 0x0, text: 0x1, binary: 0x2, close: 0x8, ping: 0x9, pong: 0xa } as const;

/** The GUID RFC 6455 §1.3 mixes into the accept key. */
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** A message larger than this is refused (close 1009). The app-server's own messages are far smaller. */
const WS_MAX_MESSAGE_BYTES = 16 * 1024 * 1024;

/** The response head of an upgrade may not be longer than this. */
export const WS_MAX_HEAD_BYTES = 16 * 1024;

const MASK_BYTES = 4;
const MAX_CONTROL_PAYLOAD = 125;

const utf8 = new TextEncoder();

// ── encoding (client → server) ──────────────────────────────────────────────────────────────────────────────────────

/**
 * One masked client frame. `maskKey` is 4 fresh random bytes. A control frame (close, ping, pong) may carry at most 125
 * bytes and may not be split.
 */
export function encodeFrame(opcode: number, payload: Uint8Array, maskKey: Uint8Array, fin = true): Uint8Array {
  if (maskKey.length !== MASK_BYTES) throw new RangeError('a masking key is exactly 4 bytes');
  if (opcode >= 0x8 && (payload.length > MAX_CONTROL_PAYLOAD || !fin))
    throw new RangeError('a control frame is at most 125 bytes and cannot be fragmented');
  const length = payload.length;
  const lengthBytes = length < 126 ? 0 : length <= 0xffff ? 2 : 8;
  const out = new Uint8Array(2 + lengthBytes + MASK_BYTES + length);
  const view = new DataView(out.buffer);
  out[0] = (fin ? 0x80 : 0) | opcode;
  if (lengthBytes === 0) out[1] = 0x80 | length;
  else if (lengthBytes === 2) {
    out[1] = 0x80 | 126;
    view.setUint16(2, length);
  } else {
    out[1] = 0x80 | 127;
    view.setBigUint64(2, BigInt(length));
  }
  const at = 2 + lengthBytes;
  out.set(maskKey, at);
  for (let i = 0; i < length; i += 1)
    out[at + MASK_BYTES + i] = (payload[i] as number) ^ (maskKey[i % MASK_BYTES] as number);
  return out;
}

export const encodeText = (text: string, maskKey: Uint8Array): Uint8Array =>
  encodeFrame(WS_OPCODE.text, utf8.encode(text), maskKey);

export const encodePing = (payload: Uint8Array, maskKey: Uint8Array): Uint8Array =>
  encodeFrame(WS_OPCODE.ping, payload, maskKey);

/** The answer to a ping: the same payload. */
export const encodePong = (payload: Uint8Array, maskKey: Uint8Array): Uint8Array =>
  encodeFrame(WS_OPCODE.pong, payload, maskKey);

/** A close frame. The reason is cut to fit the 125-byte control limit (2 bytes of them are the code). */
export function encodeClose(code: number, reason: string, maskKey: Uint8Array): Uint8Array {
  const room = MAX_CONTROL_PAYLOAD - 2;
  const words = utf8.encode(reason).subarray(0, room);
  const payload = new Uint8Array(2 + words.length);
  new DataView(payload.buffer).setUint16(0, code);
  payload.set(words, 2);
  return encodeFrame(WS_OPCODE.close, payload, maskKey);
}

// ── the upgrade handshake ───────────────────────────────────────────────────────────────────────────────────────────

/** The `Sec-WebSocket-Accept` value a server must answer `key` with. */
export const acceptKeyFor = (key: string): string =>
  createHash('sha1')
    .update(key + WS_GUID)
    .digest('base64');

/** The HTTP request that opens a WebSocket. `key` is 16 fresh random bytes, base64 (the caller makes it). */
export function upgradeRequest(options: {
  readonly host: string;
  readonly path: string;
  readonly key: string;
}): string {
  return [
    `GET ${options.path} HTTP/1.1`,
    `Host: ${options.host}`,
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Key: ${options.key}`,
    'Sec-WebSocket-Version: 13',
    '',
    '',
  ].join('\r\n');
}

export type WsUpgradeResult =
  | { readonly type: 'need-more' }
  /** `rest` is whatever followed the response head: the first frame bytes. */
  | { readonly type: 'accepted'; readonly rest: Uint8Array }
  | { readonly type: 'refused'; readonly reason: string };

const HEAD_END = new Uint8Array([13, 10, 13, 10]);

function indexOfHeadEnd(bytes: Uint8Array): number {
  for (let i = 0; i + HEAD_END.length <= bytes.length; i += 1) {
    if (bytes[i] === 13 && bytes[i + 1] === 10 && bytes[i + 2] === 13 && bytes[i + 3] === 10) return i;
  }
  return -1;
}

/**
 * Read the server's answer to {@link upgradeRequest}. Everything received so far is passed each time (the answer may
 * arrive in pieces); `need-more` means the head is not complete yet. Only a 101 with the right accept key is `accepted`.
 */
export function readUpgradeResponse(received: Uint8Array, key: string): WsUpgradeResult {
  const end = indexOfHeadEnd(received);
  if (end < 0) {
    return received.length > WS_MAX_HEAD_BYTES
      ? { type: 'refused', reason: 'the upgrade response head is too long' }
      : { type: 'need-more' };
  }
  if (end > WS_MAX_HEAD_BYTES) return { type: 'refused', reason: 'the upgrade response head is too long' };
  const [statusLine = '', ...lines] = new TextDecoder().decode(received.subarray(0, end)).split('\r\n');
  const status = /^HTTP\/1\.1 (\d{3})/u.exec(statusLine)?.[1];
  if (status !== '101')
    return { type: 'refused', reason: `the server answered ${status ?? 'something that is not HTTP'}, not 101` };
  const headers = new Map<string, string>();
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon > 0) headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }
  if (headers.get('upgrade')?.toLowerCase() !== 'websocket')
    return { type: 'refused', reason: 'the answer is not a WebSocket upgrade' };
  if (headers.get('sec-websocket-accept') !== acceptKeyFor(key))
    return { type: 'refused', reason: 'the accept key is wrong' };
  return { type: 'accepted', rest: received.subarray(end + HEAD_END.length) };
}

// ── decoding (server → client) ──────────────────────────────────────────────────────────────────────────────────────

export type WsMessage =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'binary'; readonly bytes: Uint8Array }
  | { readonly type: 'ping'; readonly payload: Uint8Array }
  | { readonly type: 'pong'; readonly payload: Uint8Array }
  /** The peer closed. `code` is absent when the frame carried none. */
  | { readonly type: 'close'; readonly code?: number; readonly reason: string }
  /** The peer broke the protocol: send a close with `code` and stop reading. */
  | { readonly type: 'protocol-error'; readonly code: number; readonly reason: string };

const concat = (parts: readonly Uint8Array[], total: number): Uint8Array => {
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

/** Incremental reader of server frames. Feed it bytes as they arrive; it returns every message they completed. */
export class WsReader {
  #pending: Uint8Array = new Uint8Array(0);
  #fragments: Uint8Array[] = [];
  #fragmentBytes = 0;
  #fragmentKind: 'text' | 'binary' | undefined;
  #over = false;
  readonly #maxMessageBytes: number;

  constructor(maxMessageBytes: number = WS_MAX_MESSAGE_BYTES) {
    this.#maxMessageBytes = maxMessageBytes;
  }

  /** True after a close or a protocol error: the reader ignores everything more. */
  get over(): boolean {
    return this.#over;
  }

  push(chunk: Uint8Array): WsMessage[] {
    if (this.#over) return [];
    this.#pending =
      this.#pending.length === 0 ? chunk : concat([this.#pending, chunk], this.#pending.length + chunk.length);
    const out: WsMessage[] = [];
    while (!this.#over) {
      const message = this.#next();
      if (message === undefined) break;
      if (message === 'continue') continue;
      out.push(message);
      if (message.type === 'close' || message.type === 'protocol-error') this.#over = true;
    }
    return out;
  }

  #fail(code: number, reason: string): WsMessage {
    return { type: 'protocol-error', code, reason };
  }

  /** The next message; `'continue'` for a frame that only extended a fragmented one; `undefined` when more bytes are needed. */
  #next(): WsMessage | 'continue' | undefined {
    const buf = this.#pending;
    if (buf.length < 2) return undefined;
    const b0 = buf[0] as number;
    const b1 = buf[1] as number;
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    if ((b0 & 0x70) !== 0) return this.#fail(1002, 'a reserved bit is set');
    if ((b1 & 0x80) !== 0) return this.#fail(1002, 'a server frame must not be masked');
    let length = b1 & 0x7f;
    let at = 2;
    if (length === 126) {
      if (buf.length < 4) return undefined;
      length = new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint16(2);
      at = 4;
    } else if (length === 127) {
      if (buf.length < 10) return undefined;
      const big = new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getBigUint64(2);
      if (big >> 63n !== 0n) return this.#fail(1002, 'the length has its top bit set');
      if (big > BigInt(this.#maxMessageBytes)) return this.#fail(1009, 'the message is too large');
      length = Number(big);
      at = 10;
    }
    const control = opcode >= 0x8;
    if (control && (!fin || length > MAX_CONTROL_PAYLOAD))
      return this.#fail(1002, 'a control frame is split or too long');
    if (!control && this.#fragmentBytes + length > this.#maxMessageBytes)
      return this.#fail(1009, 'the message is too large');
    if (buf.length < at + length) return undefined;
    const payload = buf.slice(at, at + length);
    this.#pending = buf.subarray(at + length);
    return control ? this.#control(opcode, payload) : this.#data(opcode, fin, payload);
  }

  #control(opcode: number, payload: Uint8Array): WsMessage {
    if (opcode === WS_OPCODE.ping) return { type: 'ping', payload };
    if (opcode === WS_OPCODE.pong) return { type: 'pong', payload };
    if (opcode !== WS_OPCODE.close) return this.#fail(1002, 'an unknown control opcode');
    if (payload.length === 0) return { type: 'close', reason: '' };
    if (payload.length === 1) return this.#fail(1002, 'a close frame with a half code');
    const code = new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getUint16(0);
    const reason = this.#decode(payload.subarray(2));
    return reason === undefined ? this.#fail(1007, 'the close reason is not UTF-8') : { type: 'close', code, reason };
  }

  #data(opcode: number, fin: boolean, payload: Uint8Array): WsMessage | 'continue' {
    if (opcode === WS_OPCODE.continuation) {
      if (this.#fragmentKind === undefined) return this.#fail(1002, 'a continuation with nothing to continue');
    } else if (opcode === WS_OPCODE.text || opcode === WS_OPCODE.binary) {
      if (this.#fragmentKind !== undefined) return this.#fail(1002, 'a new message began inside a fragmented one');
      this.#fragmentKind = opcode === WS_OPCODE.text ? 'text' : 'binary';
    } else return this.#fail(1002, 'an unknown data opcode');
    this.#fragments.push(payload);
    this.#fragmentBytes += payload.length;
    if (!fin) return 'continue';
    const whole =
      this.#fragments.length === 1 ? (this.#fragments[0] as Uint8Array) : concat(this.#fragments, this.#fragmentBytes);
    const kind = this.#fragmentKind;
    this.#fragments = [];
    this.#fragmentBytes = 0;
    this.#fragmentKind = undefined;
    if (kind === 'binary') return { type: 'binary', bytes: whole };
    const text = this.#decode(whole);
    return text === undefined ? this.#fail(1007, 'a text message is not UTF-8') : { type: 'text', text };
  }

  /** UTF-8 or `undefined`: a text message with a bad byte is a protocol error, never a replacement character. */
  #decode(bytes: Uint8Array): string | undefined {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return undefined;
    }
  }
}
