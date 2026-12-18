import { audit, cap } from '@ferretry/core-gate/contract';
import { LaunchParts } from '@ferretry/core-ferrets/contract';
import { definePlugin, route, verb } from '@ferretry/kernel/manifest';
import { ProjectsPort } from '@ferretry/plugin-projects/contract';
import {
  TOOL_INSTALLS_CONFIG,
  TOOLS_PACKAGES_STATE,
  TOOLS_SKILLS_STATE,
  ToolsPort,
  TOOLS_WORDS,
} from './contract/index.ts';

const use = cap('fleet', 'use');
const configure = cap('fleet', 'configure');
const READ = { skip: 'a read of tool names, installs and secret pointers' } as const;
const TEXT = {
  none: 'tool names, project names and secret pointers; never a secret value, pane text or page text',
} as const;
const STORED = 'the same install named twice is refused (409) and a repeat of a use or a removal leaves the same file';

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

  /** Projects: a tool installs into one. Optional, so a machine without it boots and says why an add cannot be done. */
  uses: { projects: ProjectsPort },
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
      route('GET /v1/tools/sign-ins', {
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
      route('POST /v1/tools/use', {
        minimum: 'operator',
        caller: 'person',
        capability: configure,
        noStore: true,
        audit: audit('fleet.configured:tool-use'),
        guard: TEXT,
        naturallyIdempotent: STORED,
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

  data: {
    state: [TOOLS_PACKAGES_STATE, TOOLS_SKILLS_STATE],
    config: [TOOL_INSTALLS_CONFIG],
  },

  hooks: {
    /** A tool's skill goes into every ferret of a project that installed it, the way Skills' own items reach one. */
    takes: [{ hook: LaunchParts }],
  },

  permissions: {
    roots: [],
    // The skill folder is what a launch shares; the manifest beside it is not.
    shareTrees: true,
    network: [],
    spawn: [],
    secrets: [],
  },
});
