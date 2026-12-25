/**
 * What `config/plugins.yaml` says, read by Settings › Plugins: whether something in it waits for the person, and which plugins
 * it turns on or off. The switch's own answer is only the page's memory; the FILE is what a confirm elsewhere (the Requests
 * card, `fy config confirm`), a hand edit or a reload leave behind, so the page reads it instead of guessing.
 */
import { CORE_IDS, WORK_PLUGINS } from '../../../contract/ids.ts';
import { parsePluginsFile } from '../../../contract/plugin-switch.ts';
import { readConfigFile, readConfigStatus } from '../../config-files/api.ts';
import type { KernelClient } from '../../lib/client.ts';
import type { Direction, HeldSwitches } from './switch.ts';

export const PLUGINS_FILE = 'plugins.yaml';

/**
 * The plugins a text decides BY NAME: the work plugins (one `work` line for both) and every plugin with a line of its own. A
 * plugin with no line is on by default and is left out, because one that is on by default and does not run failed to start,
 * and no restart was asked for it. Simple mode decides for every plugin at once and has its own page, so nothing is said here.
 */
export function directionsOf(text: string): ReadonlyMap<string, Direction> {
  const file = parsePluginsFile(text);
  if (file === undefined || file.simple === 'on') return new Map();
  const says = new Map(Object.entries(file.plugins).filter(([id]) => !(CORE_IDS as readonly string[]).includes(id)));
  for (const id of WORK_PLUGINS) says.set(id, file.work === 'on' ? (file.plugins[id] ?? 'on') : 'off');
  return says;
}

/** What waits in the file, or, when nothing does, what it says. */
export interface PluginsFileReading {
  readonly held?: HeldSwitches;
  readonly says?: ReadonlyMap<string, Direction>;
}

export async function readPluginsFile(client: KernelClient): Promise<PluginsFileReading> {
  const status = await readConfigStatus(client);
  const pending = status.pending.find(entry => entry.path === PLUGINS_FILE);
  if (pending !== undefined)
    return {
      held: {
        etag: pending.etag,
        changes: pending.changes,
        ...(pending.madeByLine === undefined ? {} : { madeBy: pending.madeByLine }),
      },
    };
  // A file that does not check is not in effect as it reads: its last good version is, and Settings › Files says so.
  if (status.files.find(entry => entry.path === PLUGINS_FILE)?.state === 'invalid') return {};
  return { says: directionsOf((await readConfigFile(client, PLUGINS_FILE)).text) };
}
