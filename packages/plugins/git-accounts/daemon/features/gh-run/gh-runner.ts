/**
 * Ferretry's `gh` (r9 B9): which account, which repository, then `GitAccountsApi.run`.
 *
 * Use, never read. This class never holds a token: it names an account id and an argv to the seam, and the seam puts
 * the token in that one child's environment, in an empty private folder, and masks what comes back (B1, `service.run`).
 * The seam bounds each stream (4 MiB, read through the kernel's capped reader, then masked), so there is nothing to
 * cut again here. What this adds on top of the seam:
 * - the account comes from the folder (B4's one resolver) and, for a ferret, only from the ferret's OWN folder, so a
 *   ferret cannot claim a neighbouring project's account by naming its path;
 * - the repository comes from the project's record (B5's `repos[].remote`: text the scan wrote, not a file an agent can
 *   edit now), never from a file this daemon opens in an agent's folder, so a repository's own git config can never be
 *   read by, or run with, the token;
 * - the policy (`gh-policy.ts`) says why a refused command is refused and what to do instead;
 * - one audit record per call: the account id, the command (two plain words), the repository and the exit code. No other
 *   argument, no body.
 */
import { ApiError } from '@ferretry/kernel/contract';
import type { AuditActor, AuditDraft } from '@ferretry/core-gate/contract';
import { auditKind } from '@ferretry/core-gate/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { MergeHold, PokeRequest } from '@ferretry/plugin-pulls/contract';
import {
  askedRows,
  GH_ROWS,
  type GhRow,
  type GhRules,
  ghRows,
  GIT_ACCOUNT_AUDIT,
  GIT_ACCOUNT_CODES,
  type GhRunAnswer,
  type GhRunRequest,
  type GitAccount,
  type GitAccountId,
  type GitAccountsApi,
  type MergeConsentSource,
  type GitRunPass,
  type GitRunResult,
  rulesOnceAsked,
  START_RULES,
} from '../../../contract/index.ts';
import { decideAccountForFolder, type CommonDirectory } from '../../lib/account-for-folder.ts';
import { repositoriesBelow } from '../../lib/repositories-below.ts';
import { ghHelpArgs, splitGhFormat } from '../../lib/gh-format.ts';
import {
  fillPlaceholders,
  type GhVerdict,
  isFollowing,
  judgeGh,
  namesRepository,
  withRepository,
} from './gh-policy.ts';
import { remoteRepository } from '../../../contract/repository.ts';
import type { Allowed, AskedCommand, GhAsk } from '../gh-ask/ask.ts';
import { notAskable } from '../gh-ask/plan.ts';
import { commandTargets, ghWriteRefusal } from '../push-check/gh-write.ts';
import type { MergeConsent, MergeRefusal, MergeTarget } from '../merge-consent/resolver.ts';
import { branchPull, type MergeAct, mergeActOf, pullOf, immediateMergeArgs } from '../merge-consent/target.ts';
import { projectWriteRefusal } from '../push-check/policy.ts';
import { updateBranch } from './branch-update.ts';

const PLAIN_RUN_MS = 120_000;
/** The seam clamps a run to 5 minutes; a followed workflow gets all of it. */
const FOLLOW_RUN_MS = 300_000;
const MAX_RUNS_PER_CALLER = 4;
/** The longest refusal a `GhRunAnswer` carries (`GhRunAnswerSchema`). */
const MAX_REFUSAL_LENGTH = 1_000;

const NO_PROJECT =
  "This folder is in no project linked to a GitHub account, so Ferretry's gh has no account here. Link one on the project page.";
/** The folder is in no repository and its project has several: they are named, so the next command is right. */
const whichRepository = (repositories: string): string =>
  `This folder is in no repository, and its project has more than one: ${repositories}. Go into one (\`cd\`), or name it with -R OWNER/NAME.`;
/** And they do not all have the same account: only the repository itself says which. */
const whichAccount = (repositories: string): string =>
  `This folder is in no repository, and its project's do not all use the same GitHub account: ${repositories}. Go into one (\`cd\`) and run gh there.`;
const NO_REPOSITORY =
  "Ferretry's gh does not know which repository this folder is. Name it with -R OWNER/NAME, or open the project page so Ferretry scans its repositories.";

const HOLDS_SECRET =
  'Refused: this text holds a value your Vault keeps secret. Take it out: GitHub shows a text to everybody who can read it.';

/** Who is calling: a ferret (with the one folder it may work in) or a person. */
export interface GhCaller {
  readonly actor: AuditActor;
  /** Set only after the route checks secrets.configure and claims its passkey. */
  readonly personMerge?: true;
  /** The calling ferret's id, when it is one. */
  readonly ferret?: string;
}

