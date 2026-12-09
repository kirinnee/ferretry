/**
 * VIEW-MODEL OF THE LIMITS SCREENS (pure): every setting of a project (or the machine ceiling) with its default, the patch an
 * edit makes, and which part of it RAISES a limit (so the screen says "waits for your OK" before send, from the contract's own
 * rules). Lowering applies at once; the daemon's `applied` / `held` answer is what the screen finally believes.
 */
import {
  DEFAULT_MACHINE_LOOP_CEILING,
  DEFAULT_PROJECT_LOOP_SETTINGS,
  type LoopSettingsPatch,
  MACHINE_CEILING_RULES,
  PROJECT_SETTINGS_RULES,
  loosenings,
} from '../../contract/index.ts';

export interface SettingDef {
  readonly key: string;
  readonly label: string;
  readonly unit: 'min' | 'usd' | 'count';
  /** Absent until set: the machine ceiling still holds. */
  readonly optional?: true;
}

export const PROJECT_SETTING_DEFS: readonly SettingDef[] = [
  { key: 'run.minutes', label: 'Minutes one run may take', unit: 'min' },
  { key: 'run.usd', label: 'Dollars one run may spend', unit: 'usd' },
  { key: 'perLoop.usdPerDay', label: 'Dollars a day, per loop', unit: 'usd' },
  { key: 'perLoop.runsPerDay', label: 'Runs a day, per loop', unit: 'count' },
  { key: 'perLoop.maxRuns', label: 'Rounds for one trigger', unit: 'count' },
  { key: 'perLoop.concurrent', label: 'Runs of one loop at once', unit: 'count' },
  { key: 'concurrentRuns', label: 'Runs of this project at once', unit: 'count' },
  { key: 'haltAfter', label: 'Same failure in a row before a loop halts', unit: 'count' },
  { key: 'selfHalt', label: 'Loops halting in an hour before all pause', unit: 'count' },
  { key: 'usdPerDay', label: 'Dollars a day, whole project', unit: 'usd', optional: true },
  { key: 'runsPerDay', label: 'Runs a day, whole project', unit: 'count', optional: true },
];

export const MACHINE_SETTING_DEFS: readonly SettingDef[] = [
  { key: 'usdPerDay', label: 'Dollars a day, all projects', unit: 'usd' },
  { key: 'runsPerDay', label: 'Runs a day, all projects', unit: 'count' },
  { key: 'concurrentRuns', label: 'Runs at once on this machine', unit: 'count' },
  { key: 'startsPerMinute', label: 'Ferret starts a minute', unit: 'count' },
  { key: 'queueMax', label: 'Runs one loop may have waiting', unit: 'count' },
];

type Doc = Readonly<Record<string, unknown>>;

const isDoc = (value: unknown): value is Doc => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The number at a dotted key (`run.minutes`), or `undefined`. */
export const valueAt = (doc: Doc, key: string): number | undefined => {
  const value = key.split('.').reduce<unknown>((at, part) => (isDoc(at) ? at[part] : undefined), doc);
  return typeof value === 'number' ? value : undefined;
};

export const unitWords = (def: SettingDef, value: number | undefined): string =>
  value === undefined
    ? 'no limit of its own'
    : def.unit === 'usd'
      ? `$${String(value)}`
      : def.unit === 'min'
        ? `${String(value)} min`
        : String(value);

export interface SettingRowView {
  readonly key: string;
  readonly label: string;
  readonly value: number | undefined;
  readonly shown: string;
  readonly defaultShown: string;
  readonly isDefault: boolean;
  readonly optional: boolean;
}

export const settingRows = (defs: readonly SettingDef[], settings: Doc, defaults: Doc): readonly SettingRowView[] =>
  defs.map(def => {
    const value = valueAt(settings, def.key);
    const fallback = valueAt(defaults, def.key);
    return {
      key: def.key,
      label: def.label,
      value,
      shown: unitWords(def, value),
      defaultShown: `default ${unitWords(def, fallback)}`,
      isDefault: value === fallback,
      optional: def.optional === true,
    };
  });

/** Text typed per key → the patch of what changed (a blank optional key is dropped; a bad or blank required number is ignored). */
export const buildPatch = (
  defs: readonly SettingDef[],
  settings: Doc,
  draft: Readonly<Record<string, string>>,
): LoopSettingsPatch => {
  const set: Record<string, number> = {};
  const unset: string[] = [];
  for (const def of defs) {
    const text = draft[def.key]?.trim();
    if (text === undefined) continue;
    const before = valueAt(settings, def.key);
    if (text === '') {
      if (def.optional === true && before !== undefined) unset.push(def.key);
      continue;
    }
    const value = Number(text);
    if (Number.isFinite(value) && value > 0 && value !== before) set[def.key] = value;
  }
  return { set, unset };
};

const withPatch = (settings: Doc, patch: LoopSettingsPatch): Doc => {
  const next: Record<string, unknown> = JSON.parse(JSON.stringify(settings)) as Record<string, unknown>;
  const put = (key: string, value: number | undefined): void => {
    const [head, tail] = key.split('.');
    if (head === undefined) return;
    if (tail === undefined) next[head] = value;
    else next[head] = { ...(isDoc(next[head]) ? next[head] : {}), [tail]: value };
  };
  for (const [key, value] of Object.entries(patch.set)) put(key, value);
  for (const key of patch.unset) put(key, undefined);
  return next;
};

/** The sentences for what the patch RAISES (held for your OK); empty when it only lowers. */
export const raisesOf = (scope: 'machine' | 'project', settings: Doc, patch: LoopSettingsPatch): readonly string[] => {
  const machine = scope === 'machine';
  const defaults = machine ? DEFAULT_MACHINE_LOOP_CEILING : DEFAULT_PROJECT_LOOP_SETTINGS;
  return loosenings(
    { ...defaults, ...settings },
    { ...defaults, ...withPatch(settings, patch) },
    machine ? MACHINE_CEILING_RULES : PROJECT_SETTINGS_RULES,
  );
};
