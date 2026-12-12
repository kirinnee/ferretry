/**
 * The owner-map proposal (B5-19 S6): for each SSH host the repositories used, ask once who it signs in as, and match that
 * login to a connected account. Nothing here prompts: `ssh` runs with `BatchMode=yes` and no password prompts, so a key
 * that needs a passphrase is a `needs_passphrase` row, never a hang. Nothing is written: the owner map is a file the
 * person saves (`GitOwnersConfigFile`), after the screen shows them these rows.
 *
 * A host is asked only if `ssh -G` says it resolves to GitHub (a request cannot make the daemon sign in to anywhere
 * else), and its name can never start with a hyphen (`SshAliasSchema`), so it is never read as an option.
 */
import { randomBytes } from 'node:crypto';
import { ApiError } from '@ferretry/kernel/contract';
import {
  GIT_ACCOUNT_CODES,
  GITHUB_SSH_HOST,
  type GitAccount,
  type OwnerCheck,
  type OwnerProposal,
  type OwnerProposalRequest,
  type OwnerRow,
  ownerKey,
  PROPOSAL_MAX_ALIASES,
} from '../../../contract/index.ts';
import { type Greeting, isGithubHostname, notGithub, readGreeting, resolvedHostname } from './greeting.ts';

const MAX_LIVE = 8;
const DONE_KEPT_MS = 10 * 60_000;
const PARALLEL = 4;

/** How the proposal runs `ssh`: the real one is the kernel's spawn port, a test's is a stand-in. */
export interface SshRunner {
  (
    args: readonly string[],
  ): Promise<{
    readonly exitCode: number | null;
    readonly signal: string | null;
    readonly stdout: string;
    readonly stderr: string;
  }>;
}

export interface ProposalDeps {
  readonly ssh: SshRunner;
  readonly accounts: () => Promise<readonly GitAccount[]>;
  readonly nowMs: () => number;
  readonly newId?: () => string;
}

interface Job {
  readonly id: string;
  readonly request: OwnerProposalRequest;
  readonly checks: OwnerCheck[];
  /** What each host said, once asked. */
  readonly greetings: Map<string, Greeting>;
  rows: readonly OwnerRow[];
  done: boolean;
  doneAtMs?: number;
}

const aliasOf = (repo: OwnerProposalRequest['repos'][number]): string => repo.alias ?? GITHUB_SSH_HOST;

export class OwnerProposals {
  readonly #jobs = new Map<string, Job>();
  constructor(private readonly deps: ProposalDeps) {}

  /** Starts a proposal and answers at once; the hosts are read in the background. */
  start(request: OwnerProposalRequest): { readonly proposal: OwnerProposal; readonly finished: Promise<void> } {
    this.#prune();
    if ([...this.#jobs.values()].filter(job => !job.done).length >= MAX_LIVE)
      throw new ApiError(
        429,
        'too many owner checks are running; wait for one to finish',
        GIT_ACCOUNT_CODES.tooManyProposals,
      );
    const aliases = new Map<string, string>();
    for (const repo of request.repos) {
      const alias = aliasOf(repo);
      if (!aliases.has(alias.toLowerCase())) aliases.set(alias.toLowerCase(), alias);
    }
    if (aliases.size > PROPOSAL_MAX_ALIASES)
      throw new ApiError(
        400,
        `at most ${String(PROPOSAL_MAX_ALIASES)} different SSH hosts at once`,
        GIT_ACCOUNT_CODES.invalidRequest,
      );
    const job: Job = {
      id: (this.deps.newId ?? (() => randomBytes(18).toString('base64url')))(),
      request,
      checks: [...aliases.values()].map(alias => ({ alias, state: 'waiting' as const })),
      greetings: new Map(),
      rows: [],
      done: false,
    };
    this.#jobs.set(job.id, job);
    // The first answer is the state before any host is asked: every host waiting.
    const proposal = this.#view(job);
    const finished = this.#run(job).catch(() => undefined);
    return { proposal, finished };
  }

  get(id: string): OwnerProposal {
    this.#prune();
    const job = this.#jobs.get(id);
    if (job === undefined) throw new ApiError(404, 'no such owner check', GIT_ACCOUNT_CODES.unknownProposal);
    return this.#view(job);
  }

  #view(job: Job): OwnerProposal {
    return {
      id: job.id,
      status: job.done ? 'done' : 'running',
      checks: job.checks.map(check => ({ ...check })),
      rows: job.rows.map(row => ({ ...row })),
    };
  }

  #prune(): void {
    const now = this.deps.nowMs();
    for (const [id, job] of this.#jobs)
      if (job.done && job.doneAtMs !== undefined && now - job.doneAtMs > DONE_KEPT_MS) this.#jobs.delete(id);
  }

  async #run(job: Job): Promise<void> {
    const queue = [...job.checks];
    const worker = async (): Promise<void> => {
      for (let check = queue.shift(); check !== undefined; check = queue.shift()) await this.#ask(job, check);
    };
    try {
      await Promise.all(Array.from({ length: Math.min(PARALLEL, queue.length) }, worker));
      job.rows = await this.#rows(job);
    } finally {
      job.done = true;
      job.doneAtMs = this.deps.nowMs();
    }
  }

  async #ask(job: Job, check: OwnerCheck): Promise<void> {
    const mutable = check as { -readonly [K in keyof OwnerCheck]: OwnerCheck[K] };
    mutable.state = 'checking';
    let greeting: Greeting;
    try {
      greeting = await this.#greet(check.alias);
    } catch {
      greeting = { kind: 'problem', problem: { code: 'unclear', message: 'Could not run ssh to ask.' } };
    }
    job.greetings.set(check.alias.toLowerCase(), greeting);
    if (greeting.kind === 'login') mutable.login = greeting.login;
    else mutable.problem = greeting.problem;
    mutable.state = 'done';
  }

  async #greet(alias: string): Promise<Greeting> {
    // `ssh -G` connects to nothing: it only says what the host would resolve to.
    const settings = await this.deps.ssh(['-G', alias]);
    if (settings.exitCode !== 0 || !isGithubHostname(resolvedHostname(settings.stdout))) return notGithub;
    const answer = await this.deps.ssh([
      '-T',
      '-o',
      'BatchMode=yes',
      '-o',
      'NumberOfPasswordPrompts=0',
      '-o',
      'ConnectTimeout=8',
      `git@${alias}`,
    ]);
    return readGreeting(answer);
  }

  async #rows(job: Job): Promise<readonly OwnerRow[]> {
    const accounts = await this.deps.accounts();
    const byLogin = new Map(accounts.map(account => [account.login.toLowerCase(), account.id]));
    const groups = new Map<string, { owner: string; alias: string; repos: Set<string> }>();
    for (const repo of job.request.repos) {
      const alias = aliasOf(repo);
      const key = `${ownerKey(repo.owner)}\n${alias.toLowerCase()}`;
      const group = groups.get(key) ?? { owner: repo.owner, alias, repos: new Set<string>() };
      group.repos.add(repo.name.toLowerCase());
      groups.set(key, group);
    }
    return [...groups.values()].map(group => {
      const greeting = job.greetings.get(group.alias.toLowerCase());
      const accountId = greeting?.kind === 'login' ? byLogin.get(greeting.login.toLowerCase()) : undefined;
      return {
        owner: group.owner,
        ...(greeting?.kind === 'login' ? { login: greeting.login } : {}),
        ...(accountId === undefined ? {} : { accountId }),
        repos: group.repos.size,
        via: group.alias,
        ...(greeting?.kind === 'problem' ? { problem: greeting.problem } : {}),
      };
    });
  }
}
