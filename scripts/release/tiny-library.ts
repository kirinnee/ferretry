/**
 * WHICH BUILD OF TINYASR'S LIBRARY EACH COMPILE TARGET EMBEDS (`packages/plugins/voice/native/tinyasr/`). A release cross-compiles every target on one
 * Linux runner, so the target's own file goes in, never the build machine's. A target we ship with no library, or a file that is not its pin,
 * FAILS the build: a daemon that carries the wrong bytes would only say so on somebody's computer.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TINY_TARGETS } from '../../packages/plugins/voice/daemon/lib/tiny/catalog.ts';

const FOLDER = join(import.meta.dir, '../../packages/plugins/voice/native/tinyasr');

/** The absolute path of the target's library, its bytes checked. `host`: the machine that compiles, spelled as a Bun target, for a build with no target (Nix). */
export function tinyLibraryFor(
  target: string | undefined,
  host: string,
  read: (path: string) => Uint8Array = path => readFileSync(path),
): string {
  const key = (target ?? host).replace(/^bun-/u, '').replace(/-(baseline|modern)$/u, '');
  const found = TINY_TARGETS.find(candidate => candidate.key === key);
  if (found === undefined) throw new Error(`no TinyASR library is built for ${target ?? host}`);
  const path = join(FOLDER, found.file);
  const bytes = read(path);
  if (bytes.length !== found.bytes || createHash('sha256').update(bytes).digest('hex') !== found.sha256)
    throw new Error(`${found.file} is not the TinyASR library daemon/lib/tiny/catalog.ts names`);
  return path;
}

/** The module that replaces `daemon/adapters/tiny-library-path.ts` in a compiled daemon. */
export const tinyLibraryModule = (path: string): string =>
  `import library from ${JSON.stringify(path)} with { type: 'file' };\nexport const TINY_LIBRARY_PATH = library;\n`;
