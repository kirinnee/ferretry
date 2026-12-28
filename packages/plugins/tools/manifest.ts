import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { audit, cap } from '@ferretry/core-gate/contract';
import { FerretsPort, LaunchParts } from '@ferretry/core-ferrets/contract';
import { MailboxPort } from '@ferretry/core-mailbox/contract';
import { VaultPort } from '@ferretry/core-vault/contract';
import { definePlugin, route, settingsTab, verb } from '@ferretry/kernel/manifest';
import { LoginsToolRenewals } from '@ferretry/plugin-logins/contract';
import { ProjectsPort } from '@ferretry/plugin-projects/contract';
import { RegistryParts } from '@ferretry/plugin-registry/contract';
import { defineState } from '@ferretry/kernel/contract';
import {
  TOOL_INSTALLS_CONFIG,
  TOOLS_APPROVALS_STATE,
  TOOL_ASKS_STATE,
  TOOL_GRANTS_STATE,
  TOOL_NOTICES_STATE,
  TOOLS_BUILDS_STATE,
  TOOLS_PACKAGES_STATE,
  CHANNEL_HOST,
  CHANNEL_RELEASE_HOST,
  TOOLS_SEARCH_STATE,
  TOOLS_SKILLS_STATE,
  ToolsPort,
  TOOLS_WORDS,
} from './contract/index.ts';

const use = cap('fleet', 'use');
const configure = cap('fleet', 'configure');
const spend = cap('secrets', 'use');
const READ = { skip: 'a read of tool names, installs and secret pointers' } as const;
const TEXT = {
  none: 'tool names, project names and secret pointers; never a secret value, pane text or page text',
} as const;
const STORED = 'the same install named twice is refused (409) and a repeat of a use or a removal leaves the same file';

/** The compiled plain tool-making skill, kept separate from installed tool packages. */
export const TOOL_AUTHORING_SKILLS = defineState({
  name: 'tool-guides',
  path: 'tool-guides/*',
  store: 'opaque',
  format: 1,
});

/**
 * Tools (Registry wave 4a): a tool is a package — a locked Nix flake, a skill, its sign-in, its secrets and an expiry rule —
 * installed per project, as often as wanted, each install with its own name and its own secret pointers. This slice is the
 * package, the install store and the `fy tool` verbs, and the skill reaching the ferrets of that project. Running a tool (the
 * wrapper that gives a secret to one process) is 4b, and watching expiry is 4c.
 */
