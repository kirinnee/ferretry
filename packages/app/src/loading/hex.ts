/** Lower-case hex of bytes: how a client half's SHA-256 is written in the daemon's list. */
export const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
