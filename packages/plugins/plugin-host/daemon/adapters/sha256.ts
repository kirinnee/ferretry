import type { Sha256 } from '../lib/files.ts';

/** SHA-256 by the platform's own crypto. */
export const webSha256: Sha256 = async bytes =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)));
