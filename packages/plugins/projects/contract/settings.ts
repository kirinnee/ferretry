import { defineConfig } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { MAX_REPO_ORDER, REPO_ORDER_TOO_LONG, RepoAddressSchema } from './repos.ts';

/**
 * A project's own settings (B5-19 S5): `config/projects/<project-id>.yaml`, one human-editable file per project, owned by
 * Projects. It holds only what the setup wizard and the settings screen need: the runtime a ferret started from the project
 * picks first, and whether the setup was finished. Name, folder and accounts stay in the registry (`state/projects/`).
 *
 * The file name is the project's id (a uuid): a file with any other name is not this plugin's.
 */
export const PROJECT_SETTINGS_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** A name another plugin owns, as a settings file spells it (a runtime under `config/runtimes/`, a browser profile): no padding, no control character. Whether it exists is that plugin's to say. */
const PlainNameSetting = z
  .string()
  .min(1)
  .max(128)
  .refine(name => name === name.trim() && !/\p{Cc}/u.test(name), {
    message: 'a name has no padding space or control character',
  });

/**
 * Whether a ferret may merge a pull request of this project (owner, Q4): `ask` (the default: the owner says yes each
 * time, or grants a lead the session), `always` (standing consent: it only suggests the session grant, a CLAUDE.md "may merge" line likewise), or
 * `never` (no ferret merges, whatever else says). Raising authority from never to ask also needs the owner.
 */
export const MERGE_CONSENT_SETTINGS = ['ask', 'always', 'never'] as const;
export const MergeConsentSettingSchema = z.enum(MERGE_CONSENT_SETTINGS);
export type MergeConsentSetting = z.infer<typeof MergeConsentSettingSchema>;

export const ProjectSettingsSchema = z.strictObject({
  /** What a ferret started from this project begins with. */
  defaults: z.strictObject({ runtime: PlainNameSetting.optional() }).optional(),
  /** Where the setup stands. */
  setup: z.strictObject({ completedAt: InstantSchema.optional() }).optional(),
  /** What ferrets may do on their own in this project. */
  consent: z.strictObject({ merge: MergeConsentSettingSchema.optional() }).optional(),
  /**
   * The order a card's pull requests merge in, across the project's repositories: `owner/name` addresses, first merges
   * first. Absent reads as the order the repositories were found in. It narrows what may merge now, so it never waits for the owner.
   */
  repos: z
    .strictObject({ order: z.array(RepoAddressSchema).max(MAX_REPO_ORDER, REPO_ORDER_TOO_LONG).optional() })
    .optional(),
  /**
   * `homeProfile`: the browser profile (an identity key of the Browsers plugin) this project's ferrets sign in from. Absent reads
   * as the machine's default profile. It names a profile that already exists and grants nothing, so it never waits for the owner.
   * Browsers owns what a name means and whether it exists; Projects only keeps the choice.
   *
   * `secure: true`: every ferret started in this project begins in secure browser mode (docs/browser-mode.md, "Secure mode"):
   * a fresh throwaway profile, no saved logins. An agent's start can never undo it; only the owner's start can say otherwise.
   * Absent reads as off. Turning it on only narrows, so it never waits for the owner; turning it off does.
   */
  browser: z.strictObject({ homeProfile: PlainNameSetting.optional(), secure: z.boolean().optional() }).optional(),
});
export type ProjectSettings = z.infer<typeof ProjectSettingsSchema>;

/** The home profile a settings file names; `undefined` (absent) is the machine's default profile. */
export const homeProfileOf = (settings: ProjectSettings | undefined): string | undefined =>
  settings?.browser?.homeProfile;

/** The merge setting a settings file states; an absent one is `ask`. */
export const mergeConsentOf = (settings: ProjectSettings | undefined): MergeConsentSetting =>
  settings?.consent?.merge ?? 'ask';

/** Whether a settings file asks for secure browsing by default; an absent one does not. */
export const secureBrowserOf = (settings: ProjectSettings | undefined): boolean => settings?.browser?.secure === true;

/**
 * What an edit of a project's settings widens. A default runtime names a runtime that already exists, so it widens
 * nothing; a standing merge consent (`consent.merge: always`) is the suggested default for granting a lead its session (it
 * allows nothing by itself), so any rise in authority (never < ask < always), including removing never, waits for the owner.
 */
export function projectSettingsLoosens(
  before: ProjectSettings | undefined,
  after: ProjectSettings | undefined,
): readonly string[] {
  const rank = { never: 0, ask: 1, always: 2 } as const;
  return [
    ...(rank[mergeConsentOf(after)] > rank[mergeConsentOf(before)]
      ? [
          `merging pull requests of this project goes from ${mergeConsentOf(before)} to ${mergeConsentOf(after)}; each merge still needs its own approval`,
        ]
      : []),
    ...(secureBrowserOf(before) && !secureBrowserOf(after)
      ? ['ferrets started in this project no longer browse in secure mode by default']
      : []),
  ];
}

/**
 * `config/projects/<project-id>.yaml`. `configure`-axis (a remote editor needs `fleet.configure`). A default runtime
 * widens nothing (the runtime already exists, and a ferret still launches under its own limits); a standing merge consent
 * does, so {@link projectSettingsLoosens} holds it for the owner's confirm.
 */
export const PROJECT_SETTINGS_CONFIG = defineConfig({
  collection: 'projects',
  name: PROJECT_SETTINGS_NAME,
  schema: ProjectSettingsSchema,
  axis: 'configure',
  loosens: projectSettingsLoosens,
  // What a request that asks to change it says: the runtime is the login a ferret starts on, and unset means the machine's default.
  names: { 'defaults.runtime': 'AI login (runtime) of its ferrets' },
  inForce: written => ({ defaults: { runtime: written?.defaults?.runtime ?? 'the machine’s default runtime' } }),
});

/** The path of a project's settings file under `config/`, as the config routes name it. */
export const projectSettingsPath = (projectId: string): string => `projects/${projectId}.yaml`;
