import { folderPolicy } from '../folders/policy.ts';
import type { FolderBrowser } from '../folders/port.ts';

/** How many remembered folders are judged together. */
const BATCH = 16;

/**
 * Which of `paths` may be said to a caller: the folder's REAL path (links resolved; one that does not resolve is not said) passes
 * the folder explorer's whole privacy policy (`folders/policy.ts`: not private by name or by where it really is, no sign-in
 * file in it or any ancestor, not in a tree no project is read from) and its sign-in look saw every name. A real path outside the
 * home is judged by the `outsideHome` gate first (the explorer's `filesystem.configure`): a refusal hides that path, never fails
 * the answer. With no gate only the privacy rules apply (what is REMEMBERED is judged so; what is SAID is judged again with the
 * caller's gate).
 */
export async function visiblePaths(
  browser: FolderBrowser,
  paths: readonly string[],
  outsideHome?: () => Promise<void>,
): Promise<ReadonlySet<string>> {
  const said = new Set<string>();
  if (paths.length === 0) return said;
  const home = await browser.home();
  const policy = await folderPolicy(browser, home, outsideHome, { remember: true });
  for (let at = 0; at < paths.length; at += BATCH) {
    await Promise.all(
      paths.slice(at, at + BATCH).map(async path => {
        try {
          const [real] = await browser.realPaths([path]);
          if (real === undefined) return;
          const look = await policy.look(real);
          if (look.verdict === undefined && look.complete) said.add(path);
        } catch {
          // The gate refused, or the disk would not say: not said.
        }
      }),
    );
  }
  return said;
}
