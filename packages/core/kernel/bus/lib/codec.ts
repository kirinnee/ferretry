/**
 * THE WIRE FORM of a frame: JSON text as UTF-8. A `Uint8Array` payload (a pipe's or a PTY's output) travels as
 * `{"$b64":"…"}`, so the key `$b64` is RESERVED: a JSON body that contains it cannot be sent (`encodeFrame` answers
 * `undefined` and the engine answers `failed`), and a decoded `{"$b64": string}` is always bytes. One rule, no escape
 * layer, nothing a peer can use to make a JSON body read as bytes.
 */
const RESERVED = '$b64';

export function encodeFrame(frame: unknown): Uint8Array | undefined {
  try {
    const text = JSON.stringify(frame, (_key, value: unknown) => {
      if (value instanceof Uint8Array) return { [RESERVED]: Buffer.from(value).toString('base64') };
      if (typeof value === 'object' && value !== null && !Array.isArray(value) && RESERVED in value) {
        throw new TypeError('reserved key');
      }
      return value;
    });
    return new TextEncoder().encode(text);
  } catch {
    return undefined;
  }
}

/** The value, or `undefined` when the bytes are not JSON (the bus then closes `malformed`). */
export function decodeFrame(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes), (_key, value: unknown) => {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
      const keys = Object.keys(value);
      const encoded = (value as Record<string, unknown>)[RESERVED];
      return keys.length === 1 && keys[0] === RESERVED && typeof encoded === 'string'
        ? new Uint8Array(Buffer.from(encoded, 'base64'))
        : value;
    });
  } catch {
    return undefined;
  }
}
