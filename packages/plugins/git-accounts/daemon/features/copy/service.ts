/**
 * "Copy the ticked GitHub repositories" (A2). The page sends the ids and the placement it showed; the daemon works the placement out
 * AGAIN, links the picked account to the project and makes the project's key for it, then copies ONE repository at a time, each as a job
 * with its own Cancel. Jobs live in memory only: a restart ends them, and the project's folder is looked at once for part folders (named,
 * never deleted). The address is always built here from owner and name; the key is the project's own, or the copy is refused.
 */
import { ApiError } from '@ferretry/kernel/contract';
import type {
  FolderGate,
  FolderGateVerdict,
  ProjectId,
  ProjectInfo,
  ProjectsApi,
} from '@ferretry/plugin-projects/contract';
import {
  GIT_ACCOUNT_CODES,
  GIT_COPY_CODES,
  GIT_COPY_MAX_QUEUED,
  GIT_COPY_WORDS,
  type GitAccount,
  type GitAccountId,
  type GitApiAnswer,
  type GitApiCall,
  type GitCopyAnswer,
  type GitCopyJob,
  type GitCopyRequest,
  type GitPlacement,
  type GitPlacementRequest,
  type GitRepositoryList,
} from '../../../contract/index.ts';
import { forgeFor } from '../../forges/index.ts';
import type { AccountKit } from '../launch/environment.ts';
import type { CopyDisk, CopyEnd, CopyRun } from './disk.ts';
import { copyEnvironment } from './environment.ts';
import {
  PART_NAME,
  PART_PREFIX,
  STRAIGHT_PART_PREFIX,
  type PlacementDeps,
  PlacementRefused,
  placementOf,
  readNames,
} from './placement.ts';

/** Ended jobs stay readable this long, so a page that left and came back sees how each ended; a running one is never dropped. */
const COPY_KEEP_MS = 10 * 60 * 1000;

export interface CopyDeps extends Pick<PlacementDeps, 'keyPresent' | 'loginOf' | 'freeKb' | 'platform'> {
  readonly accounts: {
    find(id: GitAccountId): Promise<GitAccount | undefined>;
    api(id: GitAccountId, call: GitApiCall): Promise<GitApiAnswer>;
  };
  readonly repositories: { read(id: GitAccountId): Promise<GitRepositoryList> };
  readonly projects: Pick<ProjectsApi, 'find' | 'list' | 'folderGate' | 'adoptCopy' | 'setAccounts'>;
  /** The project's key for the account: its files, or a refusal (never the computer's own access). */
  readonly keyKit: (account: GitAccountId, project: string) => Promise<AccountKit>;
  /** True when ssh, ssh-agent and ssh-add are all found on this computer; false names the one fault that is told as it is. */
  readonly sshPresent?: () => Promise<boolean>;
  readonly disk: CopyDisk;
  readonly newId: () => string;
  readonly now: () => number;
  /** The daemon's own inherited tool environment for a child (merged under the copy's own keys). */
  readonly inheritedEnv?: Readonly<Record<string, string>>;
}

interface Job {
  readonly id: string;
  readonly account: GitAccount;
  readonly project: string;
  readonly repositoryId: number;
  /** owner and name the person saw; the copy goes only if GitHub still says so. */
  readonly seen: { readonly owner: string; readonly name: string };
  readonly sizeKb: number | undefined;
  readonly mode: 'straight-in' | 'own-folder';
  readonly base: string;
  readonly folderName: string | undefined;
  state: GitCopyJob['state'];
  words: string;
  path?: string;
  progress?: number;
  until?: string;
  /** GitHub's limit stopped this one: the rest are told that reason. */
  limited?: boolean;
  endedAt?: number;
  readonly abort: AbortController;
  /** Runs after the job's own end (cancel waits on it). */
  readonly ended: { promise: Promise<void>; resolve: () => void };
}

interface Press {
  readonly account: GitAccount;
  readonly project: ProjectInfo;
  readonly jobs: readonly Job[];
  readonly gate: FolderGate;
  /** The caller's own outside-the-home decision, asked once; the adoption of a copied repository uses it too. */
  readonly outsideHome: () => Promise<void>;
  /** The account was linked by THIS press (said after failures, never taken off). */
  readonly linked: boolean;
}

const deferred = (): Job['ended'] => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return { promise, resolve };
};

