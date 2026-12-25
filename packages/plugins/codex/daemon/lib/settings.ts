/**
 * The settings items (`config/codex/settings/<name>.yaml`) as one document, the way Claude Code's home takes its own
 * (`plugins/claude-code/daemon/lib/harness/settings.ts`): each item's `settings` merged in name order, the later item
 * winning; objects merge, arrays and scalars replace. A `${secret:NAME}` stays the reference it is written as: nothing
 * here reads, resolves or logs a value.
 */
import { FERRETRY_MCP_SERVER } from '@ferretry/plugin-runtimes/contract';
import { CODEX_LAUNCH_SETTINGS, CODEX_ROLLOUTS, launchFlagsKept, type SettingsItem } from '../../contract/index.ts';
import type { LaunchPart, LaunchSpec } from '@ferretry/core-ferrets/contract';
import type { FerretId, Log, StatePort } from '@ferretry/kernel/contract';

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Objects merge; arrays, null and scalars replace. */
function deepMergeSettings(base: Record<string, unknown>, overlay: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...base };
  for (const [key, overlayValue] of Object.entries(overlay)) {
    const baseValue = merged[key];
    merged[key] =
      isPlainObject(baseValue) && isPlainObject(overlayValue)
        ? deepMergeSettings(baseValue, overlayValue)
        : overlayValue;
  }
  return merged;
}

const inNameOrder = (items: ReadonlyMap<string, SettingsItem>): readonly SettingsItem[] =>
  [...items].toSorted(([left], [right]) => left.localeCompare(right)).map(([, item]) => item);

/**
 * The launch flags the selected settings items carry, item by item in name order (the order their settings merge in, so
 * the later item's flag comes later on the command line). Every word is its own argv word, whatever it holds.
 */
export const settingsFlags = (items: ReadonlyMap<string, SettingsItem>): readonly string[] =>
  inNameOrder(items).flatMap(item => item.flags ?? []);

/** Every item's settings merged, in the order of the items' names. */
export function settingsDocument(items: ReadonlyMap<string, SettingsItem>): Record<string, unknown> {
  let document: Record<string, unknown> = {};
  for (const item of inNameOrder(items)) document = deepMergeSettings(document, item.settings);
  return withoutToolsServer(document);
}

/** Select exactly the settings items the runtime's profile names, as the home writer does. */
export const selectedSettings = (
  items: ReadonlyMap<string, SettingsItem>,
  selected: ReadonlySet<string>,
): ReadonlyMap<string, SettingsItem> => new Map([...items].filter(([name]) => selected.has(name)));

