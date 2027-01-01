import { type AuditActor, type AuditDraft, auditKind } from '@ferretry/core-gate/contract';
import { GIT_ACCOUNT_AUDIT, type GitAccount, type GitAccountsApi } from '../../../contract/index.ts';
import type {
  GitSshAnswer,
  GitSshAskAnswer,
  GitSshAskRequest,
  GitSshPushedAnswer,
  GitSshRequest,
} from '../../../contract/ssh.ts';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { PokeRequest } from '@ferretry/plugin-pulls/contract';
import {
  CHECKOUT_UNREAD,
  type CheckoutLook,
  type CommonDirectory,
  decideAccountForFolder,
} from '../../lib/account-for-folder.ts';
import { repositoriesBelow } from '../../lib/repositories-below.ts';
import type { MergeVerdict, PushTarget } from '../merge-consent/resolver.ts';
import type { AccountKit } from '../launch/environment.ts';
import { type DefaultBranchDeps, defaultBranchRefs } from './default-branch.ts';
import type { PushedRef, PushPasses } from './passes.ts';
import { type GitSshInvocation, gitSshInvocation, notToTheAccount, projectWriteRefusal } from './policy.ts';

export interface GitSshCheckDeps {
  readonly commonDirectory: CommonDirectory;
  /** The same look, which also says that Git gave no answer; absent, `commonDirectory` is asked. */
  readonly checkout?: CheckoutLook;
  /** The owner's home folder (a project there or above is the home project: the ownership table ranks its scan last). */
  readonly home?: () => Promise<string>;
  readonly accounts: Pick<GitAccountsApi, 'list'>;
  readonly projects: () => Promise<readonly ProjectInfo[]>;
  readonly workFolder: (ferret: string) => Promise<string | undefined>;
  /** `ProjectKeyService.launchKit`: the one function a launch and this check both ask for the project's key; throws when it cannot be served. */
  readonly kit: (account: GitAccount['id'], project: ProjectInfo['id']) => Promise<AccountKit>;
  readonly ssh: () => Promise<string>;
  /** Whether this push of a default branch may go now: the owner is asked (`MergeConsent.decidePush`). */
  readonly decidePush: (push: PushTarget) => Promise<MergeVerdict>;
  /** The audit record of a push the owner's yes let through: it is a merge. A record that fails refuses the push. */
  readonly audit: (draft: AuditDraft) => Promise<void>;
  /** The repository's default branch as GitHub says it (`owner/name`, as this account), or that it could not be read. */
  readonly defaultBranch: DefaultBranchDeps['defaultBranch'];
  /** The pushes the owner let through; absent, there are none. */
  readonly passes?: PushPasses;
  /** Whether a push overwrites what the branch holds; absent or failed: that is not known. */
  readonly overwrites?: (push: PushTarget) => Promise<boolean>;
  /** `PullsPort.poke`: look at a repository now. Absent when the PR tool is off. Best effort: a failure here never reaches the push. */
  readonly poke?: (request: PokeRequest) => Promise<unknown>;
}

interface Resolved {
  readonly account: GitAccount;
  readonly project: ProjectInfo;
  readonly accounts: readonly GitAccount[];
}

/** A push is `git-receive-pack` (an LFS upload is only the token step; its transfer is not SSH). */
const isPush = (invocation: GitSshInvocation): boolean =>
  invocation.argv.at(-1)?.startsWith('git-receive-pack ') === true;

/** What the helper says when a push would change an existing branch while the default branch is unknown. */
const unreadDefaultSentence = (repository: string, why: 'later' | 'signed-out' | 'not-shown'): string => {
  if (why === 'signed-out')
    return `Refused: GitHub would not tell Ferretry which branch is ${repository}’s default (this account’s sign-in is no longer accepted), so a push may only create new branches. Sign the Git account in again.`;
  if (why === 'not-shown')
    return `Refused: GitHub does not show ${repository} to this account, so Ferretry cannot tell which branch is its default and a push may only create new branches. Check that the account can see the repository (another owner’s private repository, or an organization that has not allowed Ferretry, is not shown). Signing in again does not change that.`;
  return `Refused: Ferretry could not read which branch is ${repository}’s default, so a push may only create new branches, not change one. Try again in a moment.`;
};

/** Said on the Request alone: the ssh settings are not read for it, for reading them can run a command out of them before anybody said yes. */
const OWN_SSH =
  "It goes out with this computer's own ssh: its settings can lead the name somewhere else, to GitHub too, and then nobody asks about the branch.";

/** The daemon chooses the project from the caller's credential, never a path/account claimed by the client. */
export class GitSshCheck {
  constructor(private readonly deps: GitSshCheckDeps) {}

