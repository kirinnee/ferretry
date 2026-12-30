import { definePlugin } from '@ferretry/kernel/manifest';
import { HOSTED_APP_ORIGIN } from '@ferretry/kernel/contract';
import { GatePort } from '@ferretry/core-gate/contract';
import { FerretsPort } from '@ferretry/core-ferrets/contract';
import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { VaultPort } from '@ferretry/core-vault/contract';
import { BrowsersPort } from '@ferretry/plugin-browsers/contract';
import { FeedPort } from '@ferretry/plugin-feed/contract';
import { OWN_SECRET_NAMES } from './contract/half-setup.ts';
import { PRESET_ENV_NAMES } from './contract/preset-env-names.ts';
import {
  ENDPOINTS_CONFIG,
  LOGINS_CONFIG,
  LOGINS_CREDENTIALS,
  LOGINS_MODELS,
  LOGINS_MODEL_LISTS,
  LOGINS_HEALTH,
  LOGINS_NOTICES,
  LOGINS_PASSIVE_ASSIGNMENTS,
  LOGINS_QUOTA_HISTORY,
  LOGINS_READ_MODELS,
  LOGINS_WORDS,
  LoginChangesPort,
  LoginEnvImportPort,
  LoginsPort,
  MODELS_CONFIG,
  TOOL_LOGINS_CONFIG,
} from './contract/index.ts';
import actions, { data, hooks, ui } from './manifest/generated/actions.ts';

/**
 * Logins (§2.3): the AI provider sign-ins, API keys, proxies and endpoints ferrets spend. It takes the five `logins:*`
 * keys from Ferrets and needs the Vault (secrets by name; there is no getter). Paths follow the plugin prefix
 * (`/v1/logins/…`, §3.2); today's `/v1/fleet/login*`, `/v1/fleet/credentials*` and `/v1/fleet/presets` (a retired word) move there, while `/v1/models*` keeps its path
 * come here, descriptors copied field for field (minimum, caller, capability, noStore).
 *
 * NOT HERE, on purpose: `GET/POST /v1/speedups…` (the provider test for voice speed-up keys) is Voice's and Usage's,
 * not a login's; and the `fleet/mcp-auth` sign-in is MCP's.
 *
 * This file is the hand-written shell: who the plugin is, what it needs and what it may reach. Its routes, verbs, app
 * actions, panels, hooks and events are `manifest/actions/NN-<feature>.actions.ts`, merged by the generator in file-name order.
 */
export default definePlugin({
  id: 'logins',
  title: 'Logins',
  version: '5.0.0',
  api: 5,
  core: false,
  chatSet: true,
  // `item`: an endpoint preset is a data item kind (§4.9), shareable through Catalogs.
  kinds: ['login', 'item', 'command', 'view'],
  words: LOGINS_WORDS,

  needs: { vault: VaultPort, gate: GatePort },
  // `asks` (P5's "a login ended" notice) and `ferrets` (`markLoginEnded`, which P1 calls) are `uses`, not `needs`: a hard need
  // would make every host that boots Logins supply both, and the one-time notice and mark must never stop a boot.
  // `feed`: the signed model feed's ids, read for a login's picker; a build without Feed behaves as before.
  // Neither Tools nor Agenda is used: Tools and Agenda each fill a slot Logins declares, so the direction is Tools → Logins and Agenda → Logins.
  // The refresher's second group (W1-20 part B) looks up the renewal source Tools fills (`LoginsToolRenewals`,
  // offered in manifest/actions/02-hooks.actions.ts), so the direction is Tools → Logins; a build without Tools has no tool to renew.
  uses: { browsers: BrowsersPort, ferrets: FerretsPort, asks: AsksPortV2, feed: FeedPort },
  provides: { logins: LoginsPort, loginChanges: LoginChangesPort, loginEnvImport: LoginEnvImportPort },

  actions: { ...actions },

  ui: { ...ui },

  /** One line: a login that ended is signed in again from a card in the ferret's own chat (`fy show sign-in`). */
  instructions: [{ id: 'sign-in', text: 'instructions/sign-in.md', when: { role: 'any' } }],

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
      LOGINS_QUOTA_HISTORY,
    ],
    config: [LOGINS_CONFIG, ENDPOINTS_CONFIG, MODELS_CONFIG, TOOL_LOGINS_CONFIG],
    readModels: LOGINS_READ_MODELS,
    ...data,
  },

  hooks: { ...hooks },

  doctor: ['logins-store'],
  // The free usage read of a sign-in runs on this thread: its code reads, parses and uses the token, and only facts come
  // back. The kernel's grant service on main serves the file read and the request, so the blob and the Bearer header
  // pass through main's heap as locals of that service, which never logs, answers or keeps them (S175–S177).
  workers: ['housekeeping'],

  permissions: {
    // Logins' own sign-in stores (§7.7): the kernel gives this internal root to Logins alone.
    roots: ['credentials'],
    // The THREE host files Logins may open (`RootsPort.harnessFile`, read-only, no folder, no listing): the person's own Claude
    // and Codex sign-in files, and the account file Claude Code keeps beside its home (`~/.claude.json`: only the two ids of the
    // account a `store: host` login is are taken from it, so a conversation of another account can be continued on it). Claude's is read for its expiry and ended shape, so a `store: host` login that is dead is not
    // shown as Ready; and either is read for the ONE free usage read the owner allowed (when the login is added or signed in,
    // and on Check now), whose token is used inside that read and kept nowhere (`host-sign-in-usage.ts`). The kernel pins the
    // grant to `<owner home>/.claude/.credentials.json`, `<owner home>/.codex/auth.json` and `<owner home>/.claude.json` itself; Logins declares NO
    // `harness-home` root (Runtimes alone may), so these names open nothing beside any other harness home.
    harnessFiles: ['.credentials.json', 'auth.json', '.claude.json'],
    // The sign-in files Logins hands their harnesses, linked into a ferret's home by the kernel
    // (`RootsPort.shareCredential`). Only the `credentials` root's owner can mint, and only to a receiver it names.
    shareCredentials: [
      'auth.json',
      'antigravity-oauth-token-unified',
      'onboarding.json',
      'data.sqlite3',
      '.refresh.lock',
    ],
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
      'api.mistral.ai',
      'api.baseten.co',
      'api.fireworks.ai',
      'api.novita.ai',
      'api.synthetic.new',
      'api.together.ai',
      'api.github.com',
      'localhost',
      '127.0.0.1',
    ],
    // `script` owns the private pty `claude setup-token` needs (it prints nothing without a terminal; measured).
    spawn: ['claude', 'codex', 'ollama', 'lsof', 'ss', 'ps', 'script'],
    // The one secret name this plugin files: a Claude 1-year token, `CLAUDE_TOKEN_<ID>`.
    mintedSecrets: [OWN_SECRET_NAMES],
    // A new key a person pastes while setting up one tool of a login: added under a name nobody holds, never replaced or read, and taken
    // back when the login is not written (`daemon/lib/changes/service.ts`).
    createSecrets: true,
    // A key the person saved before is chosen for a tool by its NAME, also one no login uses yet: Logins asks whether that name is saved
    // (`needsSavedKey`, the same file). Names only, never a value.
    secretNamePicker: true,
    // `fy login add --from-env` reads these shell variables and no others: the names the presets declare.
    cliEnvReads: PRESET_ENV_NAMES,
    secrets: [],
  },
});
