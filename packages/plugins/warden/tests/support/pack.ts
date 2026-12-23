/** Runtime, login and fleet-facts builders for the Move's tests (the shapes `daemon/lib/foreign-pack.ts` reads). */
import type {
  FleetCredentialView,
  FleetMachineTool,
  FleetRuntimeView,
  PackFleetFacts,
} from '../../daemon/lib/foreign.ts';

export interface FleetRuntimeModelChoice {
  readonly id: string;
  readonly label: string;
  readonly efforts: readonly string[];
  readonly available: boolean;
}

export function credential(id: string, overrides: Partial<FleetCredentialView> = {}): FleetCredentialView {
  return {
    id,
    status: { word: 'ready' },
    usage: { fiveHour: {}, weekly: {} },
    ...overrides,
  };
}

export function runtime(
  name: string,
  overrides: Partial<FleetRuntimeView> & {
    readonly catalogId?: string;
    readonly customIds?: boolean;
    readonly choices?: readonly FleetRuntimeModelChoice[];
  } = {},
): FleetRuntimeView {
  const { catalogId, customIds, choices, ...rest } = overrides;
  const harness = rest.harness ?? 'claude';
  return {
    name,
    wrapper: `${name}-wrapper`,
    harness,
    credential: { id: `${name}-login`, store: 'ferretry' },
    // Every fixture login lists the one model the fixture ferrets run on (a move keeps the model, on positive evidence).
    modelSet: { source: 'model-set', models: [{ id: 'exact-model', available: true }] },
    ...(catalogId === undefined
      ? {}
      : { models: { catalog: { id: catalogId, customIds: customIds ?? false }, choices: choices ?? [] } }),
    launch: { available: true },
    ...rest,
  };
}

export const tool = (harness: 'claude' | 'codex', installed: boolean): FleetMachineTool => ({
  harness,
  label: harness === 'claude' ? 'Claude Code' : 'Codex',
  installed,
});

/** The instant a fixture's facts are "now" when the test names none (the same as the Move's own tests' `NOW`). */
const FACTS_NOW = '2026-11-01T12:00:00.000Z';

const hasNumber = (credential: FleetCredentialView): boolean =>
  [credential.usage.fiveHour, credential.usage.weekly, ...(credential.usage.provider?.windows ?? [])].some(
    window => window.usedPercent !== undefined || window.resetsAt !== undefined,
  ) || credential.usage.provider?.exhausted === true;

/**
 * Fleet facts for a test. A login a test gave a usage number but no `usage.at` was READ at `now` — a fresh reading, so
 * the number counts; a test of an old or an absent reading names its own `at` or gives no number (a login with none was
 * never read).
 */
export function facts(parts: Partial<PackFleetFacts> = {}): PackFleetFacts {
  const now = parts.now ?? FACTS_NOW;
  const credentials = (parts.credentials ?? []).map(credential =>
    credential.usage.at === undefined && credential.usage.provider?.at === undefined && hasNumber(credential)
      ? { ...credential, usage: { ...credential.usage, at: now } }
      : credential,
  );
  return { runtimes: [], tools: [], unlaunchable: {}, reportedZone: undefined, ...parts, credentials, now };
}
