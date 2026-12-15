import { folderPolicy } from '../folders/policy.ts';
import type { FolderBrowser } from '../folders/port.ts';
import { type SuggestBound, UNBOUNDED } from './bound.ts';

/** How many remembered folders are judged together. */
const BATCH = 16;
/** The most remembered folders one pass judges: past it the rest are not said (and nothing unproved ever is). */
export const MAX_VISIBLE_JUDGED = 300;

/**
 * Which of `paths` may be said to a caller: the folder's REAL path (links resolved; one that does not resolve is not said) passes
 * the folder explorer's whole privacy policy (`folders/policy.ts`: not private by name or by where it really is, no sign-in
 * file in it or any ancestor, not in a tree no project is read from) and its sign-in look saw every name. A real path outside the
 * home is judged by the `outsideHome` gate first (the explorer's `filesystem.configure`): a refusal hides that path, never fails
 * the answer. With no gate only the privacy rules apply (what is REMEMBERED is judged so; what is SAID is judged again with the
 * caller's gate).
 *
 * BOUNDED, because an answer to a person waits on it: at most {@link MAX_VISIBLE_JUDGED} paths (the first ones, so the caller
 * orders them by what matters most), every step of it (home, policy, each batch) inside `bound`, and none begins once it is
 * spent. What comes back is only what was PROVED visible: a path whose look did not finish in time is left out, never said.
 */
export async function visiblePaths(
  browser: FolderBrowser,
  paths: readonly string[],
  outsideHome?: () => Promise<void>,
  bound: SuggestBound = UNBOUNDED,
): Promise<ReadonlySet<string>> {
  const said = new Set<string>();
  const judged = paths.slice(0, MAX_VISIBLE_JUDGED);
  if (judged.length === 0 || bound.expired()) return said;
  const setup = await bound.within(
    (async () => {
      const home = await browser.home();
      return await folderPolicy(browser, home, outsideHome, { remember: true, budget: { expired: bound.expired } });
    })(),
  );
  if (setup === undefined) return said;
  for (let at = 0; at < judged.length && !bound.expired(); at += BATCH) {
    // Each look hands its answer back; only a batch that finished in time is read, so a late look adds nothing afterwards.
    const batch = await bound.within(
      Promise.all(
        judged.slice(at, at + BATCH).map(async (path): Promise<string | undefined> => {
          try {
            const [real] = await browser.realPaths([path]);
            if (real === undefined) return undefined;
            const look = await setup.look(real);
            return look.verdict === undefined && look.complete ? path : undefined;
          } catch {
            // The gate refused, or the disk would not say: not said.
            return undefined;
          }
        }),
      ),
    );
    if (batch === undefined) break;
    for (const path of batch) if (path !== undefined) said.add(path);
  }
  return said;
}
