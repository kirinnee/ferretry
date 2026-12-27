import { lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { ANTIGRAVITY_TOKEN_FILE } from '../../contract/index.ts';

/**
 * The cheap look at THIS COMPUTER's own agy sign-in, asking the same thing a start asks: the one file a start links
 * (`ANTIGRAVITY_TOKEN_FILE`, the unified name, never the older one), as a regular file with exactly one name (the kernel's
 * `credentialFileRefusal` measure) and not empty. It names the file only: it is never opened and nothing of it is returned. Anything
 * else (no file, the old name alone, a dangling link, a folder, an empty file, a second name) is `unknown`, not `no`: agy keeps its tokens
 * in the OS keyring on macOS, where there is no file to see, and the page then says it cannot tell.
 */
export async function hostTokenSeen(home: string = homedir()): Promise<'yes' | 'unknown'> {
  try {
    const found = await lstat(`${home}/${ANTIGRAVITY_TOKEN_FILE}`);
    return found.isFile() && found.nlink === 1 && found.size > 0 ? 'yes' : 'unknown';
  } catch {
    return 'unknown';
  }
}
