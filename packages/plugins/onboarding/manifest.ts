import { appAction, definePlugin, panel, route, screen, settingsTab, verb } from '@ferretry/kernel/manifest';
import {
  ONBOARDING_AUDIT,
  ONBOARDING_NIX,
  ONBOARDING_PROGRESS,
  ONBOARDING_READ_MODELS,
  ONBOARDING_WORDS,
  OnboardingChanged,
  OnboardingPort,
} from './contract/index.ts';
import { FerretsPort } from '@ferretry/core-ferrets/contract';
import { TUNNEL_PROGRAM_SLOT, TunnelProgramPort } from '@ferretry/plugin-connections/contract';
import { LoginsPort } from '@ferretry/plugin-logins/contract';
import { McpPort } from '@ferretry/plugin-mcp/contract';
import { RuntimesPort } from '@ferretry/plugin-runtimes/contract';
import { audit, cap, GatePort } from '@ferretry/core-gate/contract';

/**
 * Onboarding (§2.3, §6.1): the first run. It lists the steps every plugin declared in its manifest (the post-build
 * snapshot) and records the answers. A step's live check is a route its owning plugin declares, which the app calls
 * (Claude Code / Codex: their update view; Shells: `GET /v1/shells/nix`; Runtimes: the setup scan). Replaces today's
 * `fleet setup scan` (`fleet.configure`) and the app's onboarding feature, so the descriptors follow the scan's: reading
 * progress is `fleet.use`; recording an answer is `fleet.configure`, a person's act. None of them grants anything.
 */
