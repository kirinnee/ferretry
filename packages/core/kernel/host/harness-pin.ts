import { basename, dirname, join } from 'node:path';
import type { HostFs } from './adapters/node-fs.ts';

/**
 * Whether the folder a pinned harness file really sits in IS the folder its pin names. A plugin pinned to one path
 * (`harnessFileGrant`: Logins, `<owner home>/.claude/.credentials.json`) is judged on the REAL place the handle reaches,
 * not the spelling it asked with: `~/.claude` that is a link elsewhere is a different folder and is refused, while a
 * home that is itself reached through a link (`/home` mounted elsewhere) still holds, because only the pin's own folder
 * name is compared under the home's real path. A home that cannot be resolved holds nothing.
 */
export async function pinnedFolderHolds(fs: HostFs, pin: string, realFolder: string): Promise<boolean> {
  const folder = dirname(pin);
  const realHome = await fs.realpath(dirname(folder)).catch(() => undefined);
  return realHome !== undefined && join(realHome, basename(folder)) === realFolder;
}
