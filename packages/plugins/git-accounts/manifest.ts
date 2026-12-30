import { FerretChanged, FerretsPort, LaunchParts } from '@ferretry/core-ferrets/contract';
import { GatePort } from '@ferretry/core-gate/contract';
import { BoardPort } from '@ferretry/plugin-board/contract';
import { LoopsPort } from '@ferretry/plugin-loops/contract';
import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { SealedDocumentsPort } from '@ferretry/core-vault/contract';
import { CONFIG_ASK_ITEMS, ConfigAskLists } from '@ferretry/kernel/contract';
import { definePlugin, panel, settingsTab, verb } from '@ferretry/kernel/manifest';
import { AccountsGitView, GIT_VIEW_KEY, SshAgentsPort } from '@ferretry/plugin-accounts/contract';
import { PullsPort } from '@ferretry/plugin-pulls/contract';
import { AccessPort } from './contract/others.ts';
import {
  ProjectChanged,
  ProjectAccountsChanged,
  ProjectRegistered,
  ProjectRemoved,
  ProjectsPort,
  filesystemConfigure,
} from '@ferretry/plugin-projects/contract';
import {
  GH_FILE_HOSTS,
  GhAsksState,
  GIT_ACCOUNT_KEYS,
  GIT_ACCOUNT_TOKENS,
  GIT_JOB_LOG_HOSTS,
  GIT_ACCOUNTS_WORDS,
  GitAccountRetirers,
  GitAccountsConfigDef,
  GitAccountDisconnected,
  GitAccountsPort,
  GitAccountsState,
  GitBackupState,
  GitProjectKeysState,
  MergeClaimsState,
  MergeGrantsState,
  MergeRequestsState,
} from './contract/index.ts';
import { GIT_ACCOUNT_ROUTES } from './manifest/routes.ts';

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
  // Asks: the owner's yes to one ferret merge, and his word on a topic. Board and Loops: the task a pull request belongs to
  // and the judge's pass. Without any of them there is no topic grant; without Asks no ferret merges.
  // SshAgentsPort: Accounts' one ssh-agent supervisor, lent to this plugin's project keys (W3-3b); without it a key's agent cannot start.
  uses: {
    projects: ProjectsPort,
    ferrets: FerretsPort,
    pulls: PullsPort,
    asks: AsksPortV2,
    board: BoardPort,
    loops: LoopsPort,
    sshAgents: SshAgentsPort,
    // Which devices are paired now: a yes for an hour or a day ends with the device that gave it. Without Access no yes lasts.
    access: AccessPort,
  },
  provides: { gitAccounts: GitAccountsPort },

  actions: {
    routes: GIT_ACCOUNT_ROUTES,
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
      verb('merge grant', {
        withPlugin: 'topics',
        summary: 'ended: per-session grants allow nothing; use `fy topic autonomy <id> own`',
        args: [{ name: 'ferret', help: 'the lead ferret: its id or callsign' }],
        options: [
          { flag: '--project <id>', help: "the project (default: the project of the ferret's own folder)" },
          { flag: '--json', help: 'print the answer as JSON' },
        ],
      }),
      verb('merge revoke', {
        summary: 'delete a ferret’s old per-session grant record (owner only)',
        args: [{ name: 'ferret', help: 'the ferret: its id or callsign' }],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
      verb('merge grants', {
        summary: 'list the old per-session grant records; none allows anything (owner only)',
        args: [],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
      verb('git account add', {
        summary: 'connect a GitHub account: shows a code to type on GitHub, then waits',
        args: [],
        options: [
          { flag: '--json', help: 'print the code and the result as JSON' },
          {
            flag: '--token',
            help: 'connect with a classic token typed here (hidden) instead of a code, for orgs that block apps',
          },
          { flag: '--replace', help: 'with --token: replace the account if it is already connected' },
        ],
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
    settings: [
      settingsTab('accounts', { icon: 'key-round', group: 'sites', label: 'GitHub accounts', order: 43 }),
      settingsTab('github', { icon: 'git-pull-request', group: 'sites', label: 'GitHub', order: 44 }),
    ],
    // A computer's first page: an account GitHub no longer accepts (with Agenda on, Agenda draws its notice).
    panels: [
      panel('home.needs', { id: 'signed-out', order: 22 }),
      // Conversation's slot by its name: what this ferret may do on GitHub without asking right now, with "Take back".
      panel('conversation.above-composer', { id: 'gh-leaves', order: 36 }),
    ],
  },
  // A launch inside a project linked to an account gets that account's agent and git settings (B4).
  // Accounts shows each connected account's public facts beside the saved sign-ins (W4-5, `accounts.git-view`): read-only.
  hooks: {
    takes: [
      { hook: LaunchParts },
      { hook: FerretChanged },
      { hook: AccountsGitView, key: GIT_VIEW_KEY },
      // A ferret's settings ask about one project: its Git accounts now and after, and the write that holds only if they stand as shown.
      { hook: ConfigAskLists, key: CONFIG_ASK_ITEMS },
    ],
    offers: [{ hook: GitAccountRetirers }],
  },

  /** Never reached by a ferret, through any root: the sealed OAuth tokens. */
  privacy: {
    private: ['tokens.json', 'keys.json', 'merge-claims', 'merge-requests', 'merge-grants', 'gh-asks'],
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
      GitBackupState,
      GitProjectKeysState,
      GIT_ACCOUNT_TOKENS.state,
      GIT_ACCOUNT_KEYS.state,
      MergeClaimsState,
      MergeRequestsState,
      MergeGrantsState,
      GhAsksState,
    ],
    config: [GitAccountsConfigDef],
    readModels: ['list'],
    publishes: [GitAccountDisconnected],
    // A project made, removed or given another account re-runs the one rule that keeps each project's key (P7).
    subscribes: [ProjectRegistered, ProjectRemoved, ProjectAccountsChanged, ProjectChanged, GitAccountDisconnected],
  },

  permissions: {
    // `downloads`: agents' stable sockets and known_hosts, and the `gh` Ferretry brings. `agent-homes`: exact managed shim/config directory scopes.
    roots: ['downloads', 'agent-homes', 'imports'],
    // The copy of a repository writes into a person's folder through a held, write-pinned folder (the clone's own right).
    writePins: [{ root: 'imports', capability: filesystemConfigure.capability }],
    setMode: true,
    // `gh` runs as an account, with its token in that child's environment alone (`GitAccountsApi.run`).
    // `uname` names the CPU for Ferretry's own `gh`, `tar` unpacks its verified archive from stdin.
    // `ps` lists the processes once at boot, so an agent an earlier unclean run left behind can be ended (`sweep.ts`).
    spawn: [
      'gh',
      'git',
      'jq',
      'gojq',
      'ssh-agent',
      'ssh-add',
      'ps',
      'gpg',
      'curl',
      'mkdir',
      'mv',
      'find',
      'rmdir',
      'tar',
      'uname',
    ],
    // Which `gh` gets a token (B10 SEC): the daemon's PATH minus any folder in the state home, resolved by the kernel, and an answer
    // inside the state home is refused. Nothing is executed to find out, and no PATH value is ever returned to a caller.
    hostFacts: true,
    which: true,
    checkDirectory: true,
    // `fy gh-doctor`: where this pane's `gh` is and whether a GitHub token sits in it. Names only are read; no value is ever printed.
    cliEnvReads: ['HOME', 'TMPDIR', 'PATH', 'GH_CONFIG_DIR', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN'],
    // The device flow and the profile read (github.com), the profile and key calls (api.github.com): nowhere else.
    // A job's log (`jobLog`): GitHub answers with one redirect to a signed address on a GitHub Actions blob host, read WITHOUT the token.
    // Ferretry's own `gh`: the release page and the two file hosts it sends to, with no token.
    network: ['github.com', 'api.github.com', ...GIT_JOB_LOG_HOSTS, ...GH_FILE_HOSTS],
  },
});
