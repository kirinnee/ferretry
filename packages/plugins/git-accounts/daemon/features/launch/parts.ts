/** `launch.parts`: a ferret in a project linked to a Git account gets that account's agent and git settings (r9 B4). */
import type { HarnessFacts, HarnessKey, LaunchPart, LaunchPartSource } from '@ferretry/core-ferrets/contract';
import { LaunchRefusal } from '@ferretry/core-ferrets/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { GitAccount, GitAccountId } from '../../../contract/index.ts';
import { CHECKOUT_UNREAD, type CheckoutLook, decideAccountForFolder } from '../../lib/account-for-folder.ts';
import { GUARDED_TRANSPORTS } from '../../lib/closed-pushes.ts';
import { type GitSetting, settingsBothWays, withoutNumbered } from '../../lib/git-settings-text.ts';
import { repositoriesBelow } from '../../lib/repositories-below.ts';
import type { GpgKit } from '../gpg-keys/signer.ts';
import { type AccountKit, accountSettings, gitEnvironment, noIdentityEnvironment } from './environment.ts';
import type { FerretGit, FerretSettings } from './ferret-settings.ts';

const GIT_ACCOUNTS_PLUGIN = 'git-accounts';

export interface AccountLaunchDeps {
  readonly commonDirectory: CheckoutLook;
  /** The owner's home folder: a project there or above is the home project, whose scan ranks last (the ownership table). */
  readonly home?: () => Promise<string>;
  /** The registered projects; empty when Projects is not there (a ferret then gets nothing). */
  projects(): Promise<readonly ProjectInfo[]>;
  accounts(): Promise<readonly GitAccount[]>;
  /** The project's key on this account: its agent and files, started on first ask; throws when it cannot be served. */
  kit(account: GitAccountId, project: string): Promise<AccountKit>;
  /** The account's memory signer and public-only keyring, started on first ask; `undefined` when it signs another way. */
  gpg?(account: GitAccountId): Promise<GpgKit | undefined>;
  /** The Git settings that close a push to every linked repository, written anew: their path; `undefined` when it cannot be done one by one. */
  closedPushes?(): Promise<string | undefined>;
  /** The managed helper; a linked launch cannot fall back to direct SSH when repair fails. */
  sshHelper?(): Promise<string | undefined>;
  /**
   * The SIGNING-ONLY agent socket in front of the project key's own agent (`daemon/adapters/signing-agent.ts`): the only agent
   * socket a ferret is ever given. Absent, a ferret is given none. Throws when it cannot be served.
   */
  signingAgent?(account: GitAccountId, project: string, realSocket: string): Promise<string>;
  /** The program Git signs with for a signing-only socket: it names that socket itself, so no environment has to. */
  signingProgram?(socket: string): Promise<string>;
  /** What a harness says about itself (`FerretsApi.harnessFacts`). `undefined`: nobody can say, and the settings go both ways. */
  harnessFacts?(harness: HarnessKey): Pick<HarnessFacts, 'sandboxKeepsNumberedGitSettingsOnly'> | undefined;
  /** The ferret's own settings file. Absent, or when it cannot be written, a start hands everything over in the environment. */
  settings?: Pick<FerretSettings, 'start'>;
}

const KEY_UNAVAILABLE =
  "The Git key for this project is unavailable: Ferretry could not start it. `git push` over ssh here is given no identity at all (not this machine's own), so it will fail, and commits here are not signed as the GitHub account linked to this project. Do not push; tell the person to open the Git accounts page and try again.";

/** What the ownership rule and the keys say for one folder, now: the ONE answer a start and a ferret that runs are both given. */
export interface FolderGit {
  /** What the ferret's settings file says. */
  readonly git: FerretGit;
  /** The same as a start hands it over without such a file, and the sentence the ferret reads. */
  readonly parts: readonly LaunchPart[];
  /** The signing-only socket of an account, for the environment of a start. */
  readonly agent?: string | undefined;
  readonly conflict?: readonly string[];
  /** The account stands and its key cannot be served right now: a ferret that runs keeps what it has. */
  readonly late?: true;
  /** Git could not be asked what the folder is, so this is the answer for a folder in no repository: a ferret that has a file keeps it. */
  readonly unread?: true;
}

