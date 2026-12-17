import { createHmac, randomBytes } from 'node:crypto';
import type { StatePort } from '@ferretry/kernel/contract';
import { WARDEN_EPISODE_KEY } from '../../contract/index.ts';

/**
 * The keyed digest the command prompts' episodes are kept under (`CommandPromptPorts.fingerprint`): HMAC-SHA256 under a random
 * 32-byte secret made once and kept in the Warden's own state (`state/warden/episode-key.json`, `0600`). The key is read once per
 * daemon, never logged and never handed to anything but the digest. A file the kernel found damaged throws here (the command
 * prompts then press nothing, and each goes to the notice path) and is never replaced by a fresh key: the file is declared
 * `narrower`, so the damage stops nothing else of the Warden, and `update` answers it (never `undefined`) rather than handing the
 * transform an empty file to mint over. The kernel journals which file is damaged and why. The digest is
 * 128 bits of the MAC, hex.
 */
export function episodeFingerprint(
  state: StatePort,
  random: () => Uint8Array = () => randomBytes(32),
): (text: string) => Promise<string> {
  let key: Promise<Buffer> | undefined;
  const load = async (): Promise<Buffer> => {
    const kept = await state.update(
      WARDEN_EPISODE_KEY,
      current => current ?? { format: 1 as const, key: Buffer.from(random()).toString('hex') },
    );
    if (!kept.ok) throw new Error(kept.error.sentence);
    return Buffer.from(kept.value.key, 'hex');
  };
  return async text => {
    key ??= load().catch((error: unknown) => {
      key = undefined;
      throw error;
    });
    return createHmac('sha256', await key)
      .update(text)
      .digest('hex')
      .slice(0, 32);
  };
}
