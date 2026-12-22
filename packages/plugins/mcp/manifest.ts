import { FerretChanged } from '@ferretry/core-ferrets/contract';
import { screenRouteDescriptors } from './manifest/screens.ts';
import { storedRouteDescriptors } from './manifest/stored.ts';
import { definePlugin, panel, renderer, route, settingsTab, refusedItemOptions, verb } from '@ferretry/kernel/manifest';
import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { UsagePort } from '@ferretry/plugin-usage/contract';
import { audit, cap } from '@ferretry/core-gate/contract';
import { ACTIONS_ROW_SLOT, FerretsChanged, FerretsPort, LaunchParts } from '@ferretry/core-ferrets/contract';
import { SealedDocumentsPort, VaultPort } from '@ferretry/core-vault/contract';
import { RegistryItems } from '@ferretry/plugin-registry/contract';
import { ClaudeCodePort } from '@ferretry/plugin-claude-code/contract';
import { LoginsPort } from '@ferretry/plugin-logins/contract';
import { ProjectsPort } from '@ferretry/plugin-projects/contract';
import { CHANNEL_LAUNCH_ENV } from '@ferretry/plugin-runtimes/contract';
import {
  COMPONENT_MCP_SLOT,
  PROFILE_COMPONENTS_KEY,
  ProfileMcpSource,
  RuntimesHostMcpPort,
  RuntimesPort,
} from '@ferretry/plugin-runtimes/contract';
import {
  MCP_AUDIT,
  MCP_CATALOG_STATE,
  MCP_CONFIG,
  MCP_EVENING_STATE,
  MCP_TRUST_CONFIG,
  MCP_INVENTORY_STATE,
  MCP_OAUTH_SECRETS,
  MCP_OAUTH_STATE,
  MCP_PAYLOADS_STATE,
  MCP_READ_MODELS,
  MCP_WRAPPER_CONFIG,
  MCP_WORDS,
  MCP_SIGN_IN_ASKS_STATE,
  MCP_TOKEN_BINDINGS_STATE,
  MCP_WRAPPER_GRANTS_STATE,
  McpFerretsBehind,
  McpHarnessTrust,
  McpLaunchNames,
  McpPort,
  McpServerAdded,
  McpSignInChanged,
  McpScreensChanged,
  SIGN_IN_SECRET_NAME,
} from './contract/index.ts';
/**
 * MCP (§2.3): MCP servers as items. Routes are today's mounts (`mcp-inventory.ts`, `mcp-oauth.ts`, `session-mcp.ts`),
 * descriptor fields copied exactly. Paths follow §3.2/§1.4: `/v1/fleet/mcp-auth…` → `/v1/mcp/auth…`;
 * `/v1/sessions/:sessionId/…` → `/v1/ferrets/:ferretId/…`.
 *
 * REACH. A check starts the owner's own stdio command (any program) and reaches the server it checks. The program is
 * allowed by the `mcp-check` spawn resolver (`daemon/lib/check-reach.ts`): ONLY the one command of the one approved
 * server being checked, for as long as that check runs. The hosts are the `mcp-sign-in` resolver's (`daemon/lib/reach.ts`):
 * the servers with a web address, the sign-ins on file and the hosts a sign-in in flight discovered.
 */