export class CopyService {
  readonly #jobs = new Map<string, Job>();
  readonly #tails = new Map<string, Promise<void>>();
  readonly #swept = new Set<string>();
  readonly #notes = new Map<string, string>();
  /** project -> the sentence that says a press's account stays linked after no repository was copied. */
  readonly #stays = new Map<string, string>();
  /** project -> the account that press linked (for the sentence above). */
  readonly #stayAccount = new Map<string, GitAccountId>();
  /** project -> repository ids whose straight-in copy stopped half way (this daemon run only; after a restart it is only named). */
  readonly #resumable = new Map<string, Set<number>>();
  /** project:repository -> device and inode of the `.git` Ferretry moved (this run only): Try again writes into that one and no other. */
  readonly #movedGit = new Map<string, string>();

  constructor(private readonly deps: CopyDeps) {}

  #placementDeps(): PlacementDeps {
    return {
      list: async account => await this.deps.repositories.read(account.id),
      projects: this.deps.projects,
      keyPresent: this.deps.keyPresent,
      loginOf: this.deps.loginOf,
      freeKb: this.deps.freeKb,
      platform: this.deps.platform,
    };
  }

  async #account(id: GitAccountId): Promise<GitAccount> {
    const account = await this.deps.accounts.find(id);
    if (account === undefined) throw new ApiError(404, 'no such Git account', GIT_ACCOUNT_CODES.unknownAccount);
    return account;
  }

  async #gate(outsideHome: () => Promise<void>): Promise<FolderGate> {
    const gate = await this.deps.projects.folderGate?.(outsideHome);
    if (gate === undefined)
      throw new ApiError(
        503,
        'This daemon cannot look at folders, so nothing is copied.',
        GIT_ACCOUNT_CODES.invalidRequest,
      );
    return gate;
  }

  /** The names the unfinished copies of any account will use in `base`. */
  #reserved(base: string): readonly string[] {
    return [...this.#jobs.values()]
      .filter(
        job => job.base === base && job.mode === 'own-folder' && (job.state === 'next' || job.state === 'copying'),
      )
      .flatMap(job => (job.folderName === undefined ? [] : [job.folderName]));
  }

  /** The placement: for a project, through the explorer's gate. The setup (`folder`) is not built yet and says so. */
  async placement(
    accountId: GitAccountId,
    request: GitPlacementRequest,
    outsideHome: () => Promise<void>,
  ): Promise<GitPlacement> {
    const account = await this.#account(accountId);
    const { placement, close } = await this.#place(account, request, await this.#gate(outsideHome));
    await close();
    return placement;
  }

  async #place(
    account: GitAccount,
    request: GitPlacementRequest,
    gate: FolderGate,
  ): Promise<{ readonly placement: GitPlacement; readonly project: ProjectInfo; readonly close: () => Promise<void> }> {
    if (request.project === undefined)
      throw new ApiError(
        422,
        'Starting projects from GitHub in the setup is not built yet. Choose a project and copy into it.',
        GIT_ACCOUNT_CODES.invalidRequest,
      );
    const project = await this.deps.projects.find(request.project as ProjectId);
    if (project === undefined) throw new ApiError(404, 'no such project', GIT_ACCOUNT_CODES.invalidRequest);
    try {
      const facts = await readNames(gate, project.path);
      const placement = await placementOf(this.#placementDeps(), account, request, facts.folder.real, project, {
        ...facts,
        reserved: this.#reserved(facts.folder.real),
        resumable: this.#resumable.get(project.id) ?? new Set<number>(),
        busy: new Set(
          [...this.#jobs.values()]
            .filter(job => job.project === project.id && (job.state === 'next' || job.state === 'copying'))
            .map(job => job.repositoryId),
        ),
      });
      return { placement, project, close: async () => await facts.folder.close() };
    } catch (error) {
      if (error instanceof PlacementRefused) throw new ApiError(error.status, error.message, error.code);
      throw error;
    }
  }

  /** The press. A changed placement is a 409 with the new one; nothing is linked or copied then. */
  async copy(
    accountId: GitAccountId,
    request: GitCopyRequest,
    outsideHome: () => Promise<void>,
  ): Promise<GitCopyAnswer> {
    const account = await this.#account(accountId);
    const gate = await this.#gate(outsideHome);
    const { placement: now, project, close } = await this.#place(account, request, gate);
    await close();
    this.#notes.delete(project.id);
    // The note is dropped at a press, but a folder an earlier copy left is still there: look at it again at the next read.
    this.#swept.delete(project.id);
    this.#stays.delete(project.id);
    if (changed(request.placement, now))
      throw new ApiError(
        409,
        'Where the repositories will lie has changed. Look at the new answer and press again.',
        GIT_COPY_CODES.placementChanged,
        undefined,
        { placement: now },
      );
    const ticked = now.rows.filter(row => row.why === undefined);
    const queued = [...this.#jobs.values()].filter(
      job => job.project === project.id && (job.state === 'next' || job.state === 'copying'),
    ).length;
    if (queued + ticked.length > GIT_COPY_MAX_QUEUED)
      throw new ApiError(
        429,
        `At most ${String(GIT_COPY_MAX_QUEUED)} copies wait for one project. Wait for some to finish.`,
        GIT_ACCOUNT_CODES.invalidRequest,
      );
    const list = await this.deps.repositories.read(accountId);
    // The account first, the key second, and only then a copy: no link or key means nothing is copied, said with the account's name.
    // No row to copy (all in the project, gone, no room, on this computer) = no link and no key.
    const linked = ticked.length > 0 && (await this.#link(account, project));
    try {
      if (ticked.length > 0) await this.deps.keyKit(account.id, project.id);
    } catch {
      const noSsh = (await this.deps.sshPresent?.().catch(() => true)) === false;
      if (noSsh)
        throw new ApiError(
          503,
          `${GIT_COPY_WORDS.sshMissing}${linked ? GIT_COPY_WORDS.stillLinked(account.login).replace(/^/u, ' ') : ''}`,
          GIT_ACCOUNT_CODES.agentUnavailable,
        );
      throw new ApiError(
        503,
        `Ferretry could not make or use a key for @${account.login} in this project, so nothing was copied.${linked ? GIT_COPY_WORDS.stillLinked(account.login).replace(/^/u, ' ') : ''}`,
        GIT_ACCOUNT_CODES.keyRefused,
      );
    }
    // Taken in ONE step with no wait: a second press at the same moment finds these ids busy and does not copy them again.
    const busy = new Set(
      [...this.#jobs.values()]
        .filter(job => job.project === project.id && (job.state === 'next' || job.state === 'copying'))
        .map(job => job.repositoryId),
    );
    const jobs: Job[] = now.rows.map(row => {
      const repository = list.repositories.find(each => each.id === row.id);
      const row2 =
        row.why === undefined && busy.has(row.id)
          ? { ...row, why: 'in-project' as const, words: 'It is being copied.' }
          : row;
      const made = this.#make(account, project.id, row.id, repository, now, row2);
      this.#jobs.set(made.id, made);
      return made;
    });
    const press: Press = { account, project, jobs, gate, outsideHome, linked };
    const tail = this.#tails.get(project.id) ?? Promise.resolve();
    // One copy at a time for a project, whichever account asked: the next press waits for this one's turn.
    const run = tail.then(async () => await this.#run(press, now));
    this.#tails.set(
      project.id,
      run.catch(() => undefined),
    );
    return await this.read(accountId, project.id, outsideHome);
  }

  #make(
    account: GitAccount,
    project: string,
    id: number,
    repository: GitRepositoryList['repositories'][number] | undefined,
    placement: GitPlacement,
    row: GitPlacement['rows'][number],
  ): Job {
    const skipped = row.why !== undefined || repository === undefined;
    return {
      id: this.deps.newId(),
      account,
      project,
      repositoryId: id,
      seen: { owner: repository?.owner ?? '', name: repository?.name ?? '' },
      sizeKb: repository?.sizeKb,
      mode: placement.mode,
      base: placement.base,
      folderName: row.folderName,
      state: skipped ? 'not-copied' : 'next',
      words: skipped ? (row.words ?? 'This repository is not copied.') : GIT_COPY_WORDS.next,
      ...(skipped ? { endedAt: this.deps.now() } : {}),
      abort: new AbortController(),
      ended: deferred(),
    };
  }

  /** Appends the account to the project's accounts (the first stays first; a project with none gets it as its first). */
  async #link(account: GitAccount, project: ProjectInfo): Promise<boolean> {
    // The list is read AGAIN right before it is written: the project read at the start of the press is minutes old, and an account taken off meanwhile must not come back.
    const current = (await this.deps.projects.find(project.id).catch(() => undefined)) ?? project;
    const have = current.accounts ?? [];
    if (have.includes(account.id)) return false;
    const set = await this.deps.projects.setAccounts(project.id, [...have, account.id]);
    if (!set.ok)
      throw new ApiError(
        422,
        `@${account.login} could not be linked to this project, so nothing was copied.`,
        GIT_ACCOUNT_CODES.invalidRequest,
      );
    return true;
  }

  /** One press's jobs, one after the other. */
  async #run(press: Press, placement: GitPlacement): Promise<void> {
    let stopped: { readonly words: string; readonly until?: string } | undefined;
    for (const job of press.jobs) {
      if (job.state !== 'next') {
        job.ended.resolve();
        continue;
      }
      if (stopped !== undefined) {
        this.#end(job, 'not-copied', stopped.words, undefined, stopped.until);
        continue;
      }
      try {
        // A refused key or a removed account stops ALL the rest; one failed copy does not.
        if (await this.#one(press, placement, job))
          stopped =
            job.limited === true
              ? {
                  words: GIT_COPY_WORDS.restLimit(press.account.login),
                  ...(job.until === undefined ? {} : { until: job.until }),
                }
              : { words: GIT_COPY_WORDS.restStopped(press.account.login) };
      } catch {
        this.#end(job, 'not-copied', 'The copy could not be done.');
      }
    }
    // The account was linked by this press and nothing came of it: it stays linked, and it is SAID, with the way to take it off.
    if (press.linked && !press.jobs.some(job => job.state === 'here')) {
      this.#stays.set(press.project.id, GIT_COPY_WORDS.stillLinked(press.account.login));
      this.#stayAccount.set(press.project.id, press.account.id);
    }
  }

  /** Runs one copy; `true` when the account or its key is refused, which stops the rest of the press. */
  async #one(press: Press, placement: GitPlacement, job: Job): Promise<boolean> {
    if (job.abort.signal.aborted) {
      this.#end(job, 'cancelled', GIT_COPY_WORDS.cancelled);
      return false;
    }
    job.state = 'copying';
    job.words = GIT_COPY_WORDS.copying;
    const login = press.account.login;
    // GitHub is asked for the id again: the copy goes only if owner and name are still what the person saw.
    const again = await this.#still(press.account, job);
    if (job.abort.signal.aborted) {
      this.#end(job, 'cancelled', GIT_COPY_WORDS.cancelled);
      return false;
    }
    if (again.words !== undefined) {
      if (again.limited === true) job.limited = true;
      this.#end(job, 'not-copied', again.words, undefined, again.until);
      return again.stop;
    }
    const free = await this.deps.freeKb(placement.base);
    if (free !== undefined && job.sizeKb !== undefined && job.sizeKb > free) {
      this.#end(job, 'not-copied', 'There is not enough room on this disk for this repository, so it was not copied.');
      return false;
    }
    let kit: AccountKit;
    try {
      kit = await this.deps.keyKit(press.account.id, press.project.id);
    } catch {
      this.#end(job, 'not-copied', `@${login} can no longer be used for this project, so nothing was copied.`);
      return true;
    }
    const gate = press.gate;
    const verdict: FolderGateVerdict = gate.verdict;
    const run: CopyRun = {
      mode: job.mode,
      base: placement.base,
      name: job.folderName ?? '',
      job: job.id,
      address: forgeFor(press.account.provider).sshAddress(job.seen.owner, job.seen.name),
      env: copyEnvironment(press.account, kit, this.deps.inheritedEnv),
      verdict,
      gate,
      signal: job.abort.signal,
      progress: percent => {
        job.progress = percent;
      },
      moveT: this.deps.platform === 'linux',
      login,
      ...(this.#movedGit.has(`${job.project}:${String(job.repositoryId)}`)
        ? { expectGit: this.#movedGit.get(`${job.project}:${String(job.repositoryId)}`) as string }
        : {}),
    };
    const resuming = job.mode === 'straight-in' && this.#resumable.get(job.project)?.has(job.repositoryId) === true;
    const end = resuming
      ? await this.deps.disk.resume(run)
      : job.mode === 'straight-in'
        ? await this.deps.disk.straightIn(run)
        : await this.deps.disk.ownFolder(run);
    this.#resumed(job, end.kind);
    if (job.mode === 'straight-in') {
      const key = `${job.project}:${String(job.repositoryId)}`;
      if (end.kind === 'incomplete' && end.gitId !== undefined) this.#movedGit.set(key, end.gitId);
      else if (end.kind !== 'incomplete') this.#movedGit.delete(key);
    }
    if (end.kind === 'here' || end.kind === 'incomplete') {
      const relative = job.mode === 'straight-in' ? '.' : (job.folderName ?? '.');
      const first = press.project.accounts?.[0];
      const pinned = first !== undefined && first !== press.account.id ? press.account.id : undefined;
      const adopted = await this.deps.projects.adoptCopy?.(
        press.project.id as ProjectId,
        { path: relative, ...(pinned === undefined ? {} : { account: pinned }) },
        press.outsideHome,
      );
      if (adopted !== undefined && !adopted.ok && end.kind === 'here') {
        this.#end(
          job,
          'incomplete',
          `The repository is copied into ${end.path}, but it could not be added to the project's list. Scan the project folder again.`,
          end.path,
        );
        return false;
      }
    }
    this.#end(job, end.kind === 'failed' ? 'not-copied' : end.kind, end.words, 'path' in end ? end.path : undefined);
    return end.kind === 'failed' && end.keyRefused === true;
  }

  /** A straight-in copy that stopped after the move may be tried again in place; one that ended any other way may not. */
  #resumed(job: Job, kind: CopyEnd['kind']): void {
    if (job.mode !== 'straight-in') return;
    const set = this.#resumable.get(job.project) ?? new Set<number>();
    if (kind === 'incomplete') set.add(job.repositoryId);
    else set.delete(job.repositoryId);
    this.#resumable.set(job.project, set);
  }

  /** Nothing to say when GitHub still names it as seen, else the sentence to end the job with (and whether the account is refused). */
  async #still(
    account: GitAccount,
    job: Job,
  ): Promise<{ readonly words?: string; readonly stop: boolean; readonly until?: string; readonly limited?: boolean }> {
    let answer: GitApiAnswer;
    try {
      answer = await this.deps.accounts.api(account.id, {
        method: 'GET',
        path: `/repositories/${String(job.repositoryId)}`,
      });
    } catch (error) {
      // The api may throw as well as answer a status: both are judged the same way.
      if (!(error instanceof ApiError)) return { words: GITHUB_NOT_ASKED, stop: false };
      const until = error.extra?.until;
      return (
        refusedBy(
          account,
          error.status,
          typeof until === 'string' ? until : undefined,
          undefined,
          undefined,
          undefined,
          this.deps.now(),
        ) ?? {
          words: GITHUB_NOT_ASKED,
          stop: false,
        }
      );
    }
    if (answer.status < 200 || answer.status >= 300)
      return (
        refusedBy(
          account,
          answer.status,
          undefined,
          answer.headers.rateLimitRemaining,
          answer.headers.rateLimitReset,
          answer.headers.retryAfter,
          this.deps.now(),
        ) ?? {
          words: GITHUB_NOT_ASKED,
          stop: false,
        }
      );
    const body = answer.body as { name?: unknown; owner?: { login?: unknown } } | undefined;
    const owner = typeof body?.owner?.login === 'string' ? body.owner.login : undefined;
    const name = typeof body?.name === 'string' ? body.name : undefined;
    if (owner === undefined || name === undefined)
      return {
        words: 'GitHub answered in a way this app does not read, so the repository was not copied.',
        stop: false,
      };
    if (owner.toLowerCase() === job.seen.owner.toLowerCase() && name.toLowerCase() === job.seen.name.toLowerCase())
      return { stop: false };
    return {
      words: `GitHub now calls it ${owner}/${name}, not ${job.seen.owner}/${job.seen.name}, so it was not copied. Look at the list again.`,
      stop: false,
    };
  }

  #end(job: Job, state: GitCopyJob['state'], words: string, path?: string, until?: string): void {
    job.state = state;
    if (until !== undefined) job.until = until;
    job.words = words;
    if (path !== undefined) job.path = path;
    job.endedAt = this.deps.now();
    job.ended.resolve();
  }

  /** All the jobs of the project, whatever account asked. */
  async read(_account: GitAccountId, project: string, outsideHome: () => Promise<void>): Promise<GitCopyAnswer> {
    this.#prune();
    const jobs = [...this.#jobs.values()].filter(job => job.project === project);
    if (!this.#swept.has(project)) await this.#sweep(project, outsideHome);
    // "Still linked" is said only while the project still lists that account (taken off in its settings = not said).
    const stay = this.#stays.get(project);
    const record =
      stay === undefined ? undefined : await this.deps.projects.find(project as ProjectId).catch(() => undefined);
    const staying =
      stay !== undefined && record?.accounts?.includes(this.#stayAccount.get(project) as GitAccountId) === true
        ? stay
        : undefined;
    const words = [this.#notes.get(project), staying, summary(jobs)]
      .filter(text => text !== undefined && text !== '')
      .join(' ');
    // Running and waiting copies first, then the newest ended: a hundred old ones never hide a waiting one.
    const active = jobs.filter(job => job.state === 'next' || job.state === 'copying');
    const ended = jobs
      .filter(job => job.state !== 'next' && job.state !== 'copying')
      .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
    return {
      project,
      jobs: [...active, ...ended].slice(0, GIT_COPY_MAX_QUEUED).map(job => viewOf(job)),
      words: words === '' ? 'Nothing is being copied.' : words.slice(0, 1000),
    };
  }

  /** Once after boot: part folders of a copy that was cut short are named, never deleted. */
  async #sweep(project: string, outsideHome: () => Promise<void>): Promise<string | undefined> {
    this.#swept.add(project);
    try {
      const record = await this.deps.projects.find(project as ProjectId);
      if (record === undefined) return undefined;
      const opened = await (await this.#gate(outsideHome)).open(record.path);
      if (!opened.ok) return undefined;
      try {
        const listing = await opened.folder.entries(2001);
        const ours = new Set(
          [...this.#jobs.values()].flatMap(job => [`${PART_PREFIX}${job.id}`, `${STRAIGHT_PART_PREFIX}${job.id}`]),
        );
        const left = (listing?.entries ?? []).filter(entry => PART_NAME.test(entry.name) && !ours.has(entry.name));
        const hasGit = (listing?.entries ?? []).some(entry => entry.name === '.git');
        // undefined = .git could not be looked into (refused, gone, an error): no command is then named.
        let hasIndex: boolean | undefined;
        if (hasGit) {
          try {
            const git = await (await this.#gate(outsideHome)).open(`${opened.folder.real}/.git`);
            if (git.ok) {
              try {
                hasIndex = (await git.folder.lookup('index')) === 'present';
              } finally {
                await git.folder.close();
              }
            }
          } catch {
            hasIndex = undefined;
          }
        }
        const sentences: string[] = [];
        for (const entry of left) {
          // An EMPTY STRAIGHT-IN part folder (`.fy-copy-in-…`) beside a .git is a straight copy cut short after the move; any other part folder
          // (an own-folder copy beside a repository nobody touched included) is a clone that stopped.
          const straight = entry.name.startsWith(STRAIGHT_PART_PREFIX);
          const inside =
            hasGit && straight
              ? await (await this.#gate(outsideHome)).open(`${opened.folder.real}/${entry.name}`)
              : undefined;
          let empty = false;
          if (inside?.ok === true) {
            try {
              empty = ((await inside.folder.entries(1))?.entries.length ?? 1) === 0;
            } finally {
              await inside.folder.close();
            }
          }
          const sentence = empty
            ? GIT_COPY_WORDS.cutShort(hasIndex)
            : GIT_COPY_WORDS.halfCopied(`${opened.folder.real}/${entry.name}`);
          if (!sentences.includes(sentence)) sentences.push(sentence);
        }
        const said = sentences.join(' ');
        // Kept until a Try again or the next start, not given to the first reader only; nothing is deleted.
        if (said !== '') this.#notes.set(project, said);
        return said === '' ? undefined : said;
      } finally {
        await opened.folder.close();
      }
    } catch {
      this.#swept.delete(project);
      return undefined;
    }
  }

  #prune(): void {
    const cut = this.deps.now() - COPY_KEEP_MS;
    for (const [id, job] of this.#jobs) {
      if (job.endedAt === undefined || job.endedAt >= cut) continue;
      this.#jobs.delete(id);
      // What a stopped copy left on the disk is the DISK's fact, not the job's: once the job is forgotten the folder is looked at again
      // (the next read), so "half copied" stays said until a Try again clears it, however long the page was away.
      if (job.state !== 'here') this.#swept.delete(job.project);
    }
  }

  /** Cancel: a waiting copy is ended at once; a running one has git (and its children) ended and WAITED for, then its part folder is dealt with. */
  async cancel(_account: GitAccountId, jobId: string): Promise<GitCopyJob> {
    const job = this.#jobs.get(jobId);
    // The page reads the jobs of ALL accounts of a project and has no account in them: any account the caller may use cancels any job.
    if (job === undefined) throw new ApiError(404, 'no such copy', GIT_ACCOUNT_CODES.invalidRequest);
    if (job.state === 'next') {
      job.abort.abort();
      this.#end(job, 'cancelled', GIT_COPY_WORDS.cancelled);
    } else if (job.state === 'copying') {
      job.abort.abort();
      await job.ended.promise;
    }
    return viewOf(job);
  }
}

const viewOf = (job: Job): GitCopyJob => ({
  id: job.id,
  repositoryId: job.repositoryId,
  project: job.project,
  account: job.account.id,
  login: job.account.login,
  ...(job.seen.owner === '' || job.seen.name === '' ? {} : { owner: job.seen.owner, name: job.seen.name }),
  state: job.state,
  ...(job.until === undefined ? {} : { until: job.until }),
  words: job.words.slice(0, 4096),
  ...(job.path === undefined ? {} : { path: job.path }),
  ...(job.progress === undefined || job.state !== 'copying' ? {} : { progress: job.progress }),
});

const summary = (jobs: readonly Job[]): string => {
  if (jobs.length === 0) return '';
  const done = jobs.filter(job => job.state === 'here').length;
  return jobs.some(job => job.state === 'next' || job.state === 'copying')
    ? `${String(done)} of ${String(jobs.length)} done. Copies run one at a time.`
    : `${String(done)} of ${String(jobs.length)} copied.`;
};

/** What the person was promised, compared (see `GitCopyRequestSchema`): the rest may move without a new press. */
function changed(shown: GitPlacement, now: GitPlacement): boolean {
  if (shown.base !== now.base || shown.mode !== now.mode || shown.rows.length !== now.rows.length) return true;
  const rowsDiffer = shown.rows.some((row, index) => {
    const next = now.rows[index];
    return (
      next === undefined ||
      row.id !== next.id ||
      row.path !== next.path ||
      row.folderName !== next.folderName ||
      row.why !== next.why ||
      row.nowCalled !== next.nowCalled
    );
  });
  if (rowsDiffer) return true;
  // Only a WORSE key or later account is a change: a key that would now be added, or a different account used later.
  if (shown.key.present && !now.key.present) return true;
  return now.laterUses !== undefined && now.laterUses !== shown.laterUses;
}

const GITHUB_NOT_ASKED = 'GitHub could not be asked just now, so the repository was not copied. Try again.';

/**
 * What a status GitHub answered means for one copy: gone (404, 410, 451), the account refused (401: stops the rest), a used-up limit (429, or
 * 403 with none left: said as that, with the time, and it does NOT blame the account), or another 403 (the account may not: stops the rest).
 */
function refusedBy(
  account: GitAccount,
  status: number,
  until: string | undefined,
  remaining: string | undefined,
  reset: string | undefined,
  retryAfter: string | undefined,
  nowMs: number,
): { readonly words: string; readonly stop: boolean; readonly until?: string; readonly limited?: boolean } | undefined {
  if (status === 404 || status === 410 || status === 451)
    return { words: 'This account cannot see that repository any more, so it was not copied.', stop: false };
  if (status === 401)
    return { words: `@${account.login} can no longer be used on GitHub, so nothing was copied.`, stop: true };
  // GitHub's second kind of limit: a 403 with retry-after and calls left over is a limit too, not an organisation's own sign-in.
  if (status === 429 || (status === 403 && (remaining === '0' || retryAfter !== undefined))) {
    const seconds = retryAfter !== undefined && /^[0-9]{1,6}$/u.test(retryAfter) ? Number(retryAfter) : undefined;
    const at =
      until !== undefined
        ? Date.parse(until) / 1000
        : seconds !== undefined
          ? nowMs / 1000 + seconds
          : reset === undefined
            ? Number.NaN
            : Number(reset);
    // The instant goes out as a field; the words carry no time and no zone: the page writes it in the person's own.
    return {
      words: `GitHub's limit for @${account.login} is used up, so the repository was not copied. Try again when it opens again.`,
      stop: true,
      limited: true,
      ...(Number.isFinite(at) ? { until: new Date(at * 1000).toISOString() } : {}),
    };
  }
  if (status === 403)
    return {
      words: `GitHub does not let @${account.login} copy this repository (an organisation may want its own sign-in), so it was not copied.`,
      stop: false,
    };
  return undefined;
}
