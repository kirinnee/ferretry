import type { FerretDetails, FerretId, FerretRecord, MoveOptions } from '../../../contract/index.ts';
import type { SessionLaunchReads } from './launch-facts.ts';
import { effectiveMode, type FerretRegistry } from '../registry/registry.ts';
import { launchMode } from '../session/peers/fleet.ts';

/**
 * Automatic catch-up cannot use a resume's normal downgrade/default behaviour. Compare what WILL be launched with the
 * current harness facts after admission, under the resume queue. Unnamed defaults cannot prove an exact choice.
 * Check the hold after reading settings, and read settings again after that callback: either awaited operation can
 * observe a new hold or a live settings change. The caller finishes with synchronous hold-generation and registry checks.
 */
export async function relaunchRequirements(
  require: MoveOptions['require'],
  ferret: FerretId,
  recorded: FerretDetails['options'],
  fast: boolean | undefined,
  session: SessionLaunchReads | undefined,
): Promise<string | undefined> {
  if (require === undefined) return undefined;
  const refusal = await settingsRefusal(ferret, recorded, fast, session);
  if (refusal !== undefined) return refusal;
  if (require.stillAllowed !== undefined) {
    try {
      if (!(await require.stillAllowed())) return 'no_longer_allowed: the automatic restart is held';
    } catch {
      return 'no_longer_allowed: the automatic restart could not be checked';
    }
    return await settingsRefusal(ferret, recorded, fast, session);
  }
  return undefined;
}

async function settingsRefusal(
  ferret: FerretId,
  recorded: FerretDetails['options'],
  fast: boolean | undefined,
  session: SessionLaunchReads | undefined,
): Promise<string | undefined> {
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
  return undefined;
}

/** Async preparation followed by a synchronous refusal at the caller's effect boundary. */
export interface RelaunchGuard {
  check(): Promise<string | undefined>;
  current(): boolean;
  claim?(): boolean;
  token?(): { valid(): boolean } | undefined;
}

/** Capture BEFORE async preparation. A take and release during any await still invalidates this attempt. */
export function relaunchHoldGuard(require: NonNullable<MoveOptions['require']>): () => boolean {
  const revision = require.holdRevision;
  if (revision === undefined) return () => true;
  const read = (): number | undefined => {
    try {
      const value = revision();
      return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
    } catch {
      return undefined;
    }
  };
  const before = read();
  return () => before !== undefined && read() === before;
}

/** The final registry check must run in the caller's continuation, after the async check has returned. */
export function relaunchGuardRefusal(guard: RelaunchGuard, refusal: string | undefined): string | undefined {
  return refusal ?? (guard.current() ? undefined : 'no_longer_allowed: the ferret changed during the final check');
}

/** Synchronous LAST check after the awaited caller hold: no further preflight await can stale the live registry state. */
export function relaunchStillCurrent(
  registry: Pick<FerretRegistry, 'get' | 'detailsOf'>,
  before: FerretRecord,
  options?: FerretDetails['options'],
): boolean {
  const current = registry.get(before.id);
  const currentOptions = registry.detailsOf(before.id)?.options;
  return (
    current?.state === 'idle' &&
    current.runtime === before.runtime &&
    current.handle === before.handle &&
    currentOptions?.model === options?.model &&
    currentOptions?.effort === options?.effort &&
    currentOptions?.fast === options?.fast &&
    launchMode(effectiveMode(current, registry.detailsOf(before.id))) === 'auto'
  );
}