/** No account: the person's own Git. */
const NOTHING: FolderGit = { git: { kind: 'none' }, parts: [] };

/**
 * Only a folder inside a project (or one of its work trees) that is linked to an account that exists is given anything:
 * elsewhere the launch is exactly what it was. The project has its OWN key on that account (P7). A key that cannot be started does not refuse the
 * start (this is an addition): the ferret starts with a one-sentence instruction that its account key is unavailable.
 */
export async function folderGit(deps: AccountLaunchDeps, folder: string): Promise<FolderGit> {
  const projects = await deps.projects();
  if (projects.length === 0) return NOTHING;
  const common = await deps.commonDirectory(folder);
  const answer = await decidedGit(deps, folder, projects, common === CHECKOUT_UNREAD ? undefined : common);
  return common === CHECKOUT_UNREAD ? { ...answer, unread: true } : answer;
}

async function decidedGit(
  deps: AccountLaunchDeps,
  folder: string,
  projects: readonly ProjectInfo[],
  common: string | undefined,
): Promise<FolderGit> {
  const accounts = await deps.accounts();
  const found = await decideAccountForFolder(
    folder,
    projects,
    id => accounts.some(account => account.id === id),
    async () => common,
    await deps.home?.(),
  );
  const noIdentityNow = { kind: 'no-identity' } as const;
  if (found !== undefined && 'conflict' in found) return { git: noIdentityNow, parts: [], conflict: found.conflict };
  if (found !== undefined && 'unlisted' in found) return { git: noIdentityNow, parts: unlisted() };
  if (found !== undefined && ('several' in found || 'linkedBelow' in found)) {
    const [why, below] =
      'several' in found ? (['several', found.below] as const) : (['linked-below', found.linkedBelow] as const);
    const named = repositoriesBelow(below, accounts);
    const file = await deps.closedPushes?.();
    return file === undefined
      ? { git: noIdentityNow, parts: noIdentity(why, named) }
      : { git: { kind: 'closed', file }, parts: closed(why, named, file) };
  }
  // No account (a known owner with none, or a folder no project names): the owner's own Git setup, owner Q7.
  if (found === undefined) return NOTHING;
  const account = accounts.find(each => each.id === found?.account);
  if (account === undefined) return { git: noIdentityNow, parts: unavailable() };
  const without = (gpg?: GpgKit): FolderGit => ({
    git: { kind: 'no-identity', who: accountSettings(account, undefined, gpg), ...(gpg === undefined ? {} : { gpg }) },
    parts: unavailable(account, gpg),
    late: true,
  });
  // The two capabilities are asked separately: a project key that cannot be served must not take the account's GPG signer
  // with it, and a GPG signer that cannot be served must not hand out a project key to sign with.
  let gpg: GpgKit | undefined;
  try {
    gpg = await deps.gpg?.(account.id);
  } catch {
    return without();
  }
  let kit: AccountKit;
  try {
    kit = await deps.kit(account.id, found?.project ?? '');
  } catch {
    return without(gpg);
  }
  const helper = kit.auth && deps.sshHelper !== undefined ? await deps.sshHelper() : undefined;
  if (kit.auth && deps.sshHelper !== undefined && helper === undefined)
    throw new LaunchRefusal('Git SSH helper unavailable');
  // The ferret is never handed the project's own agent (it can authenticate): a project with a signing key gets a socket that
  // answers signature requests only, and one without gets no agent socket at all. Only the managed helper uses the real socket, and it runs as the ferret's own user (declared GAP, see `daemon/adapters/signing-agent.ts`).
  let agent: string | undefined;
  let program: string | undefined;
  if (kit.signing && deps.signingAgent !== undefined) {
    try {
      agent = await deps.signingAgent(account.id, found.project, kit.socket);
      program = await deps.signingProgram?.(agent);
    } catch {
      return without(gpg);
    }
  }
  const ferretKit: AccountKit = { ...kit, socket: agent ?? 'none', signing: kit.signing && agent !== undefined };
  const project = projects.find(each => each.id === found.project);
  // The nickname a remote is written with comes from every repository the project holds: the ones its folder scan found and
  // the ones attached from elsewhere (their nickname is recorded when they are added).
  const aliases = [...(project?.repos ?? []), ...(project?.extraRepos ?? [])].flatMap(repo =>
    repo.via === undefined ? [] : [{ name: repo.via, ...(repo.viaPort === undefined ? {} : { port: repo.viaPort }) }],
  );
  return {
    git: {
      kind: 'account',
      ssh: kit.auth,
      settings: [
        ...accountSettings(account, ferretKit, gpg, helper, aliases),
        ...(ferretKit.signing && program !== undefined ? [['gpg.ssh.program', program] as const] : []),
      ],
    },
    parts: [
      {
        kind: 'pane-env',
        plugin: GIT_ACCOUNTS_PLUGIN,
        env: gitEnvironment(account, ferretKit, gpg, helper, aliases, { socket: agent }),
      },
    ],
    agent,
  };
}

