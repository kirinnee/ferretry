/**
 * "Agent permissions" (Settings › Agents) THROUGH THE FILES A LAUNCH READS: `permissionMode` in
 * `harness-claude-code.yaml` and `harness-codex.yaml` (docs/config-files.md: the machine's agent permission mode moved
 * there). The launch reads those two files and nothing else, so this is the only place the choice can be made that a
 * ferret obeys; the onboarding Permissions step writes the same key. A file that says nothing means `skip`. The routes
 * are the kernel's (`GET`/`PUT /v1/config/file`); the file is edited as TEXT so the owner's comments and key order stay.
 */

import { readConfigText, setConfigKey } from '@ferretry/std/yaml';
import type { RuntimesClient } from './client.ts';
import { alreadySaid, readConfigFile, writeConfigFile } from './config-files.ts';

type PermissionMode = 'auto' | 'skip';

/** The harness plugin and the file under `config/` for each harness that has a permission mode. */
export const PERMISSION_FILES = [
  { plugin: 'claude-code', file: 'harness-claude-code.yaml' },
  { plugin: 'codex', file: 'harness-codex.yaml' },
] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The mode a file says: `skip` when it says none, `null` when it does not parse or says something else. Pure. */
function permissionModeOf(text: string): PermissionMode | null {
  const read = readConfigText(text);
  if (!read.ok) return null;
  const { value } = read.read;
  if (value === null || value === undefined) return 'skip';
  if (!isRecord(value)) return null;
  const said = value.permissionMode;
  if (said === undefined || said === null) return 'skip';
  return said === 'auto' || said === 'skip' ? said : null;
}

/** The file with ONLY `permissionMode` set, or `null` when it cannot be edited. Pure: text in, text out. */
function withPermissionMode(text: string, mode: PermissionMode): string | null {
  return permissionModeOf(text) === null ? null : setConfigKey(text, 'permissionMode', mode);
}

/**
 * The machine's mode: `skip` only when every file says skip, otherwise `auto` (a machine where one harness asks shows
 * as asking, so the owner sees it), or `null` when no file could be read.
 */
const machineModeOf = (modes: readonly (PermissionMode | null)[]): PermissionMode | null => {
  const known = modes.filter((mode): mode is PermissionMode => mode !== null);
  if (known.length === 0) return null;
  return known.every(mode => mode === 'skip') ? 'skip' : 'auto';
};

/** What both files say now; `null` when neither can be read. */
export async function readPermissionMode(client: RuntimesClient): Promise<PermissionMode | null> {
  const modes = await Promise.all(
    PERMISSION_FILES.map(async ({ file }) => permissionModeOf((await readConfigFile(client, file)).text)),
  );
  return machineModeOf(modes);
}

type PermissionSave = 'applied' | 'broken' | 'held';

/** Sets the mode in every file that does not already say it, each against the etag it was read at. */
export async function savePermissionMode(client: RuntimesClient, mode: PermissionMode): Promise<PermissionSave> {
  let held = false;
  for (const { file } of PERMISSION_FILES) {
    const current = await readConfigFile(client, file);
    const edited = withPermissionMode(current.text, mode);
    if (edited === null) return 'broken';
    if (permissionModeOf(current.text) === mode) {
      const said = alreadySaid(current);
      if (said === 'broken') return 'broken';
      held ||= said === 'held';
      continue;
    }
    const written = await writeConfigFile(client, file, edited, current.etag);
    held ||= written.outcome === 'pending';
  }
  return held ? 'held' : 'applied';
}
