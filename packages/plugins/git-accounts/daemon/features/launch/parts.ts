/** `launch.parts`: a ferret in a project linked to a Git account gets that account's agent and git settings (r9 B4). */
import type { LaunchPart, LaunchPartSource } from '@ferretry/core-ferrets/contract';
import { LaunchRefusal } from '@ferretry/core-ferrets/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { GitAccount, GitAccountId } from '../../../contract/index.ts';
import { decideAccountForFolder, type CommonDirectory } from '../../lib/account-for-folder.ts';
import { GUARDED_TRANSPORTS } from '../../lib/closed-pushes.ts';
import { repositoriesBelow } from '../../lib/repositories-below.ts';
import type { GpgKit } from '../gpg-keys/signer.ts';
import { type AccountKit, gitEnvironment, noIdentityEnvironment } from './environment.ts';

const GIT_ACCOUNTS_PLUGIN = 'git-accounts';

export interface AccountLaunchDeps {
  readonly commonDirectory: CommonDirectory;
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
}

const KEY_UNAVAILABLE =
  "The Git key for this project is unavailable: Ferretry could not start it. `git push` over ssh here is given no identity at all (not this machine's own), so it will fail, and commits here are not signed as the GitHub account linked to this project. Do not push; tell the person to open the Git accounts page and try again.";

/**
 * Only a folder inside a project (or one of its work trees) that is linked to an account that exists is given anything:
 * elsewhere the launch is exactly what it was. The project has its OWN key on that account (P7). A key that cannot be started does not refuse the
 * start (this is an addition): the ferret starts with a one-sentence instruction that its account key is unavailable.
 * A source that cannot answer at all (a failed `projects()` or `accounts()` read) refuses the launch: it fails closed, on purpose,
 * because the source is `required` and a launch that could not be checked must not start on the machine's own Git identity.
 */
export function accountLaunchParts(deps: AccountLaunchDeps): LaunchPartSource {
  return {
    // A checkout that two projects claim refuses the launch with both names: an optional source's refusal is dropped.
    required: true,
    async parts(spec): Promise<readonly LaunchPart[]> {
      const projects = await deps.projects();
      if (projects.length === 0) return [];
      const accounts = await deps.accounts();
      const found = await decideAccountForFolder(
        spec.folder,
        projects,
        id => accounts.some(account => account.id === id),
        deps.commonDirectory,
        await deps.home?.(),
      );
      // A checkout that several configured projects still claim is never started on the machine's own Git identity.
      if (found !== undefined && 'conflict' in found) throw new LaunchRefusal(claimedBy(found.conflict));
      if (found !== undefined && 'unlisted' in found)
        return found.below.length === 0 ? unlisted() : noIdentity('unlisted', repositoriesBelow(found.below, accounts));
      if (found !== undefined && ('several' in found || 'linkedBelow' in found)) {
        const [why, below] =
          'several' in found ? (['several', found.below] as const) : (['linked-below', found.linkedBelow] as const);
        const named = repositoriesBelow(below, accounts);
        const settings = await deps.closedPushes?.();
        return settings === undefined ? noIdentity(why, named) : closed(why, named, settings);
      }
      // No account (a known owner with none, or a folder no project names): the owner's own Git setup, owner Q7.
      if (found === undefined) return [];
      const account = accounts.find(each => each.id === found?.account);
      if (account === undefined) return unavailable();
      // The two capabilities are asked separately: a project key that cannot be served must not take the account's GPG signer
      // with it, and a GPG signer that cannot be served must not hand out a project key to sign with.
      let gpg: GpgKit | undefined;
      try {
        gpg = await deps.gpg?.(account.id);
      } catch {
        return unavailable(account);
      }
      let kit: AccountKit;
      try {
        kit = await deps.kit(account.id, found?.project ?? '');
      } catch {
        return unavailable(account, gpg);
      }
      const helper = kit.auth && deps.sshHelper !== undefined ? await deps.sshHelper() : undefined;
      if (kit.auth && deps.sshHelper !== undefined && helper === undefined)
        throw new LaunchRefusal('Git SSH helper unavailable');
      // The ferret is never handed the project's own agent (it can authenticate): a project with a signing key gets a socket that
      // answers signature requests only, and one without gets no agent socket at all. Only the managed helper uses the real socket, and it runs as the ferret's own user (declared GAP, see `signing-agent.ts`).
      let agent: string | undefined;
      if (kit.signing && deps.signingAgent !== undefined) {
        try {
          agent = await deps.signingAgent(account.id, found.project, kit.socket);
        } catch {
          return unavailable(account, gpg);
        }
      }
      const ferretKit: AccountKit = { ...kit, socket: agent ?? 'none', signing: kit.signing && agent !== undefined };
      const project = projects.find(each => each.id === found.project);
      // The nickname a remote is written with comes from every repository the project holds: the ones its folder scan found and
      // the ones attached from elsewhere (their nickname is recorded when they are added).
      const aliases = [...(project?.repos ?? []), ...(project?.extraRepos ?? [])].flatMap(repo =>
        repo.via === undefined
          ? []
          : [{ name: repo.via, ...(repo.viaPort === undefined ? {} : { port: repo.viaPort }) }],
      );
      return [
        {
          kind: 'pane-env',
          plugin: GIT_ACCOUNTS_PLUGIN,
          env: gitEnvironment(account, ferretKit, gpg, helper, aliases, { socket: agent }),
        },
      ];
    },
  };
}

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
  unlisted: "its project's list of repositories is cut short, so Ferretry does not know them all",
} as const;
type WhyNoAccount = keyof typeof WHY_NO_ACCOUNT;

const IN_NONE = (why: WhyNoAccount, repositories: string): string =>
  `This folder is in no repository itself, and ${WHY_NO_ACCOUNT[why]} (${repositories}). Ferretry does not guess an account.`;
const OWN_FOLDER = "a ferret must be started in the repository's own folder: tell the person.";
const GH_THERE = {
  several: ' `gh` works as soon as you are inside one of them.',
  'linked-below': ' `gh` needs that too.',
  unlisted: ' `gh` works as soon as you are inside one of them.',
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
        GIT_CONFIG_PARAMETERS: `${GUARDED_TRANSPORTS.map(name => `'protocol.${name}.allow'='never' `).join('')}'include.path'='${settings.replaceAll("'", "'\\''")}'`,
      },
    },
  ];
}

/** Where a push cannot be closed one by one (the list was cut short, there are too many, the settings could not be written): no identity at all. */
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