/**
 * A source that cannot answer at all (a failed `projects()` or `accounts()` read) refuses the launch: it fails closed, on purpose,
 * because the source is `required` and a launch that could not be checked must not start on the machine's own Git identity.
 */
export function accountLaunchParts(deps: AccountLaunchDeps): LaunchPartSource {
  return {
    // A checkout that two projects claim refuses the launch with both names: an optional source's refusal is dropped.
    required: true,
    async parts(spec): Promise<readonly LaunchPart[]> {
      const { git, parts, agent, conflict, unread } = await folderGit(deps, spec.folder);
      // A checkout that several configured projects still claim is never started on the machine's own Git identity.
      if (conflict !== undefined) throw new LaunchRefusal(claimedBy(conflict));
      // Only a sandbox that keeps nothing else needs the numbered settings; they are poison for a shell that takes their names away.
      const facts = deps.harnessFacts?.(spec.harness);
      const numbered = (given: readonly LaunchPart[]): readonly LaunchPart[] =>
        facts === undefined || facts.sandboxKeepsNumberedGitSettingsOnly === true
          ? given
          : given.map(part => (part.kind === 'pane-env' ? { ...part, env: withoutNumbered(part.env) } : part));
      const started = await deps.settings?.start(spec.ferret, git, unread);
      // Above linked repositories Git stays the person's, whatever the file held before.
      const own =
        git.kind === 'account' || git.kind === 'no-identity' || (git.kind !== 'closed' && started?.held === true);
      const handed = (given: readonly LaunchPart[]): readonly LaunchPart[] =>
        numbered(given).map(part =>
          own && part.kind === 'pane-env' ? { ...part, personSshKeys: 'hidden-in-sandbox' } : part,
        );
      if (started === undefined) return handed(parts);
      return handed([
        ...parts.filter(part => part.kind !== 'pane-env'),
        ...(started.accountGone
          ? [{ kind: 'instruction', id: 'git-accounts-account-gone', text: ACCOUNT_GONE } as const]
          : []),
        {
          kind: 'pane-env',
          plugin: GIT_ACCOUNTS_PLUGIN,
          env: { ...started.env, ...(agent === undefined ? {} : { SSH_AUTH_SOCK: agent }) },
        },
      ]);
    },
  };
}

const ACCOUNT_GONE =
  "This ferret worked with a Git account of Ferretry, and this folder has none any more. Git is given no identity here (not this machine's own): `git push` over ssh is refused, commits keep the last name and are not signed. It works again at once when the person links an account to the project: tell them.";

