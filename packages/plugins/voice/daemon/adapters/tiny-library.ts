import { TINY_LIBRARY_PATH } from './tiny-library-path.ts';

/**
 * The bytes of TinyASR's library out of this daemon's own program (about 1.5 MB). They are looked at where they are written, like every download:
 * the bulk lane puts them on their name only when they are exactly the pin. `Bun.file`, because `node:fs` cannot open a file inside a
 * compiled binary.
 */
export async function* readTinyLibrary(path: string | undefined = TINY_LIBRARY_PATH): AsyncGenerator<Uint8Array> {
  if (path === undefined) throw new Error('this build carries no TinyASR for this machine');
  yield new Uint8Array(await Bun.file(path).arrayBuffer());
}
