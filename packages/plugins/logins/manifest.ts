import { appAction, definePlugin, panel, route, settingsTab, verb } from '@ferretry/kernel/manifest';
import { HOSTED_APP_ORIGIN } from '@ferretry/kernel/contract';
import { audit, cap, GatePort, STEP_UP_ACTS } from '@ferretry/core-gate/contract';
import { FerretsPort, Logins } from '@ferretry/core-ferrets/contract';
import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { VaultPort } from '@ferretry/core-vault/contract';
import { BrowsersPort } from '@ferretry/plugin-browsers/contract';
import { PRESET_ENV_NAMES } from './contract/preset-env-names.ts';
import {
  ADD_RUNTIME_LOGIN_SLOT,
  ADD_RUNTIME_SIGN_IN_SLOT,
  CLAUDE_CODE_SIGN_IN_SLOT,
  CODEX_SIGN_IN_SLOT,
  ENDPOINTS_CONFIG,
  LOGIN_KINDS,
  LOGINS_AUDIT,
  LOGINS_CONFIG,
  LOGINS_CREDENTIALS,
  LOGINS_MODELS,
  LOGINS_MODEL_LISTS,
  LOGINS_HEALTH,
  LOGINS_NOTICES,
  LOGINS_PASSIVE_ASSIGNMENTS,
  LOGINS_READ_MODELS,
  LOGINS_WORDS,
  LoginChanged,
  LoginSignedIn,
  LoginChangesPort,
  LoginEnvImportPort,
  LoginsPort,
  LoginsBudget,
  LoginsQuota,
  LoginsUsedBy,
  MODELS_CONFIG,
  ModelsChanged,
} from './contract/index.ts';

/**
 * Logins (§2.3): the AI provider sign-ins, API keys, proxies and endpoints ferrets spend. It takes the five `logins:*`
 * keys from Ferrets and needs the Vault (secrets by name; there is no getter). Paths follow the plugin prefix
 * (`/v1/logins/…`, §3.2); today's `/v1/fleet/login*`, `/v1/fleet/credentials*` and `/v1/fleet/presets` (a retired word) move there, while `/v1/models*` keeps its path
 * come here, descriptors copied field for field (minimum, caller, capability, noStore).
 *
 * NOT HERE, on purpose: `GET/POST /v1/speedups…` (the provider test for voice speed-up keys) is Voice's and Usage's,
 * not a login's; and the `fleet/mcp-auth` sign-in is MCP's.
 */