  /** The ferret's own project and account, or the sentence that says why there is none. */
  private async resolve(ferret: string | undefined): Promise<Resolved | { readonly refused: string }> {
    const folder = ferret === undefined ? undefined : await this.deps.workFolder(ferret);
    if (folder === undefined) return { refused: 'Refused: the SSH check needs this ferret’s own project.' };
    const accounts = await this.deps.accounts.list();
    const projects = await this.deps.projects();
    const common = await (this.deps.checkout ?? this.deps.commonDirectory)(folder);
    const decided = await decideAccountForFolder(
      folder,
      projects,
      id => accounts.some(account => account.id === id),
      async () => (common === CHECKOUT_UNREAD ? undefined : common),
      await this.deps.home?.(),
    );
    // Nobody can say that this folder has no account: the next push asks again.
    if (common === CHECKOUT_UNREAD && (decided === undefined || !('account' in decided)))
      return {
        refused: 'Refused: Ferretry could not read this folder just now, so nothing was sent. Try again in a moment.',
      };
    // The project's repositories changed since this ferret started: they now have two accounts, and nobody guesses.
    if (decided !== undefined && 'several' in decided)
      return {
        refused: `Refused: this ferret works in no repository, and its project's do not all use the same GitHub account (${repositoriesBelow(decided.below, accounts)}). Start the ferret in the repository's own folder.`,
      };
    const found = decided !== undefined && 'account' in decided ? decided : undefined;
    const account = accounts.find(each => each.id === found?.account);
    const project = projects.find(each => each.id === found?.project);
    if (account === undefined || project === undefined)
      return {
        refused:
          'Refused: this ferret’s project has no Git account in Ferretry now, so nothing was sent. Tell the person: when they link an account to the project, push again, no restart is needed.',
      };
    return { account, project, accounts };
  }

  /** The owner's yes to one command of one ferret, written down with who gave it before it opens anything. */
  async letThrough(ferret: string, argv: readonly string[], actor: AuditActor, change?: PushedRef): Promise<void> {
    await this.deps.audit({
      event: auditKind(GIT_ACCOUNT_AUDIT.mergeIntent),
      actor,
      outcome: 'succeeded',
      detail: {
        command: 'git over ssh',
        ferret: ferret.slice(0, 160),
        consent: 'owner-yes',
        ...(change === undefined ? {} : { sha: change.to.slice(0, 12) }),
      },
    });
    this.deps.passes?.give(ferret, argv, change);
  }

  /** `mayBeLet` is told what the act is when the refusal is one the owner may lift, and what they have to know before they do. */
  async check(
    ferret: string | undefined,
    request: GitSshRequest,
    mayBeLet: (act: string, know?: string) => void = () => undefined,
  ): Promise<GitSshAnswer> {
    const passed = ferret !== undefined && this.deps.passes?.take(ferret, request.argv) === true;
    const resolved = await this.resolve(ferret);
    if ('refused' in resolved) return resolved;
    const { account, project, accounts } = resolved;
    const invocation = gitSshInvocation(request.argv, account.host);
    if (invocation === undefined) {
      const { refused, act } = notToTheAccount(request.argv, account.host);
      if (act === undefined) return { refused };
      // Another host has nothing to do with the project's key: it is the computer's own ssh, with its own settings.
      if (passed) return { program: await this.deps.ssh(), argv: [...request.argv] };
      mayBeLet(act, OWN_SSH);
      return { refused };
    }
    if (invocation.command.write && !passed) {
      const refused = projectWriteRefusal(invocation.command.repository, project, account, accounts);
      if (refused !== undefined) {
        mayBeLet(`to push to ${invocation.command.repository}`);
        return { refused };
      }
    }
    const kit = await this.deps.kit(account.id, project.id).catch(() => undefined);
    if (kit === undefined || !kit.auth)
      return { refused: 'Refused: this project’s SSH key is unavailable. Open the Git accounts page and try again.' };
    // The answer below names the REAL agent socket to the managed helper, which runs as the ferret's own user. GAP: a same-user ferret that works around the helper (lists the private folder, or asks `ssh/check` itself) can still authenticate with the project key and push past the guards. Closing it needs the daemon to run ssh itself and the agent to answer only that child, or ferrets out of the owner's user account.
    // A ferret's push never changes the default branch by itself: the helper reads the pushed refs and asks about that one
    // before anything is sent. A doubt about which branch is the default lets the push only create branches.
    const guarded = isPush(invocation)
      ? await defaultBranchRefs(this.deps, account.id, invocation.command.repository)
      : undefined;
    // GitHub could not say which branch is the default: nothing is guessed at, so the push may only create new branches.
    return {
      ...(isPush(invocation) ? { pushed: true as const } : {}),
      ...(guarded?.kind === 'protect' ? { protect: [...guarded.refs] } : {}),
      ...(guarded?.kind === 'unknown'
        ? { createOnly: unreadDefaultSentence(invocation.command.repository, guarded.why) }
        : {}),
      program: await this.deps.ssh(),
      argv: [
        '-F',
        'none',
        '-o',
        'IdentitiesOnly=yes',
        '-o',
        `IdentityFile=${kit.publicKeyFile}`,
        '-o',
        `IdentityAgent=${kit.socket}`,
        '-o',
        'StrictHostKeyChecking=yes',
        '-o',
        `UserKnownHostsFile=${kit.knownHosts}`,
        '-o',
        'GlobalKnownHostsFile=none',
        ...invocation.argv,
      ],
    };
  }

