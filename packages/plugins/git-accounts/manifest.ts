import { FerretsPort, LaunchParts } from '@ferretry/core-ferrets/contract';
import { audit, GatePort } from '@ferretry/core-gate/contract';
import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { SealedDocumentsPort } from '@ferretry/core-vault/contract';
import { definePlugin, route, settingsTab, verb } from '@ferretry/kernel/manifest';
import { PullsPort } from '@ferretry/plugin-pulls/contract';
import {
  ProjectAccountsChanged,
  ProjectRegistered,
  ProjectRemoved,
  ProjectsPort,
} from '@ferretry/plugin-projects/contract';
import {
  GIT_ACCOUNT_AUDIT,
  GIT_ACCOUNT_AUDIT_SKIP,
  GIT_ACCOUNT_CAPS,
  GIT_ACCOUNT_GH_GUARD,
  GIT_ACCOUNT_GUARD,
  GIT_ACCOUNT_KEY_GUARD,
  GIT_ACCOUNT_MERGE_GUARD,
  GIT_ACCOUNT_KEYS,
  GIT_ACCOUNT_TOKENS,
  GIT_JOB_LOG_HOSTS,
  GIT_ACCOUNTS_WORDS,
  GitAccountsConfigDef,
  GitAccountDisconnected,
  GitAccountsPort,
  GitAccountsState,
  GitProjectKeysState,
  MergeClaimsState,
  MergeRequestsState,
} from './contract/index.ts';

/** The repeat rule of a delete of a named thing. */
const GONE = 'deleting a named thing leaves it gone; a repeat finds it gone and changes nothing';

/**
 * Git accounts (r9 B1): GitHub accounts connected to this machine by the OAuth device flow. No client secret exists.
 *
 * THE TOKEN. It is sealed in this plugin's own document (`state/git-accounts/tokens.json`), NOT in the shared secret
 * list, because every agent can `fy secret use` a shared secret and a GitHub token is too strong for that. Only the
 * daemon half opens it, to place it on a request to `api.github.com`. No route, command, port method, `use` or
 * `${secret:}` returns or reaches it. The plugin is called `git-accounts` because `connections` is the network carrier.
 *
 * THE SSH KEY (B3, per project since P7). Each project has its OWN ed25519 key on each account it uses, made in the daemon when
 * the project gets the account and removed with the project. Its private half is sealed in `keys.json` (also private) and fed to
 * an `ssh-agent` of its own on stdin; only the public half is registered at GitHub and returned. A ferret can use the agent's
 * socket and can never read the key (docs/secrets.md, "A project's SSH key").
 *
 * THE GPG KEY (G8). A signing key may be an OpenPGP one instead: sealed in the same `keys.json` under `<id>:gpg`, used only in daemon memory,
 * and reached by a ferret through a signature-only socket and public-only keyring (docs/secrets.md, "A Git account's GPG signing key").
 *
 * Capabilities: no new one. Connect and remove are `secrets.configure` (passkey step-up); the list is `secrets.use`.
 */
