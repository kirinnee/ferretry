/**
 * @ferretry/plugin-tools/contract (REG-W4a): the tool package, a project's installs of it, the wire, the port, the state and
 * config declarations. A tool is a package (a locked Nix flake, a skill, its sign-in, its secrets, an expiry rule),
 * installed per project and as often as wanted. Running a tool and watching its expiry are 4b and 4c.
 */
import type { Word } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { defineConfig, definePort, defineState } from '@ferretry/kernel/contract';
import type { ConfigDef } from '@ferretry/kernel/contract';
import { PROJECT_FILE_NAME, type ProjectToolsFile, ProjectToolsFileSchema } from './install.ts';
import { GrantsFileSchema } from './tool-acts/grants.ts';
import { actsLoosens } from './tool-acts/loosen.ts';
import { AskedUpdatesSchema, KeptBuildsSchema, pinLoosens } from './update.ts';
import type { ToolCommand, ToolCommandResult } from './run.ts';
import type { ToolSearchAnswer, ToolSearchQuery } from './search.ts';
import type { ToolListAnswer } from './wire.ts';

export * from './install.ts';
export * from './endpoints.ts';
export * from './package.ts';
export * from './run.ts';
export * from './search.ts';
export * from './update.ts';
export * from './tool-acts/page.ts';
export { ROW_NAMES, type RowSetting } from './tool-acts/rows.ts';
export * from './wire.ts';

export const TOOLS_WORDS: readonly Word[] = [
  { word: 'tool', means: 'a package: a locked Nix flake, a skill, its sign-in, its secrets and an expiry rule' },
  { word: 'install', means: 'one project’s copy of a tool, with its own name and its own secrets' },
];

/** What others and the app may read. Never a secret, only names and pointers. */
export interface ToolsApi {
  /** Every package, and every install of it (of one project when named: an id, a name or a folder). */
  list(project?: string): Promise<ToolListAnswer>;
  /**
   * Runs a command of one install of a tool with that install's secret slots in the child's environment (REG-W4b). The ONE
   * way anything starts a tool with secrets: the wrapper on a ferret's path and the time-left runner both call it. The value
   * is opened by the kernel for that child alone and never reaches the caller; output comes back masked.
   */
  runCommand(command: ToolCommand): Promise<ToolCommandResult>;
  /** Searches the Nix channel's package list (read once per pin): what a tool could be built from. */
  search(query: ToolSearchQuery): Promise<ToolSearchAnswer>;
}
export const ToolsPort = definePort<ToolsApi>('tools');

/** `state/tools/packages/<tool>/package.json` and `…/files.json` (the skill's paths): the package as it was added. Opaque to the kernel. */
export const TOOLS_PACKAGES_STATE = defineState({ name: 'packages', path: 'packages/*', store: 'opaque', format: 1 });

/** `state/tools/skills/<tool>/…`: the skill folder itself, the one source a launch shares from. */
export const TOOLS_SKILLS_STATE = defineState({ name: 'skills', path: 'skills/*', store: 'opaque', format: 1 });

/** `state/tools/builds.json`: the built programs kept alive (TL-5). Lost or damaged, they are built again. */
export const TOOLS_BUILDS_STATE = defineState({
  name: 'builds',
  path: 'builds.json',
  store: 'json',
  format: 1,
  schema: KeptBuildsSchema,
  maxBytes: 1024 * 1024,
});

/** `state/tools/approvals.json`: what each request for a newer version asked to approve (TL-5). */
export const TOOLS_APPROVALS_STATE = defineState({
  name: 'approvals',
  path: 'approvals.json',
  store: 'json',
  format: 1,
  schema: AskedUpdatesSchema,
  maxBytes: 1024 * 1024,
});

/** `state/tools/tool-grants.json`: the yes that lasts for a tool with a login (point 129), one list for the machine; read, taken from and written in ONE step on the file's own chain. */
export const TOOL_GRANTS_STATE = defineState({
  name: 'tool-grants',
  path: 'tool-grants.json',
  store: 'json',
  format: 1,
  schema: GrantsFileSchema,
  maxBytes: 256 * 1024,
});

/** `state/tools/search/<pin>.json`: the Nix channel's package list as compact entries, one copy, for the pin it was read at (TL-1). */
export const TOOLS_SEARCH_STATE = defineState({ name: 'search', path: 'search/*', store: 'opaque', format: 1 });

/**
 * `config/tool-installs/<project-id>.yaml`. An install maps secret slots to pointers, so the file is a credential record
 * (the vault's spend rule and the raw-secret refusal read it so). An install widens nothing by itself: a ferret still uses a
 * secret only through the daemon's wrapper (4b), and a pointer a non-owner adds is held for the owner by the kernel writer.
 * A PIN does widen (TL-5): it changes which program is handed the secrets, so {@link pinLoosens} holds one a non-owner writes.
 */
export const TOOL_INSTALLS_CONFIG: ConfigDef = defineConfig({
  collection: 'tool-installs',
  name: PROJECT_FILE_NAME,
  schema: ProjectToolsFileSchema,
  axis: 'configure',
  loosens: (before: ProjectToolsFile | undefined, after: ProjectToolsFile | undefined) => [
    ...pinLoosens(before, after),
    ...actsLoosens(before, after),
  ],
  credentialRecords: true,
}) as ConfigDef;

/** `state/tools/tool-notices.json`: the projects that were told, once, that a tool with a login now asks before it changes things. A notice the person dismissed stays dismissed. */
export const TOOL_NOTICES_STATE = defineState({
  name: 'tool-notices',
  path: 'tool-notices.json',
  store: 'json',
  format: 1,
  schema: z.strictObject({ format: z.literal(1), told: z.array(z.string().min(1).max(64)).max(500) }),
  maxBytes: 64 * 1024,
  onDamaged: {
    narrower:
      'reads as nobody told: the notice of each project is raised once more, and a notice already open is not raised twice',
  },
});

const AskHash = z.string().regex(/^[0-9a-f]{64}$/u);

/** `state/tools/tool-asks.json`: which question of the agenda belongs to which command of a tool with a login, and whether its yes was used. Hashes and the question's number only, never a command. A file that cannot be read is no question: the person is asked anew. */
export const TOOL_ASKS_STATE = defineState({
  name: 'tool-asks',
  path: 'tool-asks.json',
  store: 'json',
  format: 1,
  schema: z.strictObject({
    format: z.literal(1),
    asks: z
      .array(
        z.strictObject({
          /** The command as the ferret gave it, and who and where. */
          act: AskHash,
          /** Exactly what was shown and a yes lets through: the command, where it acts and what its files held. */
          identity: AskHash,
          ask: z.string().regex(/^A[1-9][0-9]*$/u),
          at: z.number().int().nonnegative(),
          used: z.boolean(),
        }),
      )
      .max(200),
  }),
  maxBytes: 128 * 1024,
  onDamaged: { narrower: 'reads as no question: a yes given before counts for nothing and the person is asked anew' },
});
