/**
 * What `config/plugins.yaml` says about the work plugins (Board and Agenda), read by the three places that tell a person
 * why one is off: `fy plugin on`, `fy daemon status` and the client guard. The daemon picks its plugins at boot, so a
 * file that says "on" and a daemon that says "off" are different facts with different cures (restart, not "turn Work on").
 */
import { z } from 'zod';
import { readConfigText } from '@ferretry/std/yaml';

/** `config/plugins.yaml` as the CLI reads it: the kernel's own schema (`PluginsYamlSchema`) is what refuses a bad write. */
export const PluginsFileSchema = z.looseObject({
  work: z.enum(['on', 'off']).optional(),
  plugins: z.record(z.string(), z.enum(['on', 'off'])).default({}),
});

/** The file's text as the plugin switches read it; `undefined` when it cannot be read as one. */
export function parsePluginsFile(text: string): z.infer<typeof PluginsFileSchema> | undefined {
  const read = readConfigText(text);
  const parsed = read.ok ? PluginsFileSchema.safeParse(read.read.value ?? {}) : undefined;
  return parsed?.success === true ? parsed.data : undefined;
}

/**
 * Why a work plugin the daemon runs off is off, from the file:
 * - `held`: the file waits for the owner's confirmation, so nothing in it is in effect;
 * - `work-off`: `work` is not `on`;
 * - `own-line`: `work: on`, but the plugin's own line says `off`;
 * - `restart`: the file already turns it on; the daemon has not been restarted since.
 */
export type WorkFileState = 'held' | 'work-off' | 'own-line' | 'restart';

export function workFileState(text: string, state: string | undefined, id: string): WorkFileState | undefined {
  const file = parsePluginsFile(text);
  if (file === undefined) return undefined;
  if (state === 'pending') return 'held';
  if (file.work !== 'on') return 'work-off';
  return file.plugins[id] === 'off' ? 'own-line' : 'restart';
}