export default definePlugin({
  id: 'git-accounts',
  title: 'Git accounts',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['command'],
  words: GIT_ACCOUNTS_WORDS,

  needs: { sealed: SealedDocumentsPort, gate: GatePort },
  // Optional: which folder is a project, and which accounts it links (B5). Off = no ferret is given an account.
  // Asks: the owner's yes to one ferret merge. Without it only standing consent lets a ferret merge.
  uses: { projects: ProjectsPort, ferrets: FerretsPort, pulls: PullsPort, asks: AsksPortV2 },
  provides: { gitAccounts: GitAccountsPort },

  actions: {
    routes: [
      // After a push the helper let through exits 0 it says so; the PR strip then looks at the repository now (P10 poke).
      route('POST /v1/git-accounts/ssh/pushed', {
        minimum: 'operator',
        naturallyIdempotent: 'a repeat only brings a PR look forward again; pokes are rate limited per repo',
        caller: 'any',
        capability: GIT_ACCOUNT_CAPS.list,
        noStore: true,
        audit: { skip: 'a best-effort nudge to the PR look; nothing is changed or recorded' },
        guard: { none: 'a boolean: whether a look was brought forward; no key, token or path' },
      }),
      route('POST /v1/git-accounts/ssh/check', {
        minimum: 'operator',
        naturallyIdempotent: 'a repeated check reads the current project and returns SSH options; it never runs Git',
        caller: 'any',
        capability: GIT_ACCOUNT_CAPS.list,
        noStore: true,
        audit: { skip: 'an SSH authorization check; no remote operation runs on the daemon' },
        guard: { none: 'public SSH paths and pinned options, or a refusal sentence; no key or token' },
      }),
      route('POST /v1/git-accounts/:provider/device', {
        minimum: 'operator',
        caller: 'person',
        capability: GIT_ACCOUNT_CAPS.configure,
        noStore: true,
        audit: GIT_ACCOUNT_AUDIT_SKIP.startFlow,
        guard: GIT_ACCOUNT_GUARD,
      }),
      route('GET /v1/git-accounts/:provider/device/:flowId', {
        minimum: 'operator',
        caller: 'person',
        capability: GIT_ACCOUNT_CAPS.configure,
        noStore: true,
        // A poll is not an act. The connect is recorded once, by the service, with the account id (not the flow id).
        audit: GIT_ACCOUNT_AUDIT_SKIP.pollFlow,
        guard: GIT_ACCOUNT_GUARD,
      }),
      route('GET /v1/git-accounts', {
        minimum: 'operator',
        caller: 'any',
        capability: GIT_ACCOUNT_CAPS.list,
        noStore: true,
        audit: GIT_ACCOUNT_AUDIT_SKIP.list,
        guard: GIT_ACCOUNT_GUARD,
      }),
      route('DELETE /v1/git-accounts/:id', {
        minimum: 'operator',
        caller: 'person',
        capability: GIT_ACCOUNT_CAPS.configure,
        noStore: true,
        audit: audit(GIT_ACCOUNT_AUDIT.removed),
        guard: GIT_ACCOUNT_GUARD,
        naturallyIdempotent: GONE,
      }),
      // The keys Ferretry made for projects, what waits to be deleted at the host, and what could not be made (public facts).
      route('GET /v1/git-accounts/project-keys', {
        minimum: 'operator',
        caller: 'any',
        capability: GIT_ACCOUNT_CAPS.list,
        noStore: true,
        audit: GIT_ACCOUNT_AUDIT_SKIP.list,
        guard: GIT_ACCOUNT_KEY_GUARD,
      }),
      route('POST /v1/git-accounts/:id/keys', {
        minimum: 'operator',
        caller: 'person',
        capability: GIT_ACCOUNT_CAPS.configure,
        noStore: true,
        audit: audit(GIT_ACCOUNT_AUDIT.keyAdded),
        guard: GIT_ACCOUNT_KEY_GUARD,
        naturallyIdempotent:
          'an account holds one key per purpose; asking again finds it registered and changes nothing, and a different key is refused',
      }),
      route('DELETE /v1/git-accounts/:id/keys/:purpose', {
        minimum: 'operator',
        caller: 'person',
        capability: GIT_ACCOUNT_CAPS.configure,
        noStore: true,
        audit: audit(GIT_ACCOUNT_AUDIT.keyRemoved),
        guard: GIT_ACCOUNT_KEY_GUARD,
        naturallyIdempotent: GONE,
      }),
      // Whether ferrets may merge a project's pull requests, and where that was written (owner, Q4). A read; raises nothing.
      route('GET /v1/git-accounts/merge-consent/:project', {
        minimum: 'operator',
        caller: 'person',
        capability: GIT_ACCOUNT_CAPS.list,
        noStore: true,
        audit: GIT_ACCOUNT_AUDIT_SKIP.list,
        guard: GIT_ACCOUNT_MERGE_GUARD,
      }),
      route('POST /v1/git-accounts/gh/run', {
        minimum: 'operator',
        // A ferret calls it on its own credential (that is the point); a paired device needs secrets.use. The route
        // refuses a ferret that names an account, and a folder that is not the ferret's own.
        caller: 'any',
        capability: GIT_ACCOUNT_CAPS.list,
        consultsGrants: true,
        noStore: true,
        audit: GIT_ACCOUNT_AUDIT_SKIP.ghRun,
        guard: GIT_ACCOUNT_GH_GUARD,
      }),
    ],
    cli: [
      verb('git-ssh', {
        summary: 'check a Git remote command against this ferret’s project, then run pinned SSH',
        args: [{ name: 'args', help: 'SSH arguments from git, after --', variadic: true }],
        options: [],
      }),
      verb('gh', {
        summary:
          "Ferretry's gh: runs gh as the GitHub account this folder's project is linked to (the `gh` on a ferret's PATH calls it)",
        args: [{ name: 'args', help: "gh's own arguments, after `--`", variadic: true }],
        options: [
          { flag: '--account <login>', help: 'the account to use (only the owner may choose; a ferret never does)' },
        ],
      }),
      verb('gh-doctor', {
        summary: "check that `gh` in this terminal is Ferretry's shim and that no GitHub token is set",
        args: [],
        options: [],
      }),
      verb('git account add', {
        summary: 'connect a GitHub account: shows a code to type on GitHub, then waits',
        args: [],
        options: [{ flag: '--json', help: 'print the code and the result as JSON' }],
      }),
      verb('git account ls', {
        summary: 'list the Git accounts connected to this machine (never a token)',
        args: [],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
      verb('git account rm', {
        summary: 'disconnect a Git account: deletes the keys Ferretry registered on it, then forgets its token',
        args: [{ name: 'account', help: 'the account id (github-…) or its GitHub name' }],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
    ],
  },

  ui: {
    settings: [settingsTab('accounts', { icon: 'key-round', group: 'sites', label: 'GitHub accounts', order: 43 })],
  },
  // A launch inside a project linked to an account gets that account's agent and git settings (B4).
  hooks: { takes: [{ hook: LaunchParts }] },

  /** Never reached by a ferret, through any root: the sealed OAuth tokens. */
  privacy: {
    private: ['tokens.json', 'keys.json', 'merge-claims', 'merge-requests'],
    public: [
      {
        path: 'project-keys.json',
        reason:
          "Public facts about each project key: ids, names, the public key line, its fingerprint and the host's registration ids; the private halves are sealed in keys.json.",
      },
    ],
  },
  data: {
    state: [
      GitAccountsState,
      GitProjectKeysState,
      GIT_ACCOUNT_TOKENS.state,
      GIT_ACCOUNT_KEYS.state,
      MergeClaimsState,
      MergeRequestsState,
    ],
    config: [GitAccountsConfigDef],
    readModels: ['list'],
    publishes: [GitAccountDisconnected],
    // A project made, removed or given another account re-runs the one rule that keeps each project's key (P7).
    subscribes: [ProjectRegistered, ProjectRemoved, ProjectAccountsChanged],
  },

  permissions: {
    // `downloads`: agents' stable sockets and known_hosts. `agent-homes`: exact managed shim/config directory scopes.
    roots: ['downloads', 'agent-homes'],
    setMode: true,
    // `gh` runs as an account, with its token in that child's environment alone (`GitAccountsApi.run`).
    // `ps` lists the processes once at boot, so an agent an earlier unclean run left behind can be ended (`sweep.ts`).
    spawn: ['gh', 'git', 'jq', 'gojq', 'ssh-agent', 'ssh-add', 'ps', 'gpg', 'curl'],
    // Which `gh` gets a token (B10 SEC): the daemon's PATH minus any folder in the state home, resolved by the kernel, and an answer
    // inside the state home is refused. Nothing is executed to find out, and no PATH value is ever returned to a caller.
    hostFacts: true,
    which: true,
    checkDirectory: true,
    // `fy gh-doctor`: where this pane's `gh` is and whether a GitHub token sits in it. Names only are read; no value is ever printed.
    cliEnvReads: ['PATH', 'GH_CONFIG_DIR', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN'],
    // The device flow and the profile read (github.com), the profile and key calls (api.github.com): nowhere else.
    // A job's log (`jobLog`): GitHub answers with one redirect to a signed address on a GitHub Actions blob host, read WITHOUT the token.
    network: ['github.com', 'api.github.com', ...GIT_JOB_LOG_HOSTS],
  },
});
