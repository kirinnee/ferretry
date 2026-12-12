import { defineConfig, neverLoosens } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

/**
 * A project's own settings (B5-19 S5): `config/projects/<project-id>.yaml`, one human-editable file per project, owned by
 * Projects. It holds only what the setup wizard and the settings screen need: the runtime a ferret started from the project
 * picks first, and whether the setup was finished. Name, folder and accounts stay in the registry (`state/projects/`).
 *
 * The file name is the project's id (a uuid): a file with any other name is not this plugin's.
 */
export const PROJECT_SETTINGS_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** A runtime's name as a file under `config/runtimes/` spells it: no padding, no control character. */
const RuntimeNameSetting = z
  .string()
  .min(1)
  .max(128)
  .refine(name => name === name.trim() && !/\p{Cc}/u.test(name), {
    message: 'a runtime name has no padding space or control character',
  });

export const ProjectSettingsSchema = z.strictObject({
  /** What a ferret started from this project begins with. */
  defaults: z.strictObject({ runtime: RuntimeNameSetting.optional() }).optional(),
  /** Where the setup stands. */
  setup: z.strictObject({ completedAt: InstantSchema.optional() }).optional(),
});
export type ProjectSettings = z.infer<typeof ProjectSettingsSchema>;

/**
 * `config/projects/<project-id>.yaml`. `configure`-axis (a remote editor needs `fleet.configure`). Nothing in it widens
 * authority or spend (a default runtime names a runtime that already exists, and a ferret still launches under that
 * runtime's own limits), so no edit is ever a loosening and none waits for the owner.
 */
export const PROJECT_SETTINGS_CONFIG = defineConfig({
  collection: 'projects',
  name: PROJECT_SETTINGS_NAME,
  schema: ProjectSettingsSchema,
  axis: 'configure',
  loosens: neverLoosens,
});

/** The path of a project's settings file under `config/`, as the config routes name it. */
export const projectSettingsPath = (projectId: string): string => `projects/${projectId}.yaml`;