export default definePlugin({
  id: 'mcp',
  title: 'MCP',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['item', 'command', 'view'],
  words: MCP_WORDS,
  // The wrapper (`mcp-wrapper`): one child process per signed-in remote server, started as `fyd --plugin-child mcp-wrapper`.
  // `fyd --check` starts it, so a binary without it is seen at once.
  workers: ['mcp-wrapper'],
  // The tail half: the wrappers run in the Tail host (FT-22). `joins` hands this plugin a peer to the host it does not own,
  // confined to names starting `mcp.`.
  tail: { entry: 'tail/index.ts', joins: 'tails' },
  // `sealed`: the sign-in's own refresh tokens and client secrets (MCP_OAUTH_SECRETS), never another plugin's.
  needs: { ferrets: FerretsPort, vault: VaultPort, sealed: SealedDocumentsPort, asks: AsksPortV2 },
  // Optional (lead ruling): Claude Code answers which project servers it approved for a ferret, read from its OWN
  // home (MCP has no root there); Projects answers the registered roots a launch folder belongs to. Off = fail closed
  // (no project server bound) and each folder its own project. Codex is not asked: its answer is always `not-taken`
  // (today handed a Codex launch nothing), so MCP answers that itself, whether or not Codex's daemon half is built.
  // Runtimes answers the published accounts (a runtime's home, read through its bounded reader), the profile layers
  // that say which items a runtime carries, a launch's runtime, and a login add's runtime and profile (it also takes
  // the one `mcp/<name>` layer). Off = no accounts and no item on any launch. Logins answers the account (email or plan)
  // that tells two look-alike runtimes apart in "Seen by" (the app half reads `GET /v1/logins`; off = the profile words).
  // Usage supplies the live owner zone for the evening job. Screen approvals and switches belong to MCP's catalog state.
  // Kiro answers one fact (whether its chat launch trusts the folder) through MCP's own `mcp.harness-trust` hook, which Kiro takes: Kiro uses MCP (the required repository-files gate), so MCP never uses Kiro. None of these uses MCP, so the graph stays acyclic. With Usage off the evening job does nothing.
  uses: {
    claudeCode: ClaudeCodePort,
    logins: LoginsPort,
    projects: ProjectsPort,
    runtimes: RuntimesPort,
    // The server tables of the host's own two setup files, for the MCP first run: the port names MCP as its only taker.
    hostMcp: RuntimesHostMcpPort,
    usage: UsagePort,
  },
  provides: { mcp: McpPort },

  actions: {
    routes: [
      ...screenRouteDescriptors,
      ...storedRouteDescriptors,
      // ── inventory and check (docs/mcp-scopes.md) ────────────────────────────────────────────────────────────────
      route('GET /v1/mcp', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: 'a read; the inventory is not recorded today' },
        guard: { none: 'addresses without their query, programs without arguments; no pane text, no secret' },
      }),
      route('POST /v1/mcp/check', {
        minimum: 'operator',
        caller: 'any',
        // A check can START A COMMAND (a stdio server), so it is governed as running one.
        capability: cap('terminal', 'use'),
        noStore: true,
        audit: { skip: 'not recorded today (no rule in lib/audit/routes.ts)' },
        guard: { none: 'tool names and a sentence that quotes no token' },
      }),
      route('GET /v1/ferrets/:ferretId/mcp/servers', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('filesystem', 'use'),
        noStore: true,
        audit: { skip: 'a read; the inventory is not recorded today' },
        guard: { none: 'addresses without their query, programs without arguments; no pane text, no secret' },
      }),

      // ── approving ONE project server of Claude Code (owner !A676): the same gate as a project-file write ───────────
      route('POST /v1/ferrets/:ferretId/mcp/servers/approve/preview', {
        minimum: 'operator',
        caller: 'any',
        // A read with a body: it reads the project's .mcp.json and writes nothing.
        capability: cap('filesystem', 'use'),
        noStore: true,
        audit: { skip: 'a read; nothing is written' },
        guard: {
          none: 'the program and its arguments (masked) or an address without its query, and variable NAMES; no value',
        },
      }),
      route('POST /v1/ferrets/:ferretId/mcp/servers/approve', {
        minimum: 'operator',
        caller: 'person',
        // Writes one key of the project's .claude/settings.local.json: a write into a person's files, so the same
        // capability (and passkey step-up from a remote device) as adding a server to .mcp.json.
        capability: cap('filesystem', 'configure'),
        noStore: true,
        audit: audit(MCP_AUDIT.approveProject),
        guard: {
          none: 'the server name, whether it is approved now, and whether Claude Code still asks to trust the folder',
        },
      }),

      // ── what the person approved, by scope (REG-W1c): read with fleet.use, narrow or take back with fleet.configure ────
      route('GET /v1/mcp/trust', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: 'a read; nothing is written' },
        guard: {
          none: 'the repositories and organizations approved and the server names; no command, address or value',
        },
      }),
      route('POST /v1/mcp/trust/revoke', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit(MCP_AUDIT.trustChange),
        guard: { none: 'the approval id; no command, address or value' },
        naturallyIdempotent: 'taking an approval back twice leaves it gone; the second answers that it is already gone',
      }),
      route('POST /v1/mcp/trust/narrow', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit(MCP_AUDIT.trustChange),
        guard: { none: 'the approval id and the scope it is narrowed to; no command, address or value' },
        naturallyIdempotent: 'narrowing to a scope it already is refuses; it never widens',
      }),

      // ── a repository's harness files (hooks, env, status line, helpers, rules) behind the same approval (REG-W1d) ──────
      route('GET /v1/ferrets/:ferretId/mcp/repo-files', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('filesystem', 'use'),
        noStore: true,
        audit: { skip: 'a read; nothing is written' },
        guard: {
          none: "the repository files are the person's own text, shown in full on purpose (a command must be read to be approved); a stored secret in them is masked",
        },
      }),
      route('POST /v1/ferrets/:ferretId/mcp/repo-files/approve', {
        minimum: 'operator',
        caller: 'person',
        // What it approves is code that runs as the ferret, durably, and the tap starts the ferrets that were refused for it: a
        // setting of the FLEET, so fleet.configure (with the ordinary passkey step-up of a governed device), never filesystem.configure.
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit(MCP_AUDIT.approveRepoFiles),
        guard: { none: 'whether it is approved now and how many ferrets started again; no command' },
        naturallyIdempotent:
          'approving a digest that is already approved changes nothing and starts no ferret twice; a changed digest refuses with repo_files_changed',
      }),

      // ── on/off for one row, per ferret or per project (REG-W1): a setting of the fleet, so fleet.configure ───────────
      route('POST /v1/ferrets/:ferretId/mcp/servers/switch', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit(MCP_AUDIT.switchServer),
        guard: { none: 'the server name, which switch and its value; no command, address or value' },
        naturallyIdempotent:
          'sets one switch to a value (or clears it); setting it again to the same value changes nothing',
      }),

      // ── adopting a server this machine declares (the MCP first run): the request names a row and a layer, never a value ──
      route('GET /v1/mcp/servers/adopt', {
        minimum: 'operator',
        caller: 'person',
        // It shows the commands and arguments written in repository files, so it is a read of files.
        capability: cap('filesystem', 'use'),
        noStore: true,
        audit: { skip: 'a read; nothing is written' },
        guard: {
          none: 'programs, arguments and addresses with each key replaced by its name, variable names and non-secret values',
        },
      }),
      route('POST /v1/mcp/servers/adopt', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit(MCP_AUDIT.addMachine),
        guard: { none: 'the server name, its layer, profile names and secret NAMES; no value' },
        naturallyIdempotent: 'adding the same server again leaves one server and one secret for each key',
      }),

      // ── sign-in (docs/mcp-oauth.md): fleet.configure for every act, fleet.use for the read ───────────────────────
      route('GET /v1/mcp/auth', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: 'a read; it says THAT a server is signed in and until when, never with what' },
        guard: { none: 'secret names and expiries, never a token (S174)' },
      }),
      route('POST /v1/mcp/auth/:component', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit(MCP_AUDIT.signIn),
        guard: { none: 'an authorization URL anybody may open; no token' },
      }),
      route('DELETE /v1/mcp/auth/:component', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit(MCP_AUDIT.signOut),
        guard: { none: 'whether it was removed and revoked, no token' },
      }),
      route('POST /v1/mcp/auth/:component/refresh', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit(MCP_AUDIT.refresh),
        naturallyIdempotent:
          'renews one sign-in; a repeat renews again, and a renewal already running is joined, not repeated',
        guard: { none: 'the connection facts and why a renewal failed, in fixed words; no token' },
      }),
      route('POST /v1/mcp/auth/flows/:flowId', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit(MCP_AUDIT.signInFinish),
        guard: {
          none: 'the connection facts; the callback address (a code) is accepted in the body and never repeated',
        },
      }),
      route('DELETE /v1/mcp/auth/flows/:flowId', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit(MCP_AUDIT.signInCancel),
        guard: { none: 'a flow id and whether it was cancelled' },
      }),

      // ── adding a server for one ferret: ONE ROUTE PER SCOPE, exactly one capability each (G176) ──────────────────
      // Registered deeper paths first in today's table; the router here sorts by specificity.
      route('POST /v1/ferrets/:ferretId/mcp/project/preview', {
        minimum: 'operator',
        caller: 'any',
        // A read with a body: it reads the file and writes nothing.
        capability: cap('filesystem', 'use'),
        noStore: true,
        audit: { skip: 'previews write nothing and are not logged (G179)' },
        guard: { none: 'a diff of the project file; no secret value crosses (G180)' },
      }),
      route('POST /v1/ferrets/:ferretId/mcp/login/preview', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: 'previews write nothing and are not logged (G179)' },
        guard: { none: 'a runtime, a profile and a count; no secret value crosses (G180)' },
      }),
      route('POST /v1/ferrets/:ferretId/mcp/project', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('filesystem', 'configure'),
        noStore: true,
        audit: audit(MCP_AUDIT.addProject),
        guard: { none: 'the added name, path and etag' },
      }),
      route('POST /v1/ferrets/:ferretId/mcp/login', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit(MCP_AUDIT.addLogin),
        guard: { none: 'the added name, runtime and profile' },
      }),
      // ── adding a server for EVERY ferret: no ferret in the path; the item is machine-level (`everywhere: true`) ────
      // The preview LOOKS OUTWARD (one unauthenticated probe of the typed address), so it has the add's own gate: a person's
      // fleet.configure. A limited device or a ferret credential must not be able to aim this daemon at a host and port.
      route('POST /v1/mcp/servers/preview', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: { skip: 'previews write nothing and are not logged (G179)' },
        guard: { none: 'whether it replaces a server, a ferret count and whether the address asks for a sign-in' },
      }),
      route('POST /v1/mcp/servers', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit(MCP_AUDIT.addMachine),
        guard: { none: 'the added name and whether it signs in' },
      }),
      // The ONE route that hands a secret value back (docs/secrets.md › The one exception): a running ferret asks for the
      // renewed token behind one of ITS OWN launch's sign-in variables, so Claude's `headersHelper` keeps it current. The
      // handler refuses every caller but that ferret's own session credential (the admin token with a session header,
      // a person, a device, the warden and another ferret all get 403).
      route('POST /v1/ferrets/:ferretId/mcp/token', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('secrets', 'use'),
        noStore: true,
        audit: audit('secrets.used'),
        guard: {
          none: 'the one sanctioned exception: the answering ferret’s own sign-in token, in a bearer header, to that ferret only',
        },
      }),
      route('GET /v1/ferrets/:ferretId/mcp', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('filesystem', 'use'),
        noStore: true,
        audit: { skip: 'a read of the project file listing' },
        guard: { none: 'server names and transports of the project file' },
      }),
    ],
    cli: [
      verb('mcp serve', {
        summary: 'serve the terminal and browser tools over MCP on stdin/stdout, as this agent session',
        args: [],
      }),
      verb('mcp ls', {
        summary: 'list the MCP servers a ferret sees, by scope, with approval and sign-in',
        args: [],
        options: [
          { flag: '--session <id>', help: 'list them as this ferret sees them', hidden: true },
          { flag: '--machine', help: 'list them for the whole machine instead of one ferret', hidden: true },
          { flag: '--json', help: 'print the answer as JSON' },
        ],
      }),
      verb('mcp check', {
        summary: 'connect to one MCP server and list its tools, by name or id',
        args: [{ name: 'server', help: 'the MCP server to check; every one it can see when left out' }],
        options: [
          {
            flag: '--session <id>',
            help: 'check it as this ferret reaches it (default: this one, when run inside one)',
          },
          { flag: '--machine', help: 'pick the server from the whole machine instead of one ferret' },
          {
            flag: '--scope <scope>',
            help: 'when the name is declared twice: ferretry, component, user, project or local',
          },
          { flag: '--json', help: 'print the protocol result' },
        ],
      }),
      verb('mcp token', {
        summary: 'print this ferret’s current MCP sign-in header (what Claude’s headersHelper runs)',
        args: [{ name: 'variable', help: 'the sign-in variable, FY_MCP_<NAME>_<DIGEST>_TOKEN' }],
        options: [],
      }),
      verb('mcp add', {
        summary: 'add an MCP server item',
        args: [{ name: 'name', help: 'the MCP server item’s name' }],
        options: [
          ...refusedItemOptions(['command', 'arg', 'url', 'env']),
          { flag: '--file <path>', help: "the item's text, from a local file (- reads standard input)" },
          { flag: '--command <command>', help: 'MCP: the command to run' },
          { flag: '--arg <arg>', help: 'MCP: one argument; repeat it' },
          { flag: '--url <url>', help: 'MCP: the server address, instead of a command' },
          { flag: '--env <NAME=value>', help: 'MCP: one environment variable; repeat it' },
          { flag: '--dry-run', help: 'show what would change, and change nothing' },
          { flag: '-y, --yes', help: 'go ahead without asking' },
          { flag: '--json', help: 'print the answer as JSON' },
        ],
      }),
      verb('mcp show', {
        summary: 'one MCP server item and where it is used',
        args: [{ name: 'name', help: 'the MCP server item’s name' }],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
      verb('mcp edit', {
        summary: 'change an MCP server item; every profile and runtime that uses it changes too',
        args: [{ name: 'name', help: 'the MCP server item’s name' }],
        options: [
          ...refusedItemOptions(['command', 'arg', 'url', 'env']),
          { flag: '--file <path>', help: "the item's text, from a local file (- reads standard input)" },
          { flag: '--command <command>', help: 'MCP: the command to run' },
          { flag: '--arg <arg>', help: 'MCP: one argument; repeat it' },
          { flag: '--url <url>', help: 'MCP: the server address, instead of a command' },
          { flag: '--env <NAME=value>', help: 'MCP: one environment variable; repeat it' },
          { flag: '--dry-run', help: 'show what would change, and change nothing' },
          { flag: '-y, --yes', help: 'go ahead without asking' },
          { flag: '--json', help: 'print the answer as JSON' },
        ],
      }),
      verb('mcp rm', {
        summary: 'remove an MCP server item',
        args: [{ name: 'name', help: 'the MCP server item’s name' }],
        options: [
          { flag: '--remove-from-profiles', help: 'take it out of every profile that has it first' },
          { flag: '--dry-run', help: 'show what would change, and change nothing' },
          { flag: '-y, --yes', help: 'go ahead without asking' },
          { flag: '--json', help: 'print the answer as JSON' },
        ],
      }),
    ],
  },

  ui: {
    renderers: [renderer('ask', { source: 'overnight-sign-ins' })],
    // Info › Folder › MCP and the Tools row of a ferret (docs/mcp-scopes.md).
    panels: [
      panel('ferret.side', { id: 'mcp-servers', order: 40 }),
      // Ferrets' Actions ▾ menu: MCP's own row, "Add MCP server…".
      panel(ACTIONS_ROW_SLOT, { id: 'add-mcp-row', order: 10 }),
      // Runtimes' Profiles library offers this under each MCP server's row (its contract/slots.ts): where it stands.
      panel(COMPONENT_MCP_SLOT, { id: 'component-status', order: 10 }),
    ],
    settings: [
      // Where every remote server stands, with Refresh and Sign in (tool rows join in a later wave).
      settingsTab('sign-ins', {
        icon: 'key-round',
        group: 'tools',
        label: 'Sign-ins',
        order: 51,
        keywords: ['sign in', 'sign-ins', 'signin', 'login', 'oauth', 'refresh', 'renew', 'token', 'expires', 'mcp'],
      }),
      settingsTab('mcp', {
        icon: 'plug-zap',
        group: 'tools',
        label: 'MCP servers',
        order: 50,
        // v4 called these "components" and showed them "Built from"; its OAuth sign-in is on each server's row.
        keywords: ['components', 'component', 'mcp', 'oauth', 'sign in', 'built from', 'servers', 'connectors'],
      }),
    ],
  },

  /** Never reached by a ferret, through any root: the sealed OAuth refresh tokens and client secrets (`PrivacyDecl`). */
  privacy: {
    private: ['oauth-secrets.json'],
    public: [
      {
        path: 'token-bindings.json',
        reason: 'Committed launch receipts and secret names only; no token, grant credential or secret value.',
      },
      {
        path: 'oauth.json',
        reason:
          'Sign-in facts that are not secret: issuer, endpoints, client id and expiry, never a token; the refresh tokens are sealed in oauth-secrets.json.',
      },
    ],
  },
  data: {
    state: [
      MCP_INVENTORY_STATE,
      MCP_CATALOG_STATE,
      MCP_OAUTH_STATE,
      MCP_OAUTH_SECRETS.state,
      MCP_PAYLOADS_STATE,
      MCP_EVENING_STATE,
      MCP_WRAPPER_GRANTS_STATE,
      MCP_SIGN_IN_ASKS_STATE,
      MCP_TOKEN_BINDINGS_STATE,
    ],
    config: [MCP_CONFIG, MCP_TRUST_CONFIG, MCP_WRAPPER_CONFIG],
    readModels: MCP_READ_MODELS,
    publishes: [McpSignInChanged, McpServerAdded, McpScreensChanged, McpFerretsBehind],
    // A ferret that ended no longer holds a wrapper credential.
    subscribes: [FerretsChanged],
  },

  hooks: {
    // Kiro (which uses MCP for the repository-files gate) answers its own trust switch through this, so MCP never uses Kiro.
    offers: [{ hook: McpHarnessTrust }, { hook: McpLaunchNames }],
    // Runtimes reads the `mcp` components a profile names through this plugin, which alone owns them (its `takers` list).
    takes: [
      { hook: FerretChanged },
      { hook: LaunchParts },
      { hook: ProfileMcpSource, key: PROFILE_COMPONENTS_KEY },
      // Registry shares this plugin's servers and installs a catalog's servers through it (the kind it owns).
      { hook: RegistryItems, key: 'mcp' },
    ],
  },

  doctor: ['mcp-inventory'],

  permissions: {
    // `work`: a ferret's own folder. `imports`: ONLY the `.mcp.json` of a registered project root or a live managed
    // worktree, read-only (lead ruling (B); `daemon/adapters/project-root-files.ts`).
    roots: ['work', 'imports', 'project-files', 'downloads'],
    // `downloads`: the neutral folders a riding server is started in (`daemon/adapters/neutral-folder.ts`), emptied and narrowed to `0500`.
    setMode: true,
    // The daemon's own PATH, which a riding server is given (without an entry in a repository), the absolute `env` and the daemon's
    // ordinary variables (user, locale and certificates, never proxies) the neutral launch passes (`hostFacts.neutralLaunch()`), and nothing else of it.
    hostFacts: true,
    // The MCP first run asks whether an absolute path in a variable is really there: such a value stays plain.
    checkDirectory: true,
    // A catalog install adds a server to a project's `.mcp.json` (the root of a project or worktree the daemon knows) and nothing else there.
    projectFiles: ['.mcp.json'],
    // `fy mcp serve` reads whether the launch gave Claude the channel flag (the Claude channel, docs/claude-channel.md).
    cliEnvReads: [CHANNEL_LAUNCH_ENV],
    // Sign-in: the servers being signed in to, and the issuer and endpoints their metadata named, answered by the
    // `mcp-sign-in` resolver (`daemon/lib/reach.ts`). A check reaches the same hosts.
    network: [{ resolver: 'mcp-sign-in' }],
    // A check's stdio command: the one being checked, while it is checked (`mcp-check`).
    spawn: [{ resolver: 'mcp-check' }, 'git', '$daemon'],
    // A check starts a command for a runtime: the secrets that runtime's profile references may go into that one child
    // (`VaultApi.childEnvironmentForRuntime`), and nothing else beyond this plugin's own server entries.
    profileSecrets: true,
    secrets: [],
    // The OAuth access tokens a sign-in files in the Vault (`mcpOAuthSecretNames`): today's exact names, and no others.
    mintedSecrets: [SIGN_IN_SECRET_NAME],
    // Create-only: an adopt never replaces a secret that is held, and takes back its own creates by name. The keys it
    // files (`MCPKEY_*`) are not minted names, so this plugin can never read one.
    createSecrets: true,
    // Reads back ONLY a sign-in's access token this plugin itself minted, for the one route above (the Vault's `mintedValueOf` reader).
    revealMinted: true,
  },
});
