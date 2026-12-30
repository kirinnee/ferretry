import { fileURLToPath } from 'node:url';
import { tinyTargetFor } from '../lib/tiny/catalog.ts';

/**
 * WHERE OUR BUILD OF TINYASR'S LIBRARY IS, for the machine this runs on: in a source checkout the file itself. A compiled daemon carries ONE, its own
 * target's: `scripts/release/compile-executable.ts` puts an import of that file in the place of this whole module.
 */
const target = tinyTargetFor(process.platform, process.arch);
export const TINY_LIBRARY_PATH: string | undefined =
  target === undefined ? undefined : fileURLToPath(new URL(`../../native/tinyasr/${target.file}`, import.meta.url));