/** What `gh` prints when GitHub answered 401: it says so, or it tells the person to sign `gh` in (which Ferretry never asks of anyone). */
const GH_REFUSED_SIGN_IN = /HTTP 401\b|Bad credentials|gh auth login/iu;

export interface GhRunnerDeps {
  readonly commonDirectory: CommonDirectory;
  /** The rules a FERRET's `gh` is judged by, read from the config file in effect NOW (called per run; never cached, never from a request). */
  readonly rules: () => GhRules;
  /** The owner's home folder (a project there or above is the home project: the ownership table ranks its scan last). */
  readonly home?: () => Promise<string>;
  readonly accounts: Pick<GitAccountsApi, 'list' | 'run' | 'api'>;
  /** Consent for a ferret's merge (owner, Q4): nothing a ferret runs merges without it. */
  readonly consent: Pick<MergeConsent, 'decide' | 'dispatch' | 'verify' | 'refusal'>;
  /** The person's yes to a command whose row stands at Ask me. */
  readonly asking: Pick<GhAsk, 'decide' | 'spend' | 'own'>;
  readonly help: (args: readonly string[]) => Promise<GitRunResult>;
  /** The registered projects; empty when Projects is not there. */
  readonly projects: () => Promise<readonly ProjectInfo[]>;
  /** A ferret's own work folder (real path, as Ferrets resolves it); `undefined` when it cannot be placed. */
  readonly workFolder: (ferret: string) => Promise<string | undefined>;
  readonly audit: (draft: AuditDraft) => Promise<void>;
  /** Whether a text holds a value the Vault keeps: a ferret never sends one to GitHub. */
  readonly holdsSecret?: (text: string) => Promise<boolean>;
  /**
   * `PullsPort.mergeOrder` (#3576): what the board's merge gate holds this pull request for (task waits and the project's repo
   * order), typed so no hold, a hold and an unreadable gate are three answers. Rejects when Board cannot be read, which is an
   * unreadable gate too. The daemon's wiring answers `unknown` when a Board is there and Pulls is not (nothing can read its
   * waits then); a runner built without it has no gate to read (tests).
   */
  readonly mergeOrder?: (repo: { readonly owner: string; readonly name: string }, number: number) => Promise<MergeHold>;
  /** `gh` itself met a refused sign-in (its 401): the account is looked at once more and marked when GitHub still refuses (the same look as any 401). */
  readonly refused?: (account: GitAccountId) => void;
  /** `PullsPort.poke` (P10): after a merge this tool ran, look at the repository now. Absent when the PR tool is off. Best effort. */
  readonly poke?: (request: PokeRequest) => Promise<unknown>;
}

/** What a ferret is told when the board's waits on its merge could not be read: said apart from "held", so nobody takes it for a wait. */
export const WAITS_UNREADABLE =
  "Ferretry could not read the board's waits on this pull request just now, so it was not merged. Try again in a moment.";

/** Why a ferret's merge was refused, in one word for the audit line: consent's reasons, and the project's repo order. */
type Reason = MergeRefusal | 'repo-order';

/** What one call was settled to. */
interface Settled {
  readonly account: GitAccount;
  /** The project the folder belongs to, by id. */
  readonly folderProject: string | undefined;
  readonly repo: string | undefined;
  readonly project: ProjectInfo | undefined;
  readonly argv: readonly string[];
}
interface Unsettled {
  readonly refused: string;
  readonly detail: Record<string, string | number>;
}

/** `gh api` asks nobody: one form is shown, bound and sent (a merge through the API is the same). */
const onlyPlainAsks = (rows: readonly GhRow[]): string =>
  `Refused: "${rows.map(row => GH_ROWS[row].name).join('" and "')}" stands at Ask me, and the person can be asked only for the plain command. Use it (for example \`gh release create\`) in place of gh api.`;

const askDetail = (allowed: Allowed) => ({
  consent: allowed.lasting === true ? 'owner-yes-for-a-while' : 'owner-yes',
  consentRef: allowed.ask,
});