  /**
   * The helper read a protected ref in the push it is holding: may that ref be changed now? The same project rule as
   * `check`, then the owner's word on this one push.
   */
  async ask(
    ferret: string | undefined,
    request: GitSshAskRequest,
    actor: AuditActor,
    mayBeLet: (act: string) => void = () => undefined,
  ): Promise<GitSshAskAnswer> {
    const resolved = await this.resolve(ferret);
    if ('refused' in resolved) return resolved;
    const { account, project, accounts } = resolved;
    const invocation = gitSshInvocation(request.argv, account.host);
    if (invocation === undefined || !isPush(invocation))
      return { refused: 'Refused: only a push can ask to change a branch.' };
    const { repository } = invocation.command;
    const passed = ferret === undefined ? undefined : this.deps.passes?.under(ferret, request.argv, request);
    const refused = passed !== undefined ? undefined : projectWriteRefusal(repository, project, account, accounts);
    if (refused !== undefined) return { refused };
    const push: PushTarget = {
      project: project.id,
      account: account.id,
      repo: repository,
      ferret: ferret as string,
      ref: request.ref,
      oldSha: request.from,
      newSha: request.to,
    };
    // A yes to push there at all does not say what may happen to the default branch: only a yes to this very change does.
    const verdict = passed === 'change' ? undefined : await this.deps.decidePush(push);
    if (verdict?.allowed === false) {
      // A helper asks its lead, and a question the owner already has is not asked a second time.
      if (verdict.reason === 'never') mayBeLet(await this.changeWords(push));
      return { refused: `Refused: ${verdict.sentence}` };
    }
    await this.deps.audit({
      event: auditKind(GIT_ACCOUNT_AUDIT.mergeIntent),
      actor,
      subject: account.id,
      outcome: 'succeeded',
      detail: {
        command: 'git push',
        repo: repository,
        sha: request.to.slice(0, 12),
        ferret: push.ferret,
        consent: verdict?.source.kind ?? 'owner-yes',
        ...(verdict?.source.kind === 'owner-yes' ? { consentRef: verdict.source.ask } : {}),
      },
    });
    return { allowed: true };
  }

  /** What the push does to the branch, as the person reads it before they say yes: a delete and an overwrite are named. */
  private async changeWords(push: PushTarget): Promise<string> {
    const branch = `${push.ref.replace(/^refs\/heads\//u, '')} of ${push.repo}`;
    if (/^0+$/u.test(push.newSha)) return `to delete ${branch}`;
    const overwrites = await this.deps.overwrites?.(push).catch(() => undefined);
    if (overwrites === undefined) return `to push to ${branch}, and it may overwrite it`;
    return overwrites ? `to overwrite ${branch}` : `to push to ${branch}`;
  }

  /**
   * The helper's ssh exited 0 for a push: bring the repository's PR look forward. The same rule as `check` decides, so a
   * caller can only poke a repo of its own project. Best effort and quick: it never throws and never waits on the look.
   */
  async pushed(ferret: string | undefined, request: GitSshRequest): Promise<GitSshPushedAnswer> {
    try {
      const poke = this.deps.poke;
      const resolved = await this.resolve(ferret);
      if (poke === undefined || 'refused' in resolved) return { poked: false };
      const invocation = gitSshInvocation(request.argv, resolved.account.host);
      if (invocation === undefined || !isPush(invocation)) return { poked: false };
      const { repository } = invocation.command;
      if (projectWriteRefusal(repository, resolved.project, resolved.account, resolved.accounts) !== undefined)
        return { poked: false };
      const [owner, repo] = repository.split('/');
      if (owner === undefined || repo === undefined) return { poked: false };
      // The branch is not in an SSH command (git sends refs inside the pack), so the look reads every open PR of the repo.
      await poke({ owner, repo, reason: 'push' });
      return { poked: true };
    } catch {
      return { poked: false };
    }
  }
}