export default definePlugin({
  id: 'logins',
  title: 'Logins',
  version: '5.0.0',
  api: 5,
  core: false,
  // `item`: an endpoint preset is a data item kind (§4.9), shareable through Catalogs.
  kinds: ['login', 'item', 'command', 'view'],
  words: LOGINS_WORDS,

  needs: { vault: VaultPort, gate: GatePort },
  // `asks` (P5's "a login ended" notice) and `ferrets` (`markLoginEnded`, which P1 calls) are `uses`, not `needs`: a hard need
  // would make every host that boots Logins supply both, and the one-time notice and mark must never stop a boot.
  uses: { browsers: BrowsersPort, ferrets: FerretsPort, asks: AsksPortV2 },
  provides: { logins: LoginsPort, loginChanges: LoginChangesPort, loginEnvImport: LoginEnvImportPort },

  actions: {
    routes: [
      // The sign-in flow (today's fleet-login.ts): one flow per harness, no shared abstraction.
      route('POST /v1/logins/sign-in', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit(LOGINS_AUDIT.signIn),
        guard: { none: 'a flow state names a verification URL and a device code, which authorize nothing alone' },
      }),
      route('GET /v1/logins/sign-in/:flowId', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: { skip: 'a read of a flow the person started; not recorded today' },
        guard: { none: 'a flow state names a verification URL and a device code, which authorize nothing alone' },
      }),
      route('POST /v1/logins/sign-in/:flowId', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit(LOGINS_AUDIT.signInAnswer),
        guard: { none: 'the code or address a person brings back goes to the harness child and is kept nowhere' },
      }),
      route('DELETE /v1/logins/sign-in/:flowId', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit(LOGINS_AUDIT.signInCancel),
        guard: { none: 'a flow state names a verification URL and a device code, which authorize nothing alone' },
        naturallyIdempotent:
          'cancel ends the flow; cancelling an ended flow answers the same ended flow and changes nothing',
      }),

      // The Claude 1-year token login (P2): `claude setup-token` on a private pty. The person starts it (a link comes back)
      // and brings one code back; the token goes from the child to the Vault and into no answer, log or audit line.
      route('POST /v1/logins/:loginId/token/start', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit(LOGINS_AUDIT.tokenStart),
        guard: { none: 'the answer is a sign-in link, which authorizes nothing alone; the token is never in it' },
      }),
      route('POST /v1/logins/:loginId/token/code', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit(LOGINS_AUDIT.tokenCode),
        guard: {
          none: 'the code a person brings back goes to the child and is kept nowhere; the token is filed in the Vault, never answered',
        },
      }),

      // The logins themselves (today's fleet-credentials.ts).
      route('GET /v1/logins', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: 'a read' },
        guard: { none: 'status words, usage windows and secret NAMES only; no token or digest has a field' },
      }),
      route('POST /v1/logins/:loginId/check', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: { skip: 'not recorded today (docs/audit.md has no Check now row); it spends nothing' },
        guard: { none: 'status words and usage windows only' },
        naturallyIdempotent: 'reads whether the login is signed in; repeating reads again and changes no setting',
      }),
      route('POST /v1/logins/:loginId/test', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit(LOGINS_AUDIT.loginTest),
        guard: { none: 'one fixed sentence per code; a provider body is never returned' },
      }),

      // One login changed (today's reviewed `credential.*` changes; Logins stages and applies its own
      // `config/logins/<id>.yaml`). Staging holds the change and says what applying it does; applying runs exactly that.
      route('POST /v1/logins/changes', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit(LOGINS_AUDIT.changeStage),
        guard: { none: 'a staged change names an intent and secret NAMES; a raw secret is refused, no value is held' },
      }),
      route('GET /v1/logins/changes/:changeId', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: { skip: 'a read of a staged change' },
        guard: { none: 'a staged change names an intent and secret NAMES; no value is held' },
      }),
      route('POST /v1/logins/changes/:changeId/apply', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure', { act: STEP_UP_ACTS.loosenConfig }),
        noStore: true,
        audit: audit(LOGINS_AUDIT.changeApply),
        guard: { none: 'an outcome of writes; it carries no token, only a login as the list shows it' },
        naturallyIdempotent: 'the first apply consumes the staged change; a repeat finds it gone and applies nothing',
      }),
      route('GET /v1/logins/presets', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'use'),
        audit: { skip: 'a read' },
        guard: { none: 'a preset names secrets only by the name they are suggested to be kept under' },
      }),

      // The model catalogs (today's models.ts): reads and a refresh that spends nothing.
      route('GET /v1/models', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: 'a read' },
        guard: { none: 'labels, model ids and tiers only' },
      }),
      // A picker's open: one read of a login's own model list, with its key on that one request to that one host, and
      // only when the held list is a day old or more. It can never aim a request at the provider on demand.
      route('POST /v1/logins/:loginId/model-list/refresh', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: {
          skip: 'each read of the key writes its own secrets.used (the list read, docs/audit.md); a refresh spends nothing',
        },
        guard: { none: 'model ids only; no key, price or provider body has a field' },
        naturallyIdempotent: 'refetches the model list of one login; repeating stores the same list',
      }),
      // "Refresh list": the same read at once. Configure, like the keyed Test, because it is the call that makes the
      // provider be asked whenever the caller likes (still held to the attempt cooldowns).
      route('POST /v1/logins/:loginId/model-list/force', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: {
          skip: 'each read of the key writes its own secrets.used (the list read, docs/audit.md); a refresh spends nothing',
        },
        guard: { none: 'model ids only; no key, price or provider body has a field' },
        naturallyIdempotent: 'refetches the model list of one login now; repeating stores the same list',
      }),
      route('POST /v1/models/refresh', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: 'a refresh is a read that spends nothing (no rule today)' },
        guard: { none: 'labels, model ids and tiers only' },
        naturallyIdempotent: 'rereads the model catalogs; repeating gives the same view',
      }),
      route('POST /v1/models/local/refresh', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: 'a read of this machine; it spends nothing (no rule today)' },
        guard: { none: 'model ids and sizes of a local server only' },
        naturallyIdempotent: 'rereads the models installed on this machine; repeating gives the same view',
      }),
    ],
    cli: [
      verb('login ls', {
        summary: 'the logins on this machine, with whether each works and its usage',
        args: [],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
      verb('login add', {
        summary: 'add a sign-in for a tool, or build one for a provider from its list',
        args: [
          {
            name: 'tool-or-provider',
            help: 'a tool (see `fy runtime scan`) or a provider (see `fy login presets`)',
            optional: true,
          },
        ],
        options: [
          { flag: '--label <label>', help: 'a name to tell this login apart from another with the same email' },
          { flag: '--id <id>', help: 'the id to give it (default: made from the tool and the label)' },
          { flag: '--no-sign-in', help: 'add the login without signing in now' },
          { flag: '--preset <id>', help: 'an environment login from a provider preset (see `fy login presets`)' },
          {
            flag: '--env <NAME=VALUE>',
            // biome-ignore lint/suspicious/noTemplateCurlyInString: a secret reference is the literal text `${secret:NAME}`
            help: 'an environment login variable: a plain value, or ${secret:NAME} for a secret (repeat it) (default: {})',
          },
          { flag: '--cloud-credential <reference>', help: 'aws-profile:<name>, gcloud-adc[:<path>] or azure-cli' },
          {
            flag: '--for <tool>',
            help: 'which tool a provider that drives several is listed under first',
          },
          { flag: '--from-env', help: 'import from the variables already set in this shell, instead of typing one' },
          { flag: '--test', help: 'test the login once it is added, the same as `login test`' },
          { flag: '--dry-run', help: 'show what would change, and change nothing' },
          { flag: '-y, --yes', help: 'do not ask before a change that removes or replaces something (for scripts)' },
          { flag: '--json', help: 'print the change and its outcome as JSON' },
        ],
      }),
      verb('login check', {
        summary: 'check now whether a sign-in still works (a refresh for Codex)',
        args: [{ name: 'id', help: 'the login' }],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
      verb('login test', {
        summary: 'test an environment sign-in with one call, the cheapest its provider allows',
        args: [{ name: 'id', help: 'the login' }],
        options: [
          {
            flag: '--allow-inference',
            help: 'agree to one message capped at one token, for a provider with no free check',
          },
          { flag: '--json', help: 'print the answer as JSON' },
        ],
      }),
      verb('login presets', {
        summary: 'the provider presets an environment sign-in can be made from',
        args: [],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
      verb('login signin', {
        summary: 'sign one in, or in again',
        args: [{ name: 'id', help: 'the login' }],
        options: [
          {
            flag: '--force',
            help: 'start over: end the sign-in already running for it, and clear a leftover Codex sign-in from its port',
          },
        ],
      }),
      verb('login token claude', {
        summary: 'sign Claude in with a 1-year token (no Remote Control, no Chrome); the token goes into the Vault',
        args: [{ name: 'id', help: 'the new sign-in id (lowercase letters, digits and dashes)' }],
        options: [],
      }),
      verb('login signout', {
        summary: 'sign one out; every runtime on it then needs sign-in',
        args: [{ name: 'id', help: 'the login' }],
        options: [
          { flag: '--dry-run', help: 'show what would change, and change nothing' },
          { flag: '-y, --yes', help: 'do not ask before a change that removes or replaces something (for scripts)' },
          { flag: '--json', help: 'print the change and its outcome as JSON' },
        ],
      }),
      verb('login disable', {
        summary: 'switch a sign-in off without deleting it: nothing new starts on it; running ferrets keep going',
        args: [{ name: 'id', help: 'the login' }],
        options: [
          { flag: '--until <when>', help: 'switch back on by itself: a date (2026-11-01), a time or a wait (3d, 12h)' },
          { flag: '--reason <text>', help: 'why, shown beside the switch and in every refusal' },
          { flag: '--dry-run', help: 'show what would change, and change nothing' },
          { flag: '-y, --yes', help: 'do not ask before a change that removes or replaces something (for scripts)' },
          { flag: '--json', help: 'print the change and its outcome as JSON' },
        ],
      }),
      verb('login enable', {
        summary: 'switch a disabled sign-in back on',
        args: [{ name: 'id', help: 'the login' }],
        options: [
          { flag: '--dry-run', help: 'show what would change, and change nothing' },
          { flag: '-y, --yes', help: 'do not ask before a change that removes or replaces something (for scripts)' },
          { flag: '--json', help: 'print the change and its outcome as JSON' },
        ],
      }),
      verb('login label', {
        summary: 'give a sign-in a label, or take it away with --clear',
        args: [
          { name: 'id', help: 'the login' },
          { name: 'label', help: 'the label', optional: true },
        ],
        options: [
          { flag: '--clear', help: 'remove the label' },
          { flag: '--dry-run', help: 'show what would change, and change nothing' },
          { flag: '-y, --yes', help: 'do not ask before a change that removes or replaces something (for scripts)' },
          { flag: '--json', help: 'print the change and its outcome as JSON' },
        ],
      }),
      verb('login rm', {
        summary: 'remove a sign-in (refused while a runtime file uses it; a runtime derived from it goes with it)',
        args: [{ name: 'id', help: 'the login' }],
        options: [
          { flag: '--dry-run', help: 'show what would change, and change nothing' },
          { flag: '-y, --yes', help: 'do not ask before a change that removes or replaces something (for scripts)' },
          { flag: '--json', help: 'print the change and its outcome as JSON' },
        ],
      }),
      verb('login models list', {
        summary: 'every model catalog in effect, where it came from, and its models by tier',
        args: [],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
      verb('login models refresh', {
        summary: 'check now for a newer published model catalog',
        args: [],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
    ],
    app: [
      appAction('login.sign-in', { on: 'daemon', label: 'Sign in', calls: 'POST /v1/logins/sign-in' }),
      appAction('login.check', { on: 'daemon', label: 'Check now', calls: 'POST /v1/logins/:loginId/check' }),
    ],
  },

  ui: {
    // Today these live in Settings › Machines › Sign-ins; the quota readout sits in the shell's status area.
    panels: [
      panel('settings', { id: 'sign-ins', order: 10 }),
      panel('settings', { id: 'add-login', order: 11 }),
      panel('settings', { id: 'claude-code-login', order: 12 }),
      panel('settings', { id: 'codex-login', order: 13 }),
      panel('settings', { id: 'token-login', order: 14 }),
      panel('settings', { id: 'local-models', order: 14 }),
      panel('daemon.status', { id: 'quota-readout', order: 30 }),
      // A harness's own first-run "Sign in" page offers one slot each (r10 O7/O10); the sign-in drawn there is Logins'.
      panel(CLAUDE_CODE_SIGN_IN_SLOT, { id: 'claude-code-sign-in', order: 10 }),
      panel(CODEX_SIGN_IN_SLOT, { id: 'codex-sign-in', order: 10 }),
      // Runtimes' Add runtime page offers these two (its contract/slots.ts): a login is added and signed in right there.
      panel(ADD_RUNTIME_LOGIN_SLOT, { id: 'add-runtime-login', order: 10 }),
      panel(ADD_RUNTIME_SIGN_IN_SLOT, { id: 'add-runtime-sign-in', order: 10 }),
    ],
    settings: [settingsTab('logins', { icon: 'log-in', group: 'agents', label: 'Logins', order: 25 })],
  },

  /** Never reached by a ferret, through any root: the sign-in material of every login (`PrivacyDecl`). */
  privacy: {
    private: ['credentials'],
  },
  data: {
    state: [
      LOGINS_CREDENTIALS,
      LOGINS_MODELS,
      LOGINS_MODEL_LISTS,
      LOGINS_HEALTH,
      LOGINS_NOTICES,
      LOGINS_PASSIVE_ASSIGNMENTS,
    ],
    config: [LOGINS_CONFIG, ENDPOINTS_CONFIG, MODELS_CONFIG],
    readModels: LOGINS_READ_MODELS,
    publishes: [LoginSignedIn, LoginChanged, ModelsChanged],
  },

  hooks: {
    takes: LOGIN_KINDS.map(kind => ({ hook: Logins, key: kind })),
    // Which runtimes use a login: Runtimes answers, so a removal can be refused while one still does (`LoginsUsedBy`).
    offers: [{ hook: LoginsUsedBy }, { hook: LoginsBudget }, { hook: LoginsQuota }],
  },

  doctor: ['logins-store'],
  // The free usage read of a sign-in runs on this thread: its code reads, parses and uses the token, and only facts come
  // back. The kernel's grant service on main serves the file read and the request, so the blob and the Bearer header
  // pass through main's heap as locals of that service, which never logs, answers or keeps them (S175–S177).
  workers: ['housekeeping'],

  permissions: {
    // Logins' own sign-in stores (§7.7): the kernel gives this internal root to Logins alone.
    roots: ['credentials'],
    // The one file Logins hands another plugin: Codex's `auth.json`, linked into a ferret's home by the kernel
    // (`RootsPort.shareCredential`). Only the `credentials` root's owner can mint, and only to a receiver it names.
    shareCredentials: ['auth.json'],
    // Fixed hosts: the two usage reads and the built-in presets' test hosts. A login's OWN gateway host (custom
    // endpoints, Azure resources) is a user value; the kernel's network allowlist cannot name it yet (GAP).
    network: [
      'api.anthropic.com',
      'chatgpt.com',
      'api.openai.com',
      'claude.ai',
      new URL(HOSTED_APP_ORIGIN).host,
      'openrouter.ai',
      'ai-gateway.vercel.sh',
      'api.deepseek.com',
      'api.minimax.io',
      'www.minimax.io',
      'api.moonshot.ai',
      'api.z.ai',
      'localhost',
      '127.0.0.1',
    ],
    // `script` owns the private pty `claude setup-token` needs (it prints nothing without a terminal; measured).
    spawn: ['claude', 'codex', 'ollama', 'lsof', 'ss', 'ps', 'script'],
    // The one secret name this plugin files: a Claude 1-year token, `CLAUDE_TOKEN_<ID>`.
    mintedSecrets: ['CLAUDE_TOKEN_[A-Z0-9_]+'],
    // `fy login add --from-env` reads these shell variables and no others: the names the presets declare.
    cliEnvReads: PRESET_ENV_NAMES,
    secrets: [],
  },
});