/** The command with the ONE repository it names: two of them (`-R` and an address) are two answers to "where", so nobody is asked. */
function askedCommand(
  ferret: string,
  project: string,
  account: GitAccount,
  repo: string | undefined,
  argv: readonly string[],
  rows: readonly GhRow[],
): AskedCommand | { readonly refused: string } {
  // An update of a branch is the daemon's own API call by now, and its path names the repository.
  const path = argv[0] === 'api' ? /^repos\/([^/]+\/[^/]+)\//u.exec(argv[3] ?? '')?.[1] : undefined;
  const targets = path === undefined ? (commandTargets(argv, repo) ?? []) : [path];
  const named = [...new Set(targets.map(each => each.toLowerCase()))];
  const [only] = named;
  return only === undefined || named.length > 1
    ? { refused: 'Refused: this command names more than one repository. Name one.' }
    : { ferret, project, account: { id: account.id, login: account.login }, repo: only, argv, rows };
}

const plain = (path: string): string => (path.length > 1 ? path.replace(/\/+$/u, '') : path);
const inside = (root: string, folder: string): boolean =>
  root === '/' || folder === root || folder.startsWith(`${root}/`);
const clean = (path: string): boolean => !path.split('/').some(part => part === '..' || part === '.');

export class GhRunner {
  readonly #running = new Map<string, number>();

  constructor(private readonly deps: GhRunnerDeps) {}