/** Names only, from the effective document and kept command-line overrides; even disabled tables own their name. */
export function settingsMcpNames(items: ReadonlyMap<string, SettingsItem>): ReadonlySet<string> {
  const servers = settingsDocument(items).mcp_servers;
  const names = new Set(isPlainObject(servers) ? Object.keys(servers) : []);
  for (const flag of launchFlagsKept(settingsFlags(items))) {
    const assignment = flag.startsWith('-c') ? flag.slice(2) : flag.startsWith('--config=') ? flag.slice(9) : '';
    const key = assignment.slice(0, Math.max(0, assignment.indexOf('='))).trim();
    if (!key.replace(/["'\s]/gu, '').startsWith('mcp_servers.')) continue;
    // Only the key is parsed: no setting value or credential crosses this seam.
    const table = (Bun.TOML.parse(`${key} = {}`) as Record<string, unknown>).mcp_servers;
    if (isPlainObject(table)) for (const name of Object.keys(table)) names.add(name);
  }
  return names;
}

/** Generated aliases yield to every effective settings name; ordinary launch parts keep their existing precedence. */
export function mcpPartsForSettings(
  parts: readonly LaunchPart[],
  items: ReadonlyMap<string, SettingsItem>,
): readonly LaunchPart[] {
  if (!parts.some(part => part.kind === 'mcp' && part.yieldsTo === 'settings')) return parts;
  const names = settingsMcpNames(items);
  return parts.filter(part => part.kind !== 'mcp' || part.yieldsTo !== 'settings' || !names.has(part.name));
}

/** Final aliases left out by the same settings snapshot the home and argv use. */
export function omittedMcpNames(
  parts: readonly LaunchPart[],
  items: ReadonlyMap<string, SettingsItem>,
): readonly string[] {
  const kept = new Set(mcpPartsForSettings(parts, items));
  return parts.flatMap(part => (part.kind === 'mcp' && !kept.has(part) ? [part.name] : []));
}

/** Home, argv and the settings record share one read; copied specs retain their launch's parts identity. */
export function launchSettingsSnapshot(
  read: (runtime: string | undefined) => Promise<ReadonlyMap<string, SettingsItem>>,
  report: (ferret: LaunchSpec['ferret'], names: ReadonlySet<string>) => void,
  warn: (ferret: LaunchSpec['ferret'], names: readonly string[]) => void,
): ((spec: LaunchSpec) => Promise<ReadonlyMap<string, SettingsItem>>) & { forget(spec: LaunchSpec): void } {
  const launches = new WeakMap<LaunchSpec['parts'], Promise<ReadonlyMap<string, SettingsItem>>>();
  const readLaunch = (spec: LaunchSpec): Promise<ReadonlyMap<string, SettingsItem>> => {
    let snapshot = launches.get(spec.parts);
    if (snapshot === undefined) {
      snapshot = read(spec.runtime).then(items => {
        const frozen = structuredClone(new Map(items));
        const omitted = new Set(omittedMcpNames(spec.parts, frozen));
        report(spec.ferret, omitted);
        if (omitted.size > 0) {
          try {
            warn(spec.ferret, [...omitted]);
          } catch {
            /* logging never refuses a launch */
          }
        }
        return frozen;
      });
      launches.set(spec.parts, snapshot);
    }
    return snapshot;
  };
  return Object.assign(readLaunch, {
    forget: (spec: LaunchSpec) => {
      launches.delete(spec.parts);
    },
  });
}

interface SettingsOwner {
  readonly settingsNow: (runtime: string | undefined) => Promise<ReadonlyMap<string, SettingsItem>>;
  readonly kernel: { readonly log: Pick<Log, 'warn'>; readonly state: Pick<StatePort, 'read'> };
}
const launchSettings = new WeakMap<
  object,
  {
    readonly read: ReturnType<typeof launchSettingsSnapshot>;
    readonly omitted: ReadonlyMap<string, ReadonlySet<string>>;
    readonly state: Pick<StatePort, 'read'>;
  }
>();

/** The harness factory owns this binding; its parts and MCP contribution share it without changing the home-selection seam. */
export function bindLaunchSettings(harness: object, owner: SettingsOwner): void {
  const omitted = new Map<string, ReadonlySet<string>>();
  const read = launchSettingsSnapshot(
    owner.settingsNow,
    (ferret, names) => {
      omitted.set(ferret, names);
    },
    (ferret, servers) =>
      owner.kernel.log.warn('Codex left out generated MCP servers because settings own their names', {
        ferret,
        servers: JSON.stringify(servers),
      }),
  );
  const state = { read, omitted, state: owner.kernel.state };
  launchSettings.set(harness, state);
  launchSettings.set(owner, state);
}

export const settingsForLaunch = (owner: SettingsOwner, spec: LaunchSpec): Promise<ReadonlyMap<string, SettingsItem>> =>
  launchSettings.get(owner)?.read(spec) ?? owner.settingsNow(spec.runtime);

/** A later start/resume is a new launch even when a caller reuses its spec. The inventory keeps the last report. */
export const finishLaunchSettings = (owner: object, spec: LaunchSpec): void => {
  launchSettings.get(owner)?.read.forget(spec);
};

/**
 * Names only; a reattached pane reads its launch record, never today's settings. Missing evidence means unknown, and so does a
 * record whose launch is not the one the rollout binding was written for (the newest): an earlier launch's, left by a failed commit.
 */
export async function settingsOmittedNames(harness: object, ferret: string): Promise<ReadonlySet<string> | undefined> {
  const bound = launchSettings.get(harness);
  const names = bound?.omitted.get(ferret);
  if (names !== undefined) return names;
  if (bound === undefined || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(ferret)) return undefined;
  try {
    const record = await bound.state.read(CODEX_LAUNCH_SETTINGS, ferret as FerretId);
    if (!record.ok || record.value?.launchId === undefined || record.value.omittedMcpNames === undefined)
      return undefined;
    const binding = await bound.state.read(CODEX_ROLLOUTS, ferret as FerretId);
    return binding.ok && binding.value?.launchId === record.value.launchId
      ? new Set(record.value.omittedMcpNames)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The reserved `mcp_servers.ferretry` table (Ferretry's own tools server) is the launch's, pinned on its command line
 * (`codexToolsServerArguments`): a `-c` override MERGES into a same-named `config.toml` table, so a runtime's own table of
 * that name would leave its other keys (`env`, `cwd`, `url`, `enabled = false`) in effect. It is dropped here; every other
 * server stays.
 */
function withoutToolsServer(document: Record<string, unknown>): Record<string, unknown> {
  const servers = document.mcp_servers;
  if (!isPlainObject(servers) || !(FERRETRY_MCP_SERVER in servers)) return document;
  const { [FERRETRY_MCP_SERVER]: _dropped, ...others } = servers;
  const { mcp_servers: _servers, ...rest } = document;
  return Object.keys(others).length === 0 ? rest : { ...rest, mcp_servers: others };
}

const isEmptyList = (value: unknown): boolean => Array.isArray(value) && value.length === 0;

/**
 * Whether the chosen settings name what Ferretry's start files are handed over by: `shell_environment_policy.set.ZDOTDIR` or
 * `.BASH_ENV`, as a document key or a kept `-c` flag, or the whole `set` table or the whole policy by a flag. Then it is the person's,
 * and a launch hands nothing over. It is also true for a non-empty `include_only`, or the newer spelling, a non-empty `include` inside the policy's `filters`: Codex builds a command's environment as inherit,
 * default excludes, `exclude`, `set`, `include_only` (`populate_env` in codex-rs/protocol/src/shell_environment.rs, Codex 0.170.0; measured with the real Codex in the SIT file), so
 * only `include_only` runs AFTER `set` and could drop some of our names and keep others. `exclude` runs before `set` and can never touch
 * ours, so a harmless `exclude` keeps the files. A `set.PATH` is NOT such a name: theirs stays, and our folders stand in front of it.
 */
export function settingsNameStartFiles(items: ReadonlyMap<string, SettingsItem>): boolean {
  const policy = settingsDocument(items).shell_environment_policy;
  const set = isPlainObject(policy) ? policy.set : undefined;
  if (isPlainObject(set) && ('ZDOTDIR' in set || 'BASH_ENV' in set)) return true;
  if (set !== undefined && !isPlainObject(set)) return true;
  if (isPlainObject(policy)) {
    const filters = isPlainObject(policy.filters) ? policy.filters : {};
    for (const list of [policy.include_only, filters.include])
      if (list !== undefined && !isEmptyList(list)) return true;
  }
  return launchFlagsKept(settingsFlags(items)).some(flag => {
    const assignment = flag.startsWith('-c') ? flag.slice(2) : flag.startsWith('--config=') ? flag.slice(9) : '';
    const key = assignment
      .slice(0, Math.max(0, assignment.indexOf('=')))
      .trim()
      .replace(/["'\s]/gu, '');
    return [
      'shell_environment_policy',
      'shell_environment_policy.set',
      'shell_environment_policy.set.ZDOTDIR',
      'shell_environment_policy.set.BASH_ENV',
      'shell_environment_policy.include_only',
      'shell_environment_policy.filters',
      'shell_environment_policy.filters.include',
    ].includes(key);
  });
}
