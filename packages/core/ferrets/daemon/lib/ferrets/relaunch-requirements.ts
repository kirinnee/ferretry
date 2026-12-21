import type { FerretDetails, FerretId, FerretRecord, MoveOptions } from '../../../contract/index.ts';
import type { SessionLaunchReads } from './launch-facts.ts';
import { effectiveMode, type FerretRegistry } from '../registry/registry.ts';
import { launchMode } from '../session/peers/fleet.ts';

/**
 * Automatic catch-up cannot use a resume's normal downgrade/default behaviour. Compare what WILL be launched with the
 * current harness facts after admission, under the resume queue. Unnamed defaults cannot prove an exact choice.
 * The caller's final hold/state check runs after these awaited reads, before commit or releasing a pane.
 */
export async function relaunchRequirements(
  require: MoveOptions['require'],
  ferret: FerretId,
  recorded: FerretDetails['options'],
  fast: boolean | undefined,
  session: SessionLaunchReads | undefined,
): Promise<string | undefined> {
  if (require === undefined) return undefined;
  const [live, liveFast] = await Promise.all([
    session?.launchFacts?.(ferret).catch(() => undefined),
    session?.launchFast?.(ferret).catch(() => undefined),
  ]);
  if (
    recorded?.model === undefined ||
    recorded.effort === undefined ||
    fast === undefined ||
    live === undefined ||
    live.effort === undefined ||
    liveFast === undefined
  )
    return 'exact_settings_unknown: the effective relaunch settings could not be proved';
  if (recorded.model !== live.model || recorded.effort !== live.effort || fast !== liveFast)
    return 'exact_settings_changed: the relaunch would change model, effort or fast mode';
  if (require.stillAllowed !== undefined) {
    try {
      if (!(await require.stillAllowed())) return 'no_longer_allowed: the automatic restart is held';
    } catch {
      return 'no_longer_allowed: the automatic restart could not be checked';
    }
  }
  return undefined;
}

/** Synchronous LAST check after the awaited caller hold: no further preflight await can stale the live registry state. */
export function relaunchStillCurrent(
  registry: Pick<FerretRegistry, 'get' | 'detailsOf'>,
  before: FerretRecord,
): boolean {
  const current = registry.get(before.id);
  return (
    current?.state === 'idle' &&
    current.runtime === before.runtime &&
    current.handle === before.handle &&
    launchMode(effectiveMode(current, registry.detailsOf(before.id))) === 'auto'
  );
}