export default definePlugin({
  id: 'onboarding',
  title: 'Onboarding',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['onboarding', 'command', 'view'],
  words: ONBOARDING_WORDS,

  // Runtimes is optional: it says whether the machine is set up (it has a runtime). Off, the answer is "not set up".
  // Logins offers the provider catalog the "Which AI do you want to use?" page lists under Others; Ferrets says which harnesses are
  // installed (the page lists those, never a list of its own).
  // MCP is optional: it lists the servers the first run's MCP steps offer. Off, that list says MCP is off.
  // Connections owns the tunnel's program (this plugin is that port's one taker): it finds and loads it, the press and its job are here.
  // Off, "Cloudflare tunnel" is no row (a Mac keeps Homebrew's).
  // Gate records who pressed an install (tool names only): the install job writes its own rows. Gate is always on in a real
  // daemon; `uses` (not `needs`) keeps every host that boots Onboarding alone from having to fake it.
  uses: {
    gate: GatePort,
    runtimes: RuntimesPort,
    logins: LoginsPort,
    ferrets: FerretsPort,
    mcp: McpPort,
    tunnelProgram: TunnelProgramPort,
  },
  provides: { onboarding: OnboardingPort },

  actions: {
    routes: [
      route('GET /v1/onboarding', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: 'a read' },
        guard: { none: 'step titles, states and step ids and states only' },
      }),
      route('GET /v1/onboarding/host-tools', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: 'a read' },
        guard: {
          none: 'tool names, whether each is on this machine and the command that gets it; no path outside the tool locations',
        },
      }),
      route('GET /v1/onboarding/tools', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: 'a read' },
        guard: {
          none: "tool names, whether each is on this machine, the fixed command that gets it and where it comes from; the running job's states",
        },
      }),
      // Installing is an act of the owner: a person, never a ferret; the same right as installing from a catalog.
      route('POST /v1/onboarding/tools/install', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: {
          skip: 'the install job records who pressed and which tools it got (fleet.configured:tools-install), names only',
        },
        guard: { none: 'the job: tool ids and their states; nothing of the machine beyond that' },
        naturallyIdempotent:
          'one job at a time: a press while one runs answers the running job; a press for tools already here installs nothing',
      }),
      // The MCP first run (registry design, MCP › First run): the deduped list of every server this machine's harnesses and repos declare.
      route('GET /v1/onboarding/mcp/scan', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: 'a read; names, addresses and key NAMES only, never a value' },
        guard: {
          none: 'server names, programs or web origins without arguments or URL paths, and the names of variables that hold a key',
        },
      }),
      route('POST /v1/onboarding/steps/:plugin/:stepId', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: { skip: 'records which step the owner has answered; grants nothing' },
        guard: { none: 'the step state' },
      }),
      route('POST /v1/onboarding/reset', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit(ONBOARDING_AUDIT.reset),
        guard: { none: 'nothing is returned' },
      }),
    ],
    cli: [
      verb('onboard', {
        summary: 'run the first run at a terminal: find what you have, ask only what is missing',
        args: [],
        options: [
          { flag: '-y, --yes', help: 'go ahead without asking' },
          { flag: '--check', help: 'say what is present and what is missing, and change nothing' },
          { flag: '--json', help: 'print the answer as JSON' },
        ],
      }),
      // The question-by-question machine setup, as v4's `daemon setup`: it drives the routes Runtimes serves to the app.
      verb('daemon setup', {
        summary: 'set this machine up: install the tools, then choose whether to use your Claude Code and Codex',
        args: [],
        options: [
          { flag: '--dry-run', help: 'show what would change and change nothing' },
          { flag: '-y, --yes', help: 'accepted for scripts; setup still asks its questions, so it needs a terminal' },
          { flag: '--json', help: 'print the change and its outcome as JSON' },
        ],
      }),
      verb('onboard status', {
        summary: 'the first-run steps and where each stands',
        args: [],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
      verb('onboard mcp scan', {
        summary: 'list the MCP servers this machine declares, one entry each, and where each was found',
        args: [],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
      verb('onboard mcp import', {
        summary: 'pick which MCP servers to add, for every ferret or some profiles; keys become secrets',
        args: [],
        options: [],
      }),
      verb('onboard mcp status', {
        summary: 'the MCP servers added, and which still need a sign-in',
        args: [],
        options: [],
      }),
      verb('onboard mcp signin', {
        summary: 'sign in to one MCP server',
        args: [{ name: 'server', help: 'the MCP server to sign in to' }],
        options: [],
      }),
      verb('onboard mcp test', {
        summary: 'list each added MCP server’s tools, or say why it does not work',
        args: [{ name: 'server', help: 'one server; every added one when left out' }],
        options: [],
      }),
      verb('onboard reset', { summary: 'forget which steps were answered and start the first run again', args: [] }),
    ],
    // The Home stepper's buttons. Each sends the person to the place that does the job; the acts below are what those
    // places call, named here so the stepper's reads of Access, Projects and Ferrets are a declared consumption.
    app: [
      appAction('first-run.passkey', { on: 'daemon', label: 'Add a passkey', calls: 'POST /v1/passkeys' }),
      appAction('first-run.ferret', { on: 'daemon', label: 'New ferret', calls: 'POST /v1/ferrets' }),
      // The closing page's small "Connect GitHub" card asks, quietly, whether a GitHub account is connected (Git accounts' route, read loosely: a refusal means unknown).
      appAction('setup.github-accounts', {
        on: 'daemon',
        label: 'See whether a GitHub account is connected',
        calls: 'GET /v1/git-accounts',
      }),
      appAction('first-run.project', { on: 'daemon', label: 'Create a project', calls: 'POST /v1/projects' }),
      // Express files the one key it is given, by NAME (no route returns a value), and takes it away again when the person goes back.
      appAction('express.key-names', { on: 'daemon', label: 'Find a free name for the key', calls: 'GET /v1/secrets' }),
      appAction('express.save-key', { on: 'daemon', label: 'Save the key', calls: 'POST /v1/secrets' }),
      appAction('express.remove-key', { on: 'daemon', label: 'Remove the key', calls: 'DELETE /v1/secrets/:name' }),
      // The test of an Express setup is the first ferret's first real words, or the question it asks before it says any.
      appAction('express.first-words', {
        on: 'daemon',
        label: 'Read the first answer',
        calls: 'GET /v1/ferrets/:ferretId/conversation-rows',
      }),
      appAction('express.first-question', {
        on: 'daemon',
        label: 'Read what the first ferret asks',
        calls: 'GET /v1/ferrets/:ferretId/question',
      }),
    ],
  },

  ui: {
    screens: [
      // The setup flow: every plugin's declared steps as ONE multi-page stepper, drawn alone (no drawer, bars or side
      // column); it OFFERS the `onboarding.step` slot (contract/slots.ts), one panel mounted per page.
      screen('flow', { path: 'onboarding/setup', chrome: 'none' }),
      // The old steps list's address (and v4's `/d/<machine>/setup`): a bookmark or an old link lands in the flow.
      screen('steps', { path: 'onboarding/steps' }),
      screen('setup', { path: 'setup' }),
    ],
    // The way back to the steps screen for a machine that was paired but not set up: nothing else links to it.
    settings: [
      settingsTab('setup', { icon: 'rocket', group: 'agents', label: 'Setup', order: 60 }),
      // The tools list (tmux, git, Chrome, ...) with its one install button: the same component as the first-run page.
      settingsTab('tools', { icon: 'download', group: 'machine', label: 'Computer tools', order: 62 }),
    ],
    // Home: the first-run stepper (Pair > Passkey > Name > Claude Code > Codex > Project) while any step is open.
    panels: [
      panel('daemon.status', { id: 'first-run-stepper', order: 1 }),
      // Onboarding's own two pages: name this machine (the machine's) and appearance (this device's).
      // The first page of setup: which AI the person wants (the flow hides the pages of every harness not picked).
      panel('onboarding.step', { id: 'agents-step', order: 2 }),
      // The second page: one row per ticked tool with no login that works (shown only then).
      panel('onboarding.step', { id: 'sign-in-step', order: 3 }),
      panel('onboarding.step', { id: 'name-step', order: 5 }),
      // One Permissions page for every harness the person picked (Claude Code and Codex together).
      panel('onboarding.step', { id: 'permissions-step', order: 6 }),
      // The tools this machine lacks (tmux, git, Chrome, ...): shown only when one is missing.
      panel('onboarding.step', { id: 'host-tools-step', order: 7 }),
      panel('onboarding.step', { id: 'appearance-step', order: 1 }),
      // The MCP servers this machine already declares: pick, add, sign in and test (the page skips itself when none).
      panel('onboarding.step', { id: 'mcp-step', order: 55 }),
      // A computer's first page ("Needs you"): one line while tmux is missing, because no ferret can start without it.
      panel('home.needs', { id: 'tools-line', order: 24 }),
      // On the Connection card (Connections offers the slot): the tunnel is on and its program is missing, so one press gets it there.
      panel(TUNNEL_PROGRAM_SLOT, { id: 'tunnel-program', order: 10 }),
    ],
  },

  onboarding: [
    { id: 'agents', title: 'Which AI tools should your ferrets use?', order: 2, group: 'AI tools', stepHost: true },
    { id: 'sign-in', title: 'Sign in to your AI tools', order: 3, group: 'Sign in', stepHost: true },
    { id: 'name', title: 'Name this machine', order: 5, group: 'This machine', stepHost: true, asked: false },
    // A real question a person answers (no "Skip for now": the setup flow leaves it out), asked after sign-in.
    { id: 'permissions', title: 'How much may ferrets do alone?', order: 6, group: 'This machine', stepHost: true },
    // The tools page: right after "Which AI tools" (2) and before sign-in (3), so one press gets everything. Same order as
    // 'agents': flatten sorts by order, then id, and 'agents' < 'host-tools' < 'sign-in' (a test pins the three). It holds nothing
    // back and a finished setup is never reopened by it (`informational`); it skips itself when nothing it offers is missing.
    {
      id: 'host-tools',
      title: 'Tools on this machine',
      order: 2,
      group: 'This machine',
      stepHost: true,
      informational: true,
    },
    // After "Bring your setup over?": it holds nothing back, so a finished setup is never reopened by it.
    { id: 'mcp', title: 'Your MCP servers', order: 55, group: 'Your setup', stepHost: true, informational: true },
    {
      id: 'appearance',
      title: 'Appearance',
      order: 1,
      side: 'client',
      group: 'This device',
      stepHost: true,
      asked: false,
    },
  ],

  data: {
    state: [ONBOARDING_PROGRESS, ONBOARDING_NIX],
    readModels: ONBOARDING_READ_MODELS,
    publishes: [OnboardingChanged],
  },

  // tmux has Terminals' own doctor row; these are the rest of the tools Ferretry runs on.
  doctor: ['git', 'chrome', 'x11', 'cloudflared'],

  permissions: {
    roots: [],
    // releases.nixos.org: the pinned Nix installer, downloaded as the person; root checks its own copy of it.
    network: ['releases.nixos.org'],
    // `xcode-select -p`: whether a Mac has the Command Line Tools, asked BEFORE `git` (whose stub opens an install dialog).
    // `id -u` and `sudo -n -k true` say whether an install could run without a password; the install is ONE child, `sh -c` of the fixed text
    // of tool-recipes.ts (directly when already root or on Homebrew, else under `sudo -n`): nothing of a request becomes part of it.
    // `sh -c` of a second fixed text only looks whether a Linux machine has a font (adapters/tools-system.ts).
    spawn: ['xcode-select', 'id', 'sudo', 'sh', 'uname'],
    secrets: [],
    // A command's place on the daemon's search path (nothing is run), the Mac app folders Chrome lives in, the platform name.
    which: true,
    whichOverrides: ['FY_CLOUDFLARED'],
    checkDirectory: true,
    selfCounters: true,
  },
});