  async run(caller: GhCaller, request: GhRunRequest): Promise<GhRunAnswer> {
    const help = ghHelpArgs(request.argv);
    let format: ReturnType<typeof splitGhFormat>;
    try {
      format = splitGhFormat(help ?? request.argv);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      await this.#record(caller, 'refused', { command: 'unknown' });
      return { refused: error.message.slice(0, MAX_REFUSAL_LENGTH) };
    }
    if (help !== undefined) {
      return this.#limited(caller, 'help', undefined, async () => {
        try {
          const result = await this.deps.help(help);
          await this.#record(caller, result.exitCode === 0 ? 'succeeded' : 'failed', {
            command: 'help',
            ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
          });
          return result;
        } catch (error) {
          if (!(error instanceof ApiError) || error.code !== GIT_ACCOUNT_CODES.invalidRequest) throw error;
          await this.#record(caller, 'refused', { command: 'help' });
          return { refused: error.message.slice(0, MAX_REFUSAL_LENGTH) };
        }
      });
    }
    if (caller.ferret !== undefined && format.argv[0] === 'ask')
      return { exitCode: 0, stdout: await this.deps.asking.own(caller.ferret, format.argv.slice(1)), stderr: '' };
    // The rows are for ferrets: the person's own `fy gh` keeps the start values (the seam judges the same way).
    const standing = caller.ferret === undefined ? START_RULES : this.deps.rules();
    // The rows of this command that stand at Ask me are judged as open here and asked for below; the seam opens them for a yes alone.
    const asked = caller.ferret === undefined ? [] : askedRows(ghRows(format.argv) ?? [], standing);
    const rules = rulesOnceAsked(standing, asked);
    const verdict = judgeGh(format.argv, rules);
    if (verdict.kind === 'refuse') {
      await this.#record(caller, 'refused', { command: verdict.command });
      return { refused: verdict.sentence };
    }
    const refused = async (sentence: string, detail: Record<string, string | number>): Promise<GhRunAnswer> => {
      await this.#record(caller, 'refused', { command: verdict.command, ...detail });
      return { refused: sentence };
    };
    if (asked.length > 0) {
      if (format.argv[0] === 'api') return refused(onlyPlainAsks(asked), {});
      const unasked = notAskable(format.argv);
      if (unasked !== undefined) return refused(unasked, {});
    }

    const settled = await this.#settle(caller, request, verdict, rules);
    if ('refused' in settled) return refused(settled.refused, settled.detail);
    const { account, folderProject, repo, project } = settled;
    let argv = settled.argv;
    if (verdict.kind === 'auth-status') {
      await this.#record(caller, 'succeeded', { command: verdict.command, account: account.id, exitCode: 0 });
      return { exitCode: 0, stdout: signedInAs(account), stderr: '' };
    }

    // A row at Ask me: the person is asked only about what nothing else refuses, so this comes after all of the above.
    let yes: { readonly command: AskedCommand; readonly allowed: Allowed } | undefined;
    if (asked.length > 0 && caller.ferret !== undefined && project !== undefined) {
      const command = askedCommand(caller.ferret, project.id, account, repo, argv, asked);
      if ('refused' in command) return refused(command.refused, { account: account.id });
      const answer = await this.deps.asking.decide(command);
      if ('refused' in answer)
        return refused(answer.refused.slice(0, MAX_REFUSAL_LENGTH), { account: account.id, reason: 'ask' });
      yes = { command, allowed: answer.allowed };
    }

    // A ferret's merge needs consent, found in one place and named in the record (owner, Q4).
    let consent: MergeConsentSource | undefined;
    let merged: MergeTarget | undefined;
    const act = mergeActOf(argv);
    if (act !== undefined && caller.ferret === undefined && caller.personMerge !== true)
      return refused('Merging needs secrets.configure and a passkey confirmation. Use the governed merge route.', {
        account: account.id,
      });
    if (act?.kind === 'invalid')
      return refused('This merge command is ambiguous or unsupported. Name one PR and one merge method.', {
        account: account.id,
      });
    if (act !== undefined && caller.ferret !== undefined) {
      const gate = await this.#mergeGate(caller.ferret, act, {
        project: folderProject,
        account: account.id,
        repo,
      });
      if (!gate.ok)
        return refused(gate.sentence, {
          account: account.id,
          ...(gate.reason === undefined ? {} : { reason: gate.reason }),
        });
      argv = gate.argv;
      consent = gate.source;
      merged = gate.target;
    }

    return this.#limited(caller, verdict.command, account.id, async () => {
      try {
        // The board's merge gate is read AGAIN before consent is spent: a stack, a dependency or a repo order can be made while
        // consent was being asked for, and the first read was before all of that. It is the same reader as the first
        // (`mergeOrder`), so no second reading of the waits exists, and it comes BEFORE the dispatch so a refusal here never uses up
        // the owner's one yes. It is read once more as the very last step before the send (below), because the claim, the audit and
        // the consent check all wait.
        if (merged !== undefined && consent !== undefined) {
          const held = await this.#heldBy(...this.#addressOf(merged));
          if (held !== undefined)
            return refused(held, { account: account.id, ...consentDetail(consent), reason: 'repo-order' });
          const live = await this.deps.consent.dispatch(merged, consent);
          if (!live.allowed)
            return refused(live.sentence, {
              account: account.id,
              ...(live.reason === undefined ? {} : { reason: live.reason }),
            });
          consent = live.source;
        }
        if (act !== undefined) {
          const named = act.kind === 'pr' && act.selector !== undefined ? pullOf(act.selector) : undefined;
          const mergeRepo =
            merged?.repo ??
            (act.kind === 'api'
              ? act.repo
              : named !== undefined && 'repo' in named
                ? named.repo
                : act.kind === 'pr'
                  ? act.repo
                  : undefined) ??
            repo;
          const number =
            merged?.number ??
            (act.kind === 'api' ? act.number : named !== undefined && 'number' in named ? named.number : undefined);
          await this.deps.audit({
            event: auditKind(GIT_ACCOUNT_AUDIT.mergeIntent),
            actor: caller.actor,
            subject: account.id,
            outcome: 'succeeded',
            detail: {
              command: verdict.command,
              ...(mergeRepo === undefined ? {} : { repo: mergeRepo }),
              ...(number === undefined ? {} : { number }),
              ...(merged === undefined ? {} : { sha: merged.headSha.slice(0, 12), ferret: merged.ferret }),
              ...(consent === undefined
                ? { consent: caller.ferret === undefined ? 'person' : 'cancel-auto' }
                : consentDetail(consent)),
            },
          });
        }
        // The audit above and the claim before it both wait: the owner may have changed the setting, or taken back the grant, meanwhile.
        // The board's gate is read for the last time, and then consent is verified: the consent check is the LAST await before the
        // send, so the owner's live setting is what the send sees, and nothing waits between the two. A wait recorded while the
        // audit or the gate read was pending still refuses. (An approval already spent is spent; the refusal says why, and the
        // owner is asked again once the wait is freed.)
        if (merged !== undefined && consent !== undefined) {
          const held = await this.#heldBy(...this.#addressOf(merged));
          if (held !== undefined)
            return refused(held, { account: account.id, ...consentDetail(consent), reason: 'repo-order' });
          const last = await this.deps.consent.verify(merged, consent);
          if (!last.allowed)
            return refused(last.sentence, {
              account: account.id,
              ...consentDetail(consent),
              ...(last.reason === undefined ? {} : { reason: last.reason }),
            });
        }
        let pass: GitRunPass | undefined;
        if (yes !== undefined) {
          const sent = await this.#spend(caller, request, format.argv, yes);
          if ('refused' in sent)
            return refused(sent.refused.slice(0, MAX_REFUSAL_LENGTH), {
              account: account.id,
              ...askDetail(yes.allowed),
            });
          ({ argv, pass } = sent);
        }
        const result = await this.deps.accounts.run(account.id, {
          program: 'gh',
          forFerret: caller.ferret !== undefined,
          ...(pass === undefined ? {} : { pass }),
          args: format.filter === undefined ? argv : [...argv, '--jq', format.filter],
          timeoutMs: isFollowing(argv) ? FOLLOW_RUN_MS : PLAIN_RUN_MS,
        });
        if (consent !== undefined && result.exitCode !== 0 && /merge[ -]queue/iu.test(result.stderr + result.stdout))
          return refused(
            'This branch requires a merge queue. Use GitHub to queue it; a ferret only merges immediately, so queueing is the owner’s.',
            { account: account.id, ...consentDetail(consent) },
          );
        if (merged !== undefined) await this.#pokeMerged(merged);
        await this.#record(caller, result.exitCode === 0 ? 'succeeded' : 'failed', {
          command: verdict.command,
          account: account.id,
          ...((merged?.repo ?? repo) === undefined ? {} : { repo: merged?.repo ?? repo }),
          ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
          ...(consent === undefined ? {} : consentDetail(consent)),
          ...(yes === undefined ? {} : askDetail(yes.allowed)),
        });
        if (result.exitCode !== 0 && GH_REFUSED_SIGN_IN.test(result.stderr)) {
          // `gh` blames the sign-in and tells a person to run `gh auth login`, which is wrong inside Ferretry: the account is signed in again on its page.
          this.deps.refused?.(account.id);
          return {
            exitCode: result.exitCode,
            stdout: result.stdout,
            stderr: `GitHub no longer accepts the sign-in of @${account.login}. Sign it in again in Settings › GitHub accounts.\n`,
          };
        }
        return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
      } catch (error) {
        // The seam under this one is narrower than this policy and says so in a sentence: pass that sentence on, cut to
        // what an answer may carry (a long unknown flag makes a long sentence, and an over-long one would be a 500).
        if (error instanceof ApiError && error.code === GIT_ACCOUNT_CODES.invalidRequest && error.status === 403)
          return refused(error.message.slice(0, MAX_REFUSAL_LENGTH), { account: account.id });
        // Any other failure is still a call somebody made as that account: one record (no argument, body or folder), then the error.
        await this.#record(caller, 'failed', {
          command: verdict.command,
          account: account.id,
          ...(repo === undefined ? {} : { repo }),
        });
        throw error;
      }
    });
  }

  /**
   * Which account, repository and project this call is for, and every refusal that needs no question: run once before anybody is asked and
   * again, whole, right before a command somebody said yes to is sent.
   */
  async #settle(
    caller: GhCaller,
    request: GhRunRequest,
    verdict: Exclude<GhVerdict, { readonly kind: 'refuse' }>,
    rules: GhRules,
  ): Promise<Settled | Unsettled> {
    const refused = (sentence: string, detail: Record<string, string | number>): Unsettled => ({
      refused: sentence,
      detail,
    });
    if (caller.ferret !== undefined && request.account !== undefined)
      return refused('A ferret does not choose the account: Ferretry uses the one linked to its project.', {});
    const cwd = plain(request.cwd);
    if (!clean(cwd)) return refused('The folder must be a plain absolute path.', {});
    const own = caller.ferret === undefined ? undefined : await this.deps.workFolder(caller.ferret);
    if (caller.ferret !== undefined && (own === undefined || !inside(plain(own), cwd)))
      return refused("Ferretry's gh runs only for the folder this ferret works in.", {});

    const accounts = await this.deps.accounts.list();
    const projects = await this.deps.projects();
    const exists = (id: string) => accounts.some(account => account.id === id);
    const home = await this.deps.home?.();
    const at = (folder: string) => decideAccountForFolder(folder, projects, exists, this.deps.commonDirectory, home);
    const here = await at(cwd);
    if (here !== undefined && 'several' in here)
      return refused(whichAccount(repositoriesBelow(here.below, accounts)).slice(0, MAX_REFUSAL_LENGTH), {});
    const found = here !== undefined && 'account' in here ? here : undefined;
    if (own !== undefined && plain(own) !== cwd) {
      // A ferret is handed the account of its OWN folder (B4's launch); a project nested below it must not lend it another. In no
      // repository, and with several accounts, it was handed none: there the repository it is run in says which,
      // inside its own project.
      const mine = await at(plain(own));
      const unsaid = mine !== undefined && 'several' in mine ? mine.several : undefined;
      const same =
        unsaid !== undefined
          ? unsaid.id === found?.project
          : (mine !== undefined && 'account' in mine ? mine.project : undefined) === found?.project &&
            (mine !== undefined && 'account' in mine ? mine.account : undefined) === found?.account;
      if (!same) return refused("Ferretry's gh runs only for the folder this ferret works in.", {});
    }
    const chosen = request.account === undefined ? undefined : pick(accounts, request.account);
    if (request.account !== undefined && chosen === undefined)
      return refused('No connected GitHub account has that login or id.', {});
    const account = chosen ?? accounts.find(each => each.id === found?.account);
    if (account === undefined) return refused(NO_PROJECT, {});

    const repo = remoteRepository(found?.repo?.remote, account.host);
    const project = projects.find(each => each.id === found?.project);
    if (verdict.kind === 'auth-status') return { account, folderProject: found?.project, repo, project, argv: [] };

    let argv = verdict.argv;
    if (repo !== undefined && argv[0] === 'api') argv = fillPlaceholders(argv, repo);
    if (verdict.repoCommand && !namesRepository(argv)) {
      if (repo === undefined)
        return refused(
          found?.below === undefined
            ? NO_REPOSITORY
            : whichRepository(repositoriesBelow(found.below, accounts)).slice(0, MAX_REFUSAL_LENGTH),
          { account: account.id },
        );
      argv = withRepository(argv, repo);
    }
    if (caller.ferret !== undefined) {
      const writeRefused = ghWriteRefusal(argv, repo, project, account, accounts, rules);
      if (writeRefused !== undefined) return refused(writeRefused, { account: account.id });
      if ((await this.deps.holdsSecret?.(argv.join('\n'))) === true)
        return refused(HOLDS_SECRET, { account: account.id });
      if (project !== undefined && ghRows(argv)?.includes('branch') === true) {
        const update = await updateBranch(argv, repo, {
          read: path => this.deps.accounts.api(account.id, { method: 'GET', path }),
          refusal: target => projectWriteRefusal(target, project, account, accounts),
        });
        if ('refused' in update) return refused(update.refused, { account: account.id });
        argv = update.argv;
      }
    }

    return { account, folderProject: found?.project, repo, project, argv };
  }

  /** The yes of the person, right before the send: everything is judged again, by the rows as they stand now, and the yes is used up. */
  async #spend(
    caller: GhCaller,
    request: GhRunRequest,
    argv: readonly string[],
    yes: { readonly command: AskedCommand; readonly allowed: Allowed },
  ) {
    const rules = rulesOnceAsked(this.deps.rules(), yes.command.rows);
    const verdict = judgeGh(argv, rules);
    if (verdict.kind === 'refuse') return { refused: verdict.sentence };
    const now = await this.#settle(caller, request, verdict, rules);
    if ('refused' in now) return { refused: now.refused };
    const { command } = yes;
    if (now.project === undefined) return { refused: NO_PROJECT };
    const again = askedCommand(command.ferret, now.project.id, now.account, now.repo, now.argv, command.rows);
    return 'refused' in again ? again : await this.deps.asking.spend(again, yes.allowed);
  }

  /**
   * Decides a ferret's merge on the pull request as GitHub has it right now. A refusal is a sentence that says how to get
   * consent. A yes from the owner is bound to the head commit: the run is pinned to it with `--match-head-commit`, so what
   * merges is what the owner was shown. `--admin` (skip the repository's rules) is never a ferret's; `--auto` (merge
   * later, at some other commit) is never a ferret's either, whatever consent it holds: GitHub would finish it after the
   * owner took the consent back. Every ferret merge, under a topic grant or the owner's one yes, goes out as the same
   * immediate, head-checked REST merge.
   *
   * The project's `never` and the helper rule come FIRST, before any flag is judged and before GitHub is asked anything,
   * so a helper is told to hand the pull request to its lead whatever else is wrong with the command. Taking an auto-merge
   * back (`--disable-auto`) is its own path and is never refused for lack of consent.
   */
  async #mergeGate(
    ferret: string,
    act: MergeAct,
    context: {
      readonly project: string | undefined;
      readonly account: GitAccountId;
      readonly repo: string | undefined;
    },
  ): Promise<Gate> {
    const no = (sentence: string, reason?: Reason): Gate => ({
      ok: false,
      sentence,
      ...(reason === undefined ? {} : { reason }),
    });
    if (!(act.kind === 'pr' && act.cancel)) {
      try {
        const where = act.kind === 'api' ? `${act.repo}#${act.number}` : act.kind === 'pr' ? act.selector : undefined;
        const early = await this.deps.consent.refusal({
          ferret,
          project: context.project,
          ...(where === undefined ? {} : { where }),
        });
        if (early !== undefined && !early.allowed) return no(early.sentence, early.reason);
      } catch {
        return no('Ferretry could not check consent to merge just now, so it was not merged. Try again in a moment.');
      }
    }
    if (context.project === undefined) return no(NO_PROJECT);
    if (act.kind === 'invalid')
      return no(
        'Merging one branch into another through the API is not run for ferrets: open a pull request and merge that.',
      );
    if (act.kind === 'pr' && act.admin)
      return no(
        '--admin skips the repository’s rules, so a ferret never uses it. Ask the owner to merge it on GitHub.',
      );
    let repo = act.kind === 'api' ? act.repo : (act.repo ?? context.repo);
    let number: number | undefined = act.kind === 'api' ? act.number : undefined;
    if (act.kind === 'pr') {
      if (act.selector === undefined) return no(BY_NUMBER);
      const named = pullOf(act.selector);
      if ('number' in named) {
        number = named.number;
        repo = named.repo ?? repo;
      }
    }
    if (repo === undefined) return no(NO_REPOSITORY);
    repo = repo.toLowerCase();
    const [owner, name] = repo.split('/') as [string, string];
    if (!REPO_PART.test(owner) || !REPO_PART.test(name)) return no(NO_REPOSITORY);
    const read = (path: string) => this.deps.accounts.api(context.account, { method: 'GET', path });
    try {
      if (number === undefined && act.kind === 'pr') {
        // A branch: the one open pull request whose head it is.
        const named = pullOf(act.selector as string);
        const found =
          'branch' in named && /^[A-Za-z0-9._/-]{1,200}$/u.test(named.branch)
            ? await read(`/repos/${repo}/pulls?state=open&head=${owner}:${named.branch}`)
            : undefined;
        number = found?.status === 200 ? branchPull(found.body) : undefined;
        if (number === undefined) return no(BY_NUMBER);
      }
      const pull = await read(`/repos/${repo}/pulls/${number as number}`);
      const body = pull.body as { state?: unknown; title?: unknown; head?: { sha?: unknown } } | null;
      if (pull.status === 404) return no('GitHub does not have that pull request, or this account cannot see it.');
      const sha = body?.head?.sha;
      if (pull.status !== 200 || typeof sha !== 'string' || !/^[0-9a-f]{40,64}$/u.test(sha))
        return no('GitHub could not say what that pull request is just now, so it was not merged. Try again.');
      if (body?.state !== 'open') return no(OPEN_ONLY);
      const target: MergeTarget = {
        project: context.project,
        account: context.account,
        repo,
        number: number as number,
        title: typeof body.title === 'string' ? body.title : 'a pull request',
        headSha: sha,
        ferret,
      };
      if (act.kind === 'api' && act.sha !== undefined && act.sha !== sha)
        return no('The PR head changed; check it and try again.');
      if (act.kind === 'pr' && act.cancel)
        return { ok: true, argv: ['pr', 'merge', String(number), '-R', repo, '--disable-auto'] };
      // A ferret never arms auto-merge, and a queue is the owner's: GitHub would complete either one on its own, after the
      // grant is taken back. The merge goes out now or not at all.
      if (act.kind === 'pr' && act.auto)
        return no(
          '--auto would let GitHub merge later, after the owner may have taken consent back, so a ferret never uses it. Run it without --auto and it merges now, or ask the owner.',
        );
      // The project's repo order comes before consent: a ferret is never asked for (or given) a yes to merge a pull request
      // that must wait, and the sentence names the one it waits on. A board that cannot be read is no yes either.
      const held = await this.#heldBy(owner, name, number as number);
      if (held !== undefined) return no(held, 'repo-order');
      const verdict = await this.deps.consent.decide(target, { standingOnly: act.kind === 'api' });
      if (!verdict.allowed) return no(verdict.sentence, verdict.reason);
      // A topic grant keeps the head the caller says it reviewed as a PRECONDITION: a PR that moved on since is never
      // merged on it. (The owner's yes is to the head they were shown, so a pin there is dropped.)
      if (
        act.kind === 'pr' &&
        act.matchHead !== undefined &&
        verdict.source.kind !== 'owner-yes' &&
        act.matchHead.toLowerCase() !== sha
      )
        return no('The PR head changed from the commit you named with --match-head-commit; check it and try again.');
      return {
        ok: true,
        argv: immediateMergeArgs(repo, number as number, act.method, sha),
        source: verdict.source,
        target,
      };
    } catch (error) {
      // An answer that could not be read is no consent, never a yes. Said plainly, with no GitHub text.
      if (error instanceof ApiError && error.status === 404) return no('That account cannot reach this repository.');
      return no('Ferretry could not check consent to merge just now, so it was not merged. Try again in a moment.');
    }
  }

  #addressOf(target: MergeTarget): [string, string, number] {
    const [owner, name] = target.repo.split('/') as [string, string];
    return [owner, name, target.number];
  }

  /**
   * What the board's merge gate holds this pull request for (`mergeOrder`, the one reader of the waits): the sentence to refuse
   * with, or `undefined` only when the gate was READ and nothing holds it. A gate that is unavailable (the typed `unknown`) or
   * that fails to read holds the merge too, with its own sentence: a merge that cannot be shown to be free is not made.
   */
  async #heldBy(owner: string, name: string, number: number): Promise<string | undefined> {
    try {
      const hold = await this.deps.mergeOrder?.({ owner, name }, number);
      if (hold === undefined || hold.kind === 'free') return undefined;
      return hold.words ?? WAITS_UNREADABLE;
    } catch {
      return WAITS_UNREADABLE;
    }
  }

  /** A merge went out (or may have): bring the next look at its repository forward. Never throws, never waits long. */
  async #pokeMerged(target: MergeTarget): Promise<void> {
    try {
      const [owner, repo] = target.repo.split('/');
      if (this.deps.poke === undefined || owner === undefined || repo === undefined) return;
      await this.deps.poke({ owner, repo, reason: 'pr_merged' });
    } catch {
      // best effort
    }
  }

  async #limited(
    caller: GhCaller,
    command: string,
    account: string | undefined,
    work: () => Promise<GhRunAnswer>,
  ): Promise<GhRunAnswer> {
    const key =
      caller.ferret !== undefined
        ? `ferret:${caller.ferret}`
        : caller.actor.kind === 'device' && caller.actor.deviceId !== undefined
          ? `device:${caller.actor.deviceId}`
          : 'person';
    if ((this.#running.get(key) ?? 0) >= MAX_RUNS_PER_CALLER) {
      await this.#record(caller, 'refused', { command, ...(account === undefined ? {} : { account }) });
      return { refused: "Ferretry's gh is already running 4 commands for you: wait for one to finish." };
    }
    this.#running.set(key, (this.#running.get(key) ?? 0) + 1);
    try {
      return await work();
    } finally {
      const left = (this.#running.get(key) ?? 1) - 1;
      if (left <= 0) this.#running.delete(key);
      else this.#running.set(key, left);
    }
  }

  async #record(
    caller: GhCaller,
    outcome: 'succeeded' | 'refused' | 'failed',
    detail: {
      command: string;
      account?: string;
      repo?: string;
      exitCode?: number;
      consent?: string;
      consentRef?: string;
      reason?: string;
    },
  ): Promise<void> {
    const { account, ...rest } = detail;
    await this.deps
      .audit({
        event: auditKind(GIT_ACCOUNT_AUDIT.ghRun),
        actor: caller.actor,
        ...(account === undefined ? {} : { subject: account }),
        outcome,
        detail: { ...rest, ...(caller.ferret === undefined ? {} : { ferret: caller.ferret.slice(0, 160) }) },
      })
      .catch(() => undefined);
  }
}

