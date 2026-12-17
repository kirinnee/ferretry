import { createHmac, randomBytes } from 'node:crypto';
import type { StatePort } from '@ferretry/kernel/contract';
import { WARDEN_EPISODE_KEY } from '../../contract/index.ts';

/**
 * The keyed digest the command prompts' episodes are kept under (`CommandPromptPorts.fingerprint`): HMAC-SHA256 under a random
 * 32-byte secret made once and kept in the Warden's own state (`state/warden/episode-key.json`, `0600`). The key is read once per
 * daemon, never logged and never handed to anything but the digest; a file the kernel found damaged throws (the command prompts then
 * press nothing), and is never replaced by a fresh key. The digest is 128 bits of the MAC, hex.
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
