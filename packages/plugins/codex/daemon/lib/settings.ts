/**
 * The settings items (`config/codex/settings/<name>.yaml`) as one document, the way Claude Code's home takes its own
 * (`plugins/claude-code/daemon/lib/harness/settings.ts`): each item's `settings` merged in name order, the later item
 * winning; objects merge, arrays and scalars replace. A `${secret:NAME}` stays the reference it is written as: nothing
 * here reads, resolves or logs a value.
 */
import { FERRETRY_MCP_SERVER } from '@ferretry/plugin-runtimes/contract';
import { launchFlagsKept, type SettingsItem } from '../../contract/index.ts';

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

/** The same profile selection for the home writer and the names it reserves for other launch sources. */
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
