import type { HookDecision } from '@ferretry/kernel/contract';
import type { PackConfig } from '../../contract/index.ts';
import { admitChild, type PackLaunchFacts, packLaunchDefault, type ParentFacts } from './admission.ts';
import { isScratchPath, scratchRefusal } from './scratch.ts';

/**
 * Whose limits a `start.decide` is judged against: the parent of a START. A resume relaunches a ferret that was
 * already admitted, so it is not limited again (today: `pack.admit` ran on the start path only, `fyd.ts:2643`; the
 * resume services never asked it). Packs still ANSWERS a resume, and that answer is the child's admission (RULING #43).
 */
export function limitedParent(input: {
  readonly parent?: string | undefined;
  readonly by: string;
}): string | undefined {
  return input.by === 'resume' ? undefined : input.parent;
}

/**
 * The temporary-folder refusal (`fy new` without `--allow-scratch`): only a start that ASKED the check (`allowScratch`
 * false — `fy start` sends none) and is not a relaunch is held to it. `undefined` means this check has no objection.
 *
 * It judges the directory the start will REALLY be in (`realFolder`, the kernel's bound identity, every link resolved),
 * never the spelling: a link spelled in /tmp to a project is allowed, a link in a project into /tmp is refused. `roots`
 * are resolved the same way ({@link resolveScratchRoots}). With no bound directory the spelling is all there is.
 */
export function scratchDecision(
  input: {
    readonly folder: string;
    readonly realFolder?: string | undefined;
    readonly by: string;
    readonly allowScratch?: boolean | undefined;
  },
  roots: readonly string[],
): HookDecision | undefined {
  const where = input.realFolder ?? input.folder;
  if (input.allowScratch !== false || input.by === 'resume' || !isScratchPath(where, roots)) return undefined;
  return { allow: false, reason: scratchRefusal(where) };
}

/**
 * `start.decide`: a child's depth and how many its parent may have, whichever command started it. A start with no
 * parent, or whose parent is not known here, is not Pack mode's to refuse.
 */
export function startDecision(parent: ParentFacts | undefined, limits: PackConfig['limits']): HookDecision {
  if (parent === undefined) return { allow: true };
  const refusal = admitChild(parent, limits);
  if (refusal === undefined) return { allow: true };
  return { allow: false, reason: `${refusal.message}${refusal.remedy === undefined ? '' : ` ${refusal.remedy}`}` };
}

/**
 * `launch.parts`: what a ferret is TOLD about Pack mode at this launch. `FY_PACK` is always set; the routing line is
 * derived (and kept per configuration) only for a ferret that is told.
 */
export async function launchEnvironment(
  config: PackConfig,
  facts: PackLaunchFacts,
  routingLine: () => Promise<string>,
  warn: (message: string) => void = () => undefined,
): Promise<Readonly<Record<string, string>>> {
  const flag = packLaunchDefault(config, facts);
  if (flag !== '1') return { FY_PACK: flag };
  // A routing line that cannot be worked out drops the LINE only: Pack mode stays on, and the ferret is told the line is missing.
  // BOTH keys are always set, so a shell's export can never supply the one that is missing.
  try {
    return { FY_PACK: flag, FY_PACK_ROUTING: await routingLine(), FY_PACK_ROUTING_FAILED: '0' };
  } catch {
    warn("Pack mode's routing line could not be worked out for a launch: Pack mode stays on without it");
    return { FY_PACK: flag, FY_PACK_ROUTING: '', FY_PACK_ROUTING_FAILED: '1' };
  }
}

/** Work that may not take longer than `ms`: past it, it fails with 'too slow' (the clock is the daemon's, passed in). */
export function withinTime<T>(
  work: Promise<T>,
  ms: number,
  after: (ms: number, fn: () => void) => () => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const cancel = after(ms, () => reject(new Error('too slow')));
    work.then(resolve, reject).finally(cancel);
  });
}