export default definePlugin({
  id: 'tools',
  title: 'Tools',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['command'],
  words: TOOLS_WORDS,

  /** The Vault opens an install's secret pointers for one child; Ferrets says which folder a calling ferret works in. */
  needs: { vault: VaultPort, ferrets: FerretsPort, asks: AsksPortV2 },

  /**
   * Projects: a tool installs into one. Optional, so a machine without it boots and says why an add cannot be done. Mailbox:
   * the Tools page asks for a tool by sending one message to a ferret (the app half only; the daemon sends nothing).
   */
  uses: { projects: ProjectsPort, mailbox: MailboxPort },
  provides: { tools: ToolsPort },

  actions: {
    routes: [
      route('GET /v1/tools', {
        minimum: 'operator',
        caller: 'any',
        capability: use,
        noStore: true,
        audit: READ,
        guard: TEXT,
      }),
      route('GET /v1/tools/search', {
        minimum: 'operator',
        caller: 'any',
        capability: use,
        noStore: true,
        audit: READ,
        guard: {
          none: 'package names, versions, descriptions and licences from the public Nix channel; never a secret',
        },
      }),
      // What can be updated or undone, per project. It reads versions with Nix and the pinned list; nothing changes.
      route('GET /v1/tools/updates', {
        minimum: 'operator',
        caller: 'any',
        capability: use,
        noStore: true,
        audit: READ,
        guard: { none: 'tool names, project names and versions; never a secret value' },
      }),
      // The exact program an update would move to, resolved before anyone approves it (Nix fetches the revision).
      route('GET /v1/tools/update-offer', {
        minimum: 'operator',
        caller: 'person',
        capability: use,
        noStore: true,
        audit: READ,
        guard: { none: 'a tool name, versions, flake addresses and their hashes; never a secret value' },
      }),
      // A person's acts, per project: which program that project runs. A ferret asks instead (`fy tool need --update`).
      route('POST /v1/tools/update', {
        minimum: 'operator',
        caller: 'person',
        capability: configure,
        noStore: true,
        audit: audit('fleet.configured:tool-update'),
        guard: TEXT,
        naturallyIdempotent: 'the revision is named in the request, so a repeat leaves the same file',
      }),
      route('POST /v1/tools/undo', {
        minimum: 'operator',
        caller: 'person',
        capability: configure,
        noStore: true,
        audit: audit('fleet.configured:tool-undo'),
        guard: TEXT,
        naturallyIdempotent: 'one update is remembered, so a repeat finds nothing to undo and changes nothing',
      }),
      // The requests the owner has not answered, for the Tools page. Answering one stays on the ask itself.
      route('GET /v1/tools/needs', {
        minimum: 'operator',
        caller: 'person',
        capability: use,
        noStore: true,
        audit: READ,
        guard: {
          none: 'ask ids and tool, project and ferret names; never the words of the ask or a secret value',
        },
      }),
      route('GET /v1/tools/:tool/package', {
        minimum: 'operator',
        caller: 'any',
        capability: use,
        noStore: true,
        audit: READ,
        guard: TEXT,
      }),
      route('GET /v1/tools/:tool', {
        minimum: 'operator',
        caller: 'any',
        capability: use,
        noStore: true,
        audit: READ,
        guard: TEXT,
      }),
      // A person's acts: an install maps secret pointers for a project, so a ferret never adds, removes or switches one.
      route('POST /v1/tools/installs', {
        minimum: 'operator',
        caller: 'person',
        capability: configure,
        noStore: true,
        audit: audit('fleet.configured:tool-add'),
        guard: TEXT,
        naturallyIdempotent: STORED,
      }),
      // A ferret calls it on its own credential (that is the point of the wrapper); a paired device needs secrets.use. The service
      // takes the project from the folder the ferret works in, never from the body, and the values are opened by the kernel for the one child.
      route('POST /v1/tools/run', {
        minimum: 'operator',
        caller: 'any',
        capability: spend,
        consultsGrants: true,
        // Not `idempotent`: the kernel's receipt keeps the answer (masked output) on disk for its window, which this route's audit line denies.
        // The service keeps the ids of the runs going in memory instead and refuses a resend of one that is still running.
        naturallyIdempotent:
          'a request id that is still running is refused and runs nothing a second time (an in-memory guard in the run service); a finished run is never replayed, so no output is kept',
        noStore: true,
        audit: {
          skip: 'the daemon logs the tool and install names and the ferret that ran it; no argument, output or value is recorded',
        },
        guard: {
          none: "the tool's output with every secret the Vault holds masked, or a refusal sentence; never a value",
        },
      }),
      // A ferret asks, on its own credential: it raises ONE ask for the owner and installs nothing. The owner's answer (Asks' own passkey-guarded
      // route) is what installs, so a ferret cannot widen what it can run by asking. The project is the folder the ferret works in.
      route('POST /v1/tools/need', {
        minimum: 'operator',
        caller: 'any',
        capability: use,
        noStore: true,
        audit: audit('fleet.configured:tool-need'),
        guard: TEXT,
        naturallyIdempotent:
          'a repeat of a request while its ask is open answers that ask and raises no second one; nothing is installed by asking',
      }),
      route('POST /v1/tools/use', {
        minimum: 'operator',
        caller: 'person',
        capability: configure,
        noStore: true,
        audit: audit('fleet.configured:tool-use'),
        guard: TEXT,
        naturallyIdempotent: STORED,
      }),
      // A person's rows for a tool with a login, and its yes that lasts (point 129). A ferret never reads the cluster addresses in them,
      // changes a row or takes another's yes back: it asks on the agenda, and the owner's answer is the yes.
      route('GET /v1/tools/acts', {
        minimum: 'operator',
        caller: 'person',
        capability: use,
        noStore: true,
        audit: READ,
        guard: {
          none: 'row names and settings, and the words of a yes that lasts (which cluster and namespace); never a secret value',
        },
      }),
      route('POST /v1/tools/acts', {
        minimum: 'operator',
        caller: 'person',
        capability: configure,
        noStore: true,
        audit: audit('fleet.configured:tool-acts'),
        guard: TEXT,
        naturallyIdempotent:
          'the row is named with its new value, so a repeat leaves the same file; a looser value is held for the owner',
      }),
      route('POST /v1/tools/acts/take-back', {
        minimum: 'operator',
        caller: 'person',
        capability: configure,
        noStore: true,
        audit: audit('fleet.configured:tool-acts-take-back'),
        guard: TEXT,
        naturallyIdempotent: 'taking back a yes that is already gone changes nothing',
      }),
      route('DELETE /v1/tools/installs/:tool/:install', {
        minimum: 'operator',
        caller: 'person',
        capability: configure,
        noStore: true,
        audit: audit('fleet.configured:tool-remove'),
        guard: TEXT,
        naturallyIdempotent: STORED,
      }),
    ],
    cli: [
      verb('tool add', {
        summary: 'install a tool in a project: from a package folder, or a tool already added',
        args: [{ name: 'source', help: 'a package folder (with tool.yaml), or the name of a tool already added' }],
        options: [
          { flag: '--project <project>', help: 'the project: its name, id or folder', required: true },
          {
            flag: '--as <name>',
            help: 'this install’s name (the same tool can be installed again under another)',
            required: true,
          },
          {
            flag: '--secret <slot=NAME>',
            help: 'point a secret slot at a secret of that name (repeatable); the value is never typed here',
          },
          { flag: '--skip-sign-in', help: 'do not sign in now; the install waits on the sign-in list' },
          { flag: '--json', help: 'print the answer as JSON' },
        ],
      }),
      verb('tool run', {
        summary:
          'run a tool with its install’s secrets in that one process (the wrapper on a ferret’s path calls this)',
        args: [
          {
            name: 'tool',
            help: 'the tool, or tool:install to pick an install; then -- and the tool’s own arguments',
            variadic: true,
          },
        ],
        options: [],
      }),
      verb('tool need', {
        summary: 'ask the owner for a tool this project does not have (the owner allows it; a ferret asks)',
        args: [{ name: 'tool', help: 'the name of a tool already added on this machine' }],
        options: [
          { flag: '--why <reason>', help: 'one line: why this ferret needs it', required: true },
          { flag: '--update', help: 'ask for the newer version of a tool this project already has' },
          { flag: '--json', help: 'print the answer as JSON' },
        ],
      }),
      verb('tool update', {
        summary: 'see what a newer version of a project’s tool would change, and update to it (a person)',
        args: [{ name: 'tool', help: 'the tool’s name' }],
        options: [
          { flag: '--project <project>', help: 'the project, when more than one has this tool' },
          { flag: '--to <revision>', help: 'update to the revision shown; without it, nothing changes' },
          { flag: '--seen <mark>', help: 'the mark printed beside that revision: what you read is what you approve' },
          { flag: '--json', help: 'print the answer as JSON' },
        ],
      }),
      verb('tool undo', {
        summary: 'go back to the version a project’s tool ran before its last update',
        args: [{ name: 'tool', help: 'the tool’s name' }],
        options: [
          { flag: '--project <project>', help: 'the project, when more than one has this tool' },
          { flag: '--json', help: 'print the answer as JSON' },
        ],
      }),
      verb('tool search', {
        summary: 'search the Nix package list for a tool (read once per pin, searched on this machine)',
        args: [{ name: 'query', help: 'words in the package name or its description', variadic: true }],
        options: [
          { flag: '--limit <n>', help: 'how many to show (at most 50; 20 by default)' },
          { flag: '--system <system>', help: 'only what builds on this Nix system, such as aarch64-darwin' },
          { flag: '--json', help: 'print the answer as JSON' },
        ],
      }),
      verb('tool ls', {
        summary: 'the tools added, and every install of them',
        args: [],
        options: [
          { flag: '--project <project>', help: 'only this project’s installs' },
          { flag: '--json', help: 'print the answer as JSON' },
        ],
      }),
      verb('tool show', {
        summary: 'one tool: its flake, sign-in, secrets, expiry and installs',
        args: [{ name: 'tool', help: 'the tool’s name' }],
        options: [
          {
            flag: '--files',
            help: 'print the complete portable manifest and skill files as JSON, without install mappings',
          },
          { flag: '--project <project>', help: 'only this project’s installs' },
          { flag: '--json', help: 'print the answer as JSON' },
        ],
      }),
      verb('tool rm', {
        summary: 'remove one install; the tool itself goes with its last install',
        args: [
          { name: 'tool', help: 'the tool’s name' },
          { name: 'install', help: 'the install’s name' },
        ],
        options: [
          { flag: '--project <project>', help: 'the project, when more than one has this install' },
          { flag: '--json', help: 'print the answer as JSON' },
        ],
      }),
      verb('tool use', {
        summary: 'choose the install ferrets of a project use for a tool by default',
        args: [
          { name: 'tool', help: 'the tool’s name' },
          { name: 'install', help: 'the install’s name' },
        ],
        options: [
          { flag: '--project <project>', help: 'the project, when more than one has this install' },
          { flag: '--json', help: 'print the answer as JSON' },
        ],
      }),
    ],
  },

  ui: {
    settings: [settingsTab('tools', { icon: 'wand-sparkles', group: 'tools', label: 'Project tools', order: 30 })],
  },

  data: {
    state: [
      TOOLS_PACKAGES_STATE,
      TOOLS_SKILLS_STATE,
      TOOLS_SEARCH_STATE,
      TOOLS_BUILDS_STATE,
      TOOLS_APPROVALS_STATE,
      TOOL_ASKS_STATE,
      TOOL_GRANTS_STATE,
      TOOL_NOTICES_STATE,
      TOOL_AUTHORING_SKILLS,
    ],
    config: [TOOL_INSTALLS_CONFIG],
  },

  hooks: {
    /** A tool's skill goes into every ferret of a project that installed it, the way Skills' own items reach one. */
    takes: [
      { hook: LaunchParts },
      { hook: RegistryParts, key: 'tool' },
      /** Logins' refresher asks for the installed tools and their time left here: Logins declares the slot, so it never reaches Tools (W1-20 part B). */
      { hook: LoginsToolRenewals, key: 'tools' },
    ],
  },

  permissions: {
    // `work`: the folder a tool starts in (a ferret's own); `agent-homes`: the wrappers on a ferret's path.
    roots: ['work', 'agent-homes'],
    // The skill folder is what a launch shares; the manifest beside it is not.
    shareTrees: true,
    // The Nix channel: its revision and package list (TL-1), read once per pin.
    network: [CHANNEL_HOST, CHANNEL_RELEASE_HOST],
    // `nix` builds a tool's pinned flake; the program of a run is allowed only while it runs (`tool-programs`).
    // test checks the declared executable with fixed -f/-x arguments; Nix itself registers the chosen GC root.
    spawn: ['nix', 'test', { resolver: 'tool-programs' }],
    secrets: [],
  },
});