/** The sentence a launch is refused with when two configured projects claim one checkout and the ownership rule cannot choose. */
const claimedBy = (names: readonly string[]): string => {
  const shown = names.map(name => `“${name.replace(/\p{Cc}/gu, ' ').slice(0, 80)}”`);
  const who =
    shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1) ?? ''}` : (shown[0] ?? 'a project');
  return `This checkout is claimed by ${who}, and Ferretry cannot tell which one owns it, so it will not start here on this machine’s own Git identity. Remove the checkout from one of them (or give them one Git account), then start again.`;
};

const KEY_UNLISTED =
  "This folder is inside a Ferretry project whose list of repository checkouts is cut short, and it matches none of the listed ones, so Ferretry cannot say which Git account it belongs to. `git push` over ssh here is given no identity at all (not this machine's own). Do not push; tell the person to open the project's repositories and rescan it, then start again.";

/**
 * Table line 7 (`decideFolder`): a checkout NO project names, inside a project whose repository list was cut short, is most likely
 * one of the unlisted clones: it is NOT given the machine's own identity. A known owner with no account never comes here (Q7).
 */
function unlisted(): readonly LaunchPart[] {
  return [
    { kind: 'instruction', id: 'git-accounts-folder-unlisted', text: KEY_UNLISTED },
    { kind: 'pane-env', plugin: GIT_ACCOUNTS_PLUGIN, env: noIdentityEnvironment() },
  ];
}

const WHY_NO_ACCOUNT = {
  several: "its project's repositories do not all use the same GitHub account",
  'linked-below': 'the repositories linked to a Ferretry project below it are pushed only from their own folders',
} as const;
type WhyNoAccount = keyof typeof WHY_NO_ACCOUNT;

const IN_NONE = (why: WhyNoAccount, repositories: string): string =>
  `This folder is in no repository itself, and ${WHY_NO_ACCOUNT[why]} (${repositories}). Ferretry does not guess an account.`;
const OWN_FOLDER = "a ferret must be started in the repository's own folder: tell the person.";
const GH_THERE = {
  several: ' `gh` works as soon as you are inside one of them.',
  'linked-below': ' `gh` needs that too.',
} as const;

/** Table lines 8a (several) and 8b: Git stays this machine's own, and a push to any linked repository is closed (`lib/closed-pushes.ts`). */
function closed(why: WhyNoAccount, repositories: string, settings: string): readonly LaunchPart[] {
  return [
    {
      kind: 'instruction',
      id: `git-accounts-folder-${why}`,
      text: `${IN_NONE(why, repositories)} \`git push\` to one of them, or to any other repository linked to a Ferretry project, is closed here, and going into it does not change that. To push, ${OWN_FOLDER} \`git pull\`, \`git fetch\` and \`git clone\` work, and so does a push to a repository no project links. If Git says that a transport is not allowed, Ferretry's settings for it are gone: tell the person to restart this ferret.${GH_THERE[why]}`,
    },
    // Git applies these parameters after everything else, and a start appends them to the person's own: nothing of theirs is replaced.
    {
      kind: 'pane-env',
      plugin: GIT_ACCOUNTS_PLUGIN,
      env: {
        ...settingsBothWays([
          ...GUARDED_TRANSPORTS.map((name): GitSetting => [`protocol.${name}.allow`, 'never']),
          ['include.path', settings],
        ]),
      },
    },
  ];
}

/** Where a push cannot be closed one by one (there are too many, or the settings could not be written): no identity at all. */
function noIdentity(why: WhyNoAccount, repositories: string): readonly LaunchPart[] {
  return [
    {
      kind: 'instruction',
      id: `git-accounts-folder-${why}`,
      text: `${IN_NONE(why, repositories)} Git is given no identity here (not this machine's own): \`git push\`, \`git pull\`, \`git fetch\` and \`git clone\` over GitHub do not work, a public repository included, and going into a repository does not change that. For those, ${OWN_FOLDER}${GH_THERE[why]}`,
    },
    { kind: 'pane-env', plugin: GIT_ACCOUNTS_PLUGIN, env: noIdentityEnvironment() },
  ];
}

/** Without a word the pane would push with the machine's own ssh identity: say so, never why (no error text), and give git no identity to fall back to. */
function unavailable(account?: GitAccount, gpg?: GpgKit): readonly LaunchPart[] {
  return [
    { kind: 'instruction', id: 'git-accounts-key-unavailable', text: KEY_UNAVAILABLE },
    { kind: 'pane-env', plugin: GIT_ACCOUNTS_PLUGIN, env: noIdentityEnvironment(account, gpg) },
  ];
}
