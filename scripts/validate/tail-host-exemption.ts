import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemptions of `context-imports` for the Tail host's two seams with the kernel (FT-7b), each one file wide:
 *
 * - the Ferrets daemon's tail module (`daemon/modules/tails.ts`) reads the Tail link code (`tail/lib/{api,mirror,roster,supervisor,sweep}.ts`): the mirror and
 * - the Ferrets daemon's composition root reads the Tail link code (`tail/lib/{api,mirror,roster,supervisor,sweep}.ts`): the mirror and
 *   the supervisor are the daemon's end of the host link, written beside the host's end so the two share one wire contract;
 * - the Tail host's program (`tail/hosted.ts`) opens its own database with the kernel's `openLocalWorkerDb`, because a hosted
 *   process has no worker thread and no state port to open one through.
 */
export function tailHostExemption(edge: ImportEdge): boolean {
  if (edge.fromPkg.name !== '@ferretry/core-ferrets') return false;
  if (/\/ferrets\/daemon\/modules\/tails\.ts$/u.test(edge.from))
    return /^\.\.\/\.\.\/tail\/lib\/(api|mirror|roster|supervisor|sweep)\.ts$/u.test(edge.specifier);
  if (/\/ferrets\/daemon\/index\.ts$/u.test(edge.from))
    return /^\.\.\/tail\/lib\/(api|mirror|roster|supervisor|sweep)\.ts$/u.test(edge.specifier);
  return /\/ferrets\/tail\/hosted\.ts$/u.test(edge.from) && edge.specifier === '@ferretry/kernel/worker-db';
}
