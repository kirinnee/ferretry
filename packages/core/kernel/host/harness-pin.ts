import { basename, dirname, join } from 'node:path';
import type { HostFs } from './adapters/node-fs.ts';

/**
 * The owner's home as the disk really names it, when the folder a pinned harness file really sits in IS the folder its
 * pin names; `undefined` otherwise. A plugin pinned to exact paths (`harnessFileGrant`: Logins,
 * `<owner home>/.claude/.credentials.json`, `<owner home>/.codex/auth.json` and `<owner home>/.claude.json`) is judged on the REAL place the handle reaches, not the spelling it asked
 * with: `~/.claude` that is a link elsewhere is a different folder and holds nothing, while a home that is itself reached
 * through a link (`/home` mounted elsewhere) still holds, because only the pin's own folder name is compared under the
 * home's real path. A file that sits in the home itself is held by the home's real path alone. A home that cannot be
 * resolved holds nothing.
 *
 * The answer is the ANCHOR of the descriptor chain: the caller walks from it to the folder and the file with the kernel's
 * held-directory read (`Scope.heldFrom`), so this lookup only names where the chain starts and never stands in for it.
 */
export async function pinnedHome(
  fs: HostFs,
  pin: string,
  realFolder: string,
  ownerHome?: string,
): Promise<string | undefined> {
  const folder = dirname(pin);
  if (folder === ownerHome) {
    const itself = await fs.realpath(folder).catch(() => undefined);
    return itself === realFolder ? itself : undefined;
  }
  const realHome = await fs.realpath(dirname(folder)).catch(() => undefined);
  return realHome !== undefined && join(realHome, basename(folder)) === realFolder ? realHome : undefined;
}