const pick = (accounts: readonly GitAccount[], wanted: string): GitAccount | undefined =>
  accounts.find(account => account.id === wanted || account.login.toLowerCase() === wanted.toLowerCase());

const signedInAs = (account: GitAccount): string =>
  `github.com\n  ✓ Logged in to github.com as ${account.login} (Ferretry)\n  - Token scopes: ${account.scopes.join(', ') || 'none'}\n`;

/** Where a merge's consent came from, as the audit line says it: the kind and the one id that names it (never a line of text). */
function consentDetail(source: MergeConsentSource): { consent: string; consentRef?: string } {
  switch (source.kind) {
    case 'topic-grant':
      return { consent: 'topic-grant', consentRef: source.tasks[0] as string };
    case 'owner-yes':
      return { consent: 'owner-yes', consentRef: source.ask };
  }
}

type Gate =
  | {
      readonly ok: true;
      readonly argv: readonly string[];
      readonly source?: MergeConsentSource;
      readonly target?: MergeTarget;
    }
  | { readonly ok: false; readonly sentence: string; readonly reason?: Reason };

const REPO_PART = /^[A-Za-z0-9._-]{1,100}$/u;
const OPEN_ONLY = 'That pull request is not open, so there is nothing to merge.';
const BY_NUMBER =
  'Name the pull request by its number or its address so Ferretry knows exactly which one: `gh pr merge 12`.';
