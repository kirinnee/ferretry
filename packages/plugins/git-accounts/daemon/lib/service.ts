/** Account facts and the API on an account's behalf: the path allow-list, and removal that deletes keys first. */
import { ApiError } from '@ferretry/kernel/contract';
import { MAX_PICTURE_BYTES, milliseconds, readPicture } from '@ferretry/std';
import {
  GIT_ACCOUNT_CODES,
  GIT_JOB_LOG_DEFAULT_BYTES,
  GIT_JOB_LOG_MAX_BYTES,
  GITHUB_TOKENS_URL,
  MAX_GH_OUTPUT_BYTES,
  type GitAccount,
  type GitAccountListed,
  type GitAccountId,
  type GitAccountKeys,
  type GitAccountRemoved,
  GitProviderSchema,
  type GitPullEnqueue,
  type GitPullMerge,
  MergeMethodSchema,
  type GitProvider,
  type GitApiAnswer,
  type GitApiCall,
  type GitFileRef,
  type GitJobLog,
  type GitJobRef,
  type GitPicture,
  type GitRunResult,
  type GhRow,
  type GitRunSpec,
  GITHUB_DOOR_BODY_MAX_CHARS,
  type GhRules,
  rulesLetThrough,
  rulesOnceAsked,
} from '../../contract/index.ts';
import type { ScratchPort, SpawnPort } from '@ferretry/kernel/contract';
import { forgeFor } from '../forges/index.ts';
import { AskPasses } from '../features/gh-ask/passes.ts';
import { checkGhArgs, scrubCut, scrubToken } from './gh-guard.ts';
import { ENQUEUE_MUTATION, mergeMutation, mergeShaped } from './merge-shape.ts';
import type { GithubHttp } from './github-http.ts';
import type { AccountBook } from './accounts.ts';
import type { GhLaunch } from './gh-locator.ts';
import { GH_REFUSED_SIGN_IN, ghHelpArgs, splitGhFormat } from './gh-format.ts';
import { MarkedAgain } from './marked-again.ts';
import type { TokenRenewal } from './token-renewal.ts';
import { fitLeftOnProvider } from './left-on-provider.ts';

const MAX_BODY_BYTES = GITHUB_DOOR_BODY_MAX_CHARS;

/** The provider an id names (`github-1` is GitHub's): all a stranded token has to say where it came from. */
const providerOfId = (id: GitAccountId): GitProvider => {
  const named = GitProviderSchema.safeParse(id.slice(0, id.indexOf('-')));
  if (!named.success) throw new ApiError(404, 'no such Git account', GIT_ACCOUNT_CODES.unknownAccount);
  return named.data;
};

export class GitAccountsService {
  /** Accounts GitHub answered 401 to since they last worked: read live; {@link restore} brings back a recorded one. */
  readonly #refused = new Set<GitAccountId>();
  /**
   * Which token an account is on, as a count: a new token or a removal moves it. A request notes the count BEFORE it
   * reads the token, and its answer is ignored when the count moved since: the answer is about a credential that is gone.
   */
  readonly #epochs = new Map<GitAccountId, number>();
  /** How many times this account's key was RENEWED: the same person with the same rights, so it is not a new sign-in (see {@link signInEpoch}). */
  readonly #renewals = new Map<GitAccountId, number>();
  #signInChanged: (id: GitAccountId, refused: boolean) => void = () => undefined;
  /** The looks that go on while an account stays marked. */
  readonly #again: MarkedAgain;
  /** Accounts whose lone 401 is being looked at a second time (see {@link #noteStatus}), each with its look (which never rejects). */
  readonly #confirming = new Map<GitAccountId, Promise<void>>();

  constructor(
    private readonly book: AccountBook,
    private readonly http: GithubHttp,
    private readonly spawn: Pick<SpawnPort, 'runBytes'>,
    private readonly scratch: ScratchPort,
    /** Tells the rest of the daemon an account is gone, once its token and record are. */
    private readonly removed: (id: GitAccountId) => unknown,
    /**
     * Runs once an account is on its way out, before its token goes: stops its agents and signers, drops every private key, and
     * deletes project registrations with the token, and answers titles still waiting for deletion in their durable records.
     */
    private readonly beforeForget: (id: GitAccountId) => Promise<readonly string[]>,
    /** The identity-bound `gh`, its verifier and fixed child PATH (`gh-locator.ts`), or a refusal. */
    private readonly ghProgram: () => Promise<GhLaunch>,
    private readonly exclusive: <T>(id: GitAccountId, work: () => Promise<T>) => Promise<T>,
    /** The rules a FERRET's `gh` is judged by, read from the config file in effect at each call (never cached, never from a request). */
    private readonly rules: () => GhRules,
    /** The passes of commands the person said yes to. A service that shares them with nobody lets none through. */
    private readonly passes: AskPasses = new AskPasses(),
    /** The kernel clock's `after`: with it a marked account is asked again over time; without it (a unit's service) only at once. */
    after?: (ms: number, fn: () => void) => () => void,
    /** Renews a key that ends (an OAuth app's 8-hour keys); without it (a unit's service) the key stored is the key used. */
    private readonly renewal?: TokenRenewal,
  ) {
    this.renewal?.watch(id => this.#renewals.set(id, (this.#renewals.get(id) ?? 0) + 1));
    this.#again = new MarkedAgain({
      after: after ?? (() => () => undefined),
      look: id => this.lookAgain(id),
      stillMarked: id => this.isMarked(id),
    });
  }

  async list(): Promise<readonly GitAccountListed[]> {
    return await Promise.all(
      (await this.book.list()).map(async (account): Promise<GitAccountListed> => {
        if (this.#refused.has(account.id) || account.signedOut !== undefined)
          return { ...account, needsReconnect: true as const };
        return (await this.renewal?.renewsItself(account.id)) === true
          ? { ...account, renewsItself: true as const }
          : account;
      }),
    );
  }

  /** Hears EVERY 401 and every good answer for the account's current token, so a notice that failed is tried again. */
  watchSignIn(heard: (id: GitAccountId, refused: boolean) => void): void {
    this.#signInChanged = heard;
  }

  /** At start: the accounts recorded as signed out are still refused until GitHub says otherwise. */
  async restore(): Promise<void> {
    for (const account of await this.book.list()) {
      if (account.signedOut === undefined) continue;
      this.#refused.add(account.id);
      this.#again.marked(account.id, true);
      // One look at GitHub for each recorded sign-out: with no project linked to the account nobody else would ask, and a wrong mark would stay for good.
      this.#look(account.id, this.#epochOf(account.id));
    }
  }

  /** Tells the rest of the daemon, and starts or ends the looks that go on while the account stays marked. */
  #told(id: GitAccountId, refused: boolean): void {
    this.#again.marked(id, refused);
    this.#signInChanged(id, refused);
  }

  /** A new token or sign-in was stored for this account: forget that GitHub refused the old one. */
  accepted(id: GitAccountId): void {
    this.#newEpoch(id);
    this.#refused.delete(id);
    this.#told(id, false);
  }

  /**
   * How many times this account was signed in again or removed: a held read is only good for the count it began under. A RENEWAL of the key is
   * not counted here (a read that began under the old key is as good under the renewed one).
   */
  signInEpoch(id: GitAccountId): number {
    return this.#epochs.get(id) ?? 0;
  }

  /** Where the key stands for a request that starts: it moves with a new sign-in, a removal AND a renewal (a 401 of an old key says nothing of the new one). */
  #epochOf(id: GitAccountId): number {
    return this.signInEpoch(id) + (this.#renewals.get(id) ?? 0);
  }

  #newEpoch(id: GitAccountId): void {
    this.#epochs.set(id, this.signInEpoch(id) + 1);
  }

  /**
   * Only a 401 from `api.github.com` is a refusal of the credential, and only a good answer takes it back. `epoch` is
   * the token's count when the request began: a delayed answer for a token since replaced or removed says nothing now.
   */
  #noteStatus(id: GitAccountId, status: number, epoch: number): void {
    if (epoch !== this.#epochOf(id)) return;
    if (status === 401) {
      // A lone 401 can be a blip (a proxy, a key that was not yet known): GitHub is asked ONCE more, about the same token, before
      // anybody is told the account is signed out. Several 401s while that look is out share it.
      // An account already known as refused is told again at once, as before (a notice that failed to write is retried by it).
      if (this.#refused.has(id)) {
        this.#told(id, true);
        return;
      }
      this.#look(id, epoch);
    } else if (status < 400) {
      this.#refused.delete(id);
      this.#told(id, false);
    }
  }

  /** One look at a time per account; a 401 heard while it is out is part of it. */
  #look(id: GitAccountId, epoch: number): void {
    if (this.#confirming.has(id)) return;
    this.#confirming.set(
      id,
      this.#confirmRefusal(id, epoch).finally(() => this.#confirming.delete(id)),
    );
  }

  /** Whether GitHub is still thought to refuse this account (the mark that the looks in {@link MarkedAgain} wait to take away). */
  isMarked(id: GitAccountId): boolean {
    return this.#refused.has(id);
  }

  /** One more look at an account that is still marked: the same second look a 401 gets, shared with any that is already out. */
  lookAgain(id: GitAccountId): void {
    if (this.#refused.has(id)) this.#look(id, this.#epochOf(id));
  }

  #markRefused(id: GitAccountId): void {
    this.#refused.add(id);
    this.#told(id, true);
  }

  /** Resolves once every second look now out has ended (what a caller needs before it reads what was heard). */
  async settled(): Promise<void> {
    await Promise.all([...this.#confirming.values()]);
  }

  /** The second look at a 401: `GET /user` with the token as it is now. Only a second 401 signs the account out; a good answer closes it; anything else says nothing. */
  async #confirmRefusal(id: GitAccountId, epochSeen: number): Promise<void> {
    let epoch = epochSeen;
    try {
      const token = await this.book.token(id);
      if (token === undefined || epoch !== this.#epochOf(id)) return;
      const url = forgeFor(providerOfId(id)).userUrl;
      // The key as it is, first: a lone 401 must not end the old key under every command that runs (a renewal does).
      const again = await this.http.request({ method: 'GET', url, bearer: token });
      if (epoch !== this.#epochOf(id)) return;
      if (again.status < 400) {
        this.#refused.delete(id);
        this.#told(id, false);
        return;
      }
      if (again.status !== 401) return;
      // Refused twice. A key with a renewal key is renewed ONCE and GitHub is asked with the new key.
      const renewed =
        this.renewal === undefined ? ({ kind: 'none' } as const) : await this.renewal.renew(id, providerOfId(id));
      // No answer says nothing (nobody knows whether the pair was used). A renewal key GitHub refuses ends the sign-in at once; an ANSWER that
      // is another error (a client id changed, an app deleted) leaves the second 401 standing: the key itself is what ended.
      if (renewed.kind === 'unreachable') return;
      // A renewal of our own moves the epoch itself: the look with the new key below must still run (a marked account then loses its mark in this look).
      if (renewed.kind !== 'renewed' && epoch !== this.#epochOf(id)) return;
      if (renewed.kind !== 'renewed') {
        this.#markRefused(id);
        return;
      }
      epoch = this.#epochOf(id);
      const renewedLook = await this.http.request({ method: 'GET', url, bearer: renewed.access });
      if (epoch !== this.#epochOf(id)) return;
      if (renewedLook.status === 401) this.#markRefused(id);
      else if (renewedLook.status < 400) {
        this.#refused.delete(id);
        this.#told(id, false);
      }
    } catch {
      // The second look failed (no answer, an unreadable store): nothing is said of the sign-in; the next 401 asks again.
    }
  }

  find(id: GitAccountId): Promise<GitAccount | undefined> {
    return this.book.find(id);
  }

  recordKeys(id: GitAccountId, keys: GitAccountKeys): Promise<void> {
    return this.book.recordKeys(id, keys);
  }

  async api(id: GitAccountId, call: GitApiCall): Promise<GitApiAnswer> {
    const at = call.path.search(/[?#]/u);
    const path = at < 0 ? call.path : call.path.slice(0, at);
    const query = at < 0 ? '' : call.path.slice(at);
    const forge = forgeFor((await this.#accountOf(id)).provider);
    const rules: readonly RegExp[] = forge.apiRules[call.method] ?? [];
    const plain = !path.includes('..') && !path.includes('//');
    if (!plain || !rules.some(pattern => pattern.test(path)) || (query !== '' && !forge.apiQuery.test(query)))
      throw new ApiError(403, 'that GitHub API call is not one Git accounts makes', GIT_ACCOUNT_CODES.invalidRequest);
    // No merge, queued or not, goes through the generic seam: a merge is `mergePull`, the one PUT, and nothing else.
    const decoded = (() => {
      try {
        return decodeURIComponent(path);
      } catch {
        return path;
      }
    })();
    if (
      call.method !== 'GET' &&
      (mergeShaped(decoded.replace(/^\//u, '')) ||
        (path === '/graphql' && mergeMutation(JSON.stringify(call.body ?? ''))))
    )
      throw new ApiError(403, 'that GitHub API call is not one Git accounts makes', GIT_ACCOUNT_CODES.invalidRequest);
    if (call.body !== undefined && JSON.stringify(call.body).length > MAX_BODY_BYTES)
      throw new ApiError(413, 'that request body is too large', GIT_ACCOUNT_CODES.invalidRequest);
    await this.#fresh(id).catch(() => undefined);
    const epoch = this.#epochOf(id);
    const token = await this.#tokenOf(id);
    const ask = (bearer: string, at: number) =>
      this.http.request({
        method: call.method,
        url: `${forge.apiBase}${path}${query}`,
        bearer,
        onApiStatus: status => this.#noteStatus(id, status, at),
        ...(call.ifNoneMatch === undefined ? {} : { ifNoneMatch: call.ifNoneMatch }),
        ...(call.body === undefined ? {} : { json: call.body }),
      });
    let response = await ask(token, epoch);
    // A key GitHub ended before its time: a 401 is a request that did nothing, so it waits for the renewal and asks once more with the new key.
    if (response.status === 401) {
      const renewed = await this.#renewedAfter401(id, token);
      if (renewed !== undefined) response = await ask(renewed, this.#epochOf(id));
    }
    return { status: response.status, body: response.body, headers: response.headers };
  }

  /**
   * The key after a 401 on `refused`, when it is another one. This asks for no renewal itself: the 401 has already started the second look
   * ({@link #noteStatus}), which asks GitHub about the key as it is and renews only when that is refused too. This waits for THAT look and reads the stored key.
   */
  async #renewedAfter401(id: GitAccountId, refused: string): Promise<string | undefined> {
    if (this.renewal === undefined) return undefined;
    try {
      await this.#confirming.get(id);
      const credential = await this.book.credential(id);
      return credential !== undefined && credential.access !== refused ? credential.access : undefined;
    } catch {
      return undefined;
    }
  }

  /** A job's log (see `GitAccountsApi.jobLog`): the token reaches `api.github.com` only, never the blob host. */
  async jobLog(id: GitAccountId, job: GitJobRef, options?: { readonly maxBytes?: number }): Promise<GitJobLog> {
    const plain = /^[A-Za-z0-9._-]{1,100}$/u;
    if (
      !plain.test(job.owner) ||
      !plain.test(job.repo) ||
      job.owner === '..' ||
      job.repo === '..' ||
      !Number.isSafeInteger(job.jobId) ||
      job.jobId < 1
    )
      throw new ApiError(403, 'that is not a job log Git accounts reads', GIT_ACCOUNT_CODES.invalidRequest);
    const asked = options?.maxBytes ?? GIT_JOB_LOG_DEFAULT_BYTES;
    const maxBytes = Math.min(
      Math.max(Math.floor(Number.isFinite(asked) ? asked : GIT_JOB_LOG_DEFAULT_BYTES), 1024),
      GIT_JOB_LOG_MAX_BYTES,
    );
    await this.#fresh(id).catch(() => undefined);
    const epoch = this.#epochOf(id);
    const token = await this.#tokenOf(id);
    const answer = await this.http.logText({
      url: `https://api.github.com/repos/${job.owner}/${job.repo}/actions/jobs/${job.jobId}/logs`,
      bearer: token,
      maxBytes,
      // Only what `api.github.com` answered counts (its 401 is a refusal, its 302 a good answer), and it counts the moment it
      // arrives: the blob host's status never does, and a slow or failing download can neither erase a newer sign-out
      // nor keep a recovery from being noticed.
      onApiStatus: status => this.#noteStatus(id, status, epoch),
    });
    if (answer.status === 200 && answer.log !== undefined) return answer.log;
    if (answer.status === 404 || answer.status === 410)
      throw new ApiError(
        404,
        'GitHub has no log for that job (it may have expired)',
        GIT_ACCOUNT_CODES.providerRefused,
      );
    if (answer.status === 401 || answer.status === 403)
      throw new ApiError(403, 'GitHub would not show that log to this account', GIT_ACCOUNT_CODES.providerRefused);
    throw new ApiError(502, 'GitHub could not give that log', GIT_ACCOUNT_CODES.providerRefused);
  }

  /** One picture at one commit (see `GitAccountsApi.picture`): the address is built here, and only a picture leaves. */
  async picture(id: GitAccountId, file: GitFileRef): Promise<GitPicture> {
    const plain = /^[A-Za-z0-9._-]{1,100}$/u;
    const dots = (part: string): boolean => part === '' || part === '.' || part === '..';
    const parts = file.path.split('/');
    if (
      !plain.test(file.owner) ||
      !plain.test(file.repo) ||
      dots(file.owner) ||
      dots(file.repo) ||
      file.path.length > 4096 ||
      parts.some(dots) ||
      !file.path.isWellFormed() ||
      !/^[0-9a-f]{40,64}$/u.test(file.commit)
    )
      throw new ApiError(403, 'that is not a file Git accounts reads', GIT_ACCOUNT_CODES.invalidRequest);
    const forge = forgeFor((await this.#accountOf(id)).provider);
    await this.#fresh(id).catch(() => undefined);
    const epoch = this.#epochOf(id);
    const token = await this.#tokenOf(id);
    const answer = await this.http.fileBytes({
      url: `${forge.apiBase}/repos/${file.owner}/${file.repo}/contents/${parts.map(encodeURIComponent).join('/')}?ref=${file.commit}`,
      bearer: token,
      maxBytes: MAX_PICTURE_BYTES,
      onApiStatus: status => this.#noteStatus(id, status, epoch),
    });
    if (answer.status === 200) {
      if (answer.bytes === undefined) return { kind: 'too_large' };
      const read = readPicture(answer.bytes);
      return read.kind === 'picture' ? { ...read, bytes: answer.bytes } : read;
    }
    if (answer.status === 404) return { kind: 'absent' };
    if (answer.status === 401 || answer.status === 403)
      throw new ApiError(403, 'GitHub would not show that file to this account', GIT_ACCOUNT_CODES.providerRefused);
    throw new ApiError(502, 'GitHub could not give that file', GIT_ACCOUNT_CODES.providerRefused);
  }

  /** The one PUT there is: a pull request's merge. Owner, name and sha are checked here, so no other path can be built. */
  async mergePull(id: GitAccountId, merge: GitPullMerge): Promise<GitApiAnswer> {
    const forge = forgeFor((await this.#accountOf(id)).provider);
    const named = /^[A-Za-z0-9._-]{1,100}$/u;
    if (
      !named.test(merge.owner) ||
      !named.test(merge.name) ||
      merge.owner === '.' ||
      merge.owner === '..' ||
      merge.name === '.' ||
      merge.name === '..' ||
      !Number.isSafeInteger(merge.number) ||
      merge.number < 1 ||
      !/^[0-9a-f]{7,64}$/u.test(merge.sha) ||
      !MergeMethodSchema.safeParse(merge.method).success
    )
      throw new ApiError(403, 'that is not a merge Git accounts makes', GIT_ACCOUNT_CODES.invalidRequest);
    await this.#fresh(id).catch(() => undefined);
    const epoch = this.#epochOf(id);
    const token = await this.#tokenOf(id);
    const response = await this.http.request({
      method: 'PUT',
      url: `${forge.apiBase}/repos/${merge.owner}/${merge.name}/pulls/${merge.number}/merge`,
      bearer: token,
      onApiStatus: status => this.#noteStatus(id, status, epoch),
      json: { merge_method: merge.method, sha: merge.sha },
    });
    return { status: response.status, body: response.body, headers: response.headers };
  }

  /** The one GraphQL write there is: joining a merge queue. The mutation text is fixed here; only the id and the head vary. */
  async enqueuePull(id: GitAccountId, enqueue: GitPullEnqueue): Promise<GitApiAnswer> {
    const forge = forgeFor((await this.#accountOf(id)).provider);
    if (!/^[A-Za-z0-9_=-]{4,100}$/u.test(enqueue.pullRequestId) || !/^[0-9a-f]{7,64}$/u.test(enqueue.sha))
      throw new ApiError(403, 'that is not a queue join Git accounts makes', GIT_ACCOUNT_CODES.invalidRequest);
    await this.#fresh(id).catch(() => undefined);
    const epoch = this.#epochOf(id);
    const token = await this.#tokenOf(id);
    const response = await this.http.request({
      method: 'POST',
      url: `${forge.apiBase}/graphql`,
      bearer: token,
      onApiStatus: status => this.#noteStatus(id, status, epoch),
      json: { query: ENQUEUE_MUTATION, variables: { id: enqueue.pullRequestId, sha: enqueue.sha } },
    });
    return { status: response.status, body: response.body, headers: response.headers };
  }

  /**
   * `gh` as the account. The token goes into that one child's environment and nowhere else (`sealed`: none of the
   * host's own variables ride along). What that child can be asked to do is narrowed three ways: the argv must pass the
   * allow-list (`checkGhArgs`); it runs in an empty private folder that is also its HOME and `GH_CONFIG_DIR` (no
   * host aliases, extensions or config); and nothing interactive can start (no prompt, pager, editor or browser). Both
   * streams come back with the token, and anything shaped like a GitHub token, masked, and each is read only up to
   * `MAX_GH_OUTPUT_BYTES` (a reader that stops there, so a huge log never sits in this daemon's memory): a stream that
   * was cut ends with `[output cut]` and loses any tail that could be the start of a token.
   */
  async run(id: GitAccountId, spec: GitRunSpec): Promise<GitRunResult> {
    // The key is made fresh FIRST: a renewal at the start of this very command is not a renewal "meanwhile".
    await this.#fresh(id).catch(() => undefined);
    const epoch = this.#epochOf(id);
    const result = await this.#run(id, spec);
    if (result.exitCode === 0 || !GH_REFUSED_SIGN_IN.test(result.stderr)) return result;
    // The key was renewed while this command ran: GitHub ended the old one under it. That is nobody's sign-out, and the command may have done part of its work.
    if (epoch !== this.#epochOf(id))
      return {
        ...result,
        stderr:
          'The sign-in was renewed while this command ran, so GitHub stopped it. It may have done part of its work: check, then run it again if needed.\n',
      };
    // `gh` met a 401 for this account's token: it counts as any 401 does (a second look before the mark).
    this.#noteStatus(id, 401, epoch);
    return result;
  }

  /** Local documentation needs neither an account nor a token. */
  async help(args: readonly string[]): Promise<GitRunResult> {
    if (ghHelpArgs(args) === undefined)
      throw new ApiError(403, 'Only gh help or --version runs without an account.', GIT_ACCOUNT_CODES.invalidRequest);
    return this.#run(undefined, { program: 'gh', args, forFerret: false });
  }

  /** The rules in effect now for a ferret, the start values for the person's own `fy gh`; each with the rows a yes opened for this one run. */
  #rulesFor(spec: GitRunSpec, asked: readonly GhRow[]): GhRules {
    return spec.forFerret ? rulesOnceAsked(this.rules(), asked) : rulesLetThrough(asked);
  }

  async #run(id: GitAccountId | undefined, spec: GitRunSpec): Promise<GitRunResult> {
    if (spec.program !== 'gh')
      throw new ApiError(403, 'only gh runs with an account', GIT_ACCOUNT_CODES.invalidRequest);
    const help = ghHelpArgs(spec.args);
    const { argv, filter } = splitGhFormat(help ?? spec.args);
    if (help === undefined)
      checkGhArgs(argv, this.#rulesFor(spec, this.passes.rowsOf(spec.pass, id, spec.args)), spec.forFerret);
    // Which program runs is settled BEFORE the token is read: a `gh` that cannot be trusted never sees one.
    const launch = await this.ghProgram();
    const { program, path, verify } = launch;
    const formatter = filter === undefined ? undefined : await launch.formatter();
    const token = help !== undefined || id === undefined ? undefined : await this.#tokenOf(id);
    const timeout = milliseconds(Math.min(Math.max(spec.timeoutMs ?? 60_000, 1_000), 300_000));
    const folder = await this.scratch.open();
    try {
      // `GIT_CEILING_DIRECTORIES` is a colon-separated list and has no way to escape a `:`: a scratch parent holding one
      // would be cut in two and the fence lost. Refuse BEFORE a child that holds the token is started.
      const ceiling = folder.path.slice(0, folder.path.lastIndexOf('/')) || '/';
      if (ceiling.includes(':'))
        throw new ApiError(
          503,
          "gh cannot run here: the daemon's scratch folder is under a path with a ':' in it; set TMPDIR to one without",
          GIT_ACCOUNT_CODES.scratchUnusable,
        );
      await folder.makeDirectory('home');
      await folder.makeDirectory('home/config');
      await folder.writeFile('refuse', '#!/bin/sh\nexit 1\n', 0o700);
      const home = `${folder.path}/home`;
      const refuse = `${folder.path}/refuse`;
      const env: Record<string, string> = {
        // Fixed system folders, independent of the daemon's or pane's search path.
        PATH: path,
        ...(token === undefined ? {} : { GH_TOKEN: token }),
        GH_HOST: 'github.com',
        GH_CONFIG_DIR: `${home}/config`,
        HOME: home,
        XDG_CONFIG_HOME: `${home}/config`,
        XDG_DATA_HOME: `${home}/data`,
        XDG_STATE_HOME: `${home}/state`,
        XDG_CACHE_HOME: `${home}/cache`,
        GH_PROMPT_DISABLED: '1',
        GH_PAGER: 'cat',
        PAGER: 'cat',
        GIT_PAGER: 'cat',
        GH_EDITOR: refuse,
        GIT_EDITOR: refuse,
        EDITOR: refuse,
        VISUAL: refuse,
        GIT_ASKPASS: refuse,
        SSH_ASKPASS: refuse,
        BROWSER: refuse,
        GH_BROWSER: refuse,
        GH_NO_UPDATE_NOTIFIER: '1',
        GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
        // No usage numbers to GitHub, and so no process of gh's own that goes on after the run. It wins over DO_NOT_TRACK and gh's config.
        GH_TELEMETRY: 'false',
        GH_SPINNER_DISABLED: '1',
        GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_NOSYSTEM: '1',
        // `git` (a `pr merge --delete-branch` may start one) looks upward for a repository: stop at this scratch
        // folder, so a `.git` in a parent folder is never found.
        GIT_CEILING_DIRECTORIES: ceiling,
        NO_COLOR: '1',
      };
      if (!(await verify()))
        throw new ApiError(
          403,
          'GitHub client unavailable: gh or git changed since selection.',
          GIT_ACCOUNT_CODES.invalidRequest,
        );
      // The last look before the send: the run may have waited (a lock, the scratch folder, the program check) while the person changed a row.
      // A yes is used up here, whatever comes of the send.
      if (help === undefined)
        checkGhArgs(argv, this.#rulesFor(spec, this.passes.spend(spec.pass, id, spec.args)), spec.forFerret);
      const result = await this.spawn.runBytes(program, [...argv], {
        env,
        sealed: true,
        timeout,
        cwd: folder.path,
        maxStdoutBytes: MAX_GH_OUTPUT_BYTES,
        maxStderrBytes: MAX_GH_OUTPUT_BYTES,
      });
      const scrub = (text: string, cut: boolean) => (cut ? scrubCut(text, token ?? '') : scrubToken(text, token ?? ''));
      if (result.exitCode === 0 && result.stdoutTruncated && filter !== undefined)
        throw new ApiError(
          403,
          'GitHub JSON output is too large to filter: narrow the request and try again.',
          GIT_ACCOUNT_CODES.invalidRequest,
        );
      if (result.exitCode === 0 && !result.stdoutTruncated && formatter !== undefined && filter !== undefined) {
        if (!(await formatter.verify()))
          throw new ApiError(
            403,
            'GitHub formatter unavailable: formatter changed since selection.',
            GIT_ACCOUNT_CODES.invalidRequest,
          );
        // A separate empty cwd and explicit library path close both formatters' default module search paths.
        const evaluator = await this.scratch.open();
        try {
          const formatted = await this.spawn.runBytes(formatter.program, ['-L', evaluator.path, '-r', '--', filter], {
            env: {},
            inheritEnv: false,
            stdin: scrub(new TextDecoder().decode(result.stdout), false),
            cwd: evaluator.path,
            timeout,
            maxStdoutBytes: MAX_GH_OUTPUT_BYTES,
            maxStderrBytes: MAX_GH_OUTPUT_BYTES,
          });
          const joined =
            scrub(result.stderr, result.stderrTruncated) + scrub(formatted.stderr, formatted.stderrTruncated);
          const stderrBytes = new TextEncoder().encode(joined);
          // Reserve the cut note and drop an incomplete UTF-8 character or token at the new boundary.
          const stderr =
            stderrBytes.byteLength > MAX_GH_OUTPUT_BYTES
              ? scrubCut(
                  new TextDecoder().decode(stderrBytes.subarray(0, MAX_GH_OUTPUT_BYTES - scrubCut('', '').length), {
                    stream: true,
                  }),
                  token ?? '',
                )
              : joined;
          return {
            exitCode: formatted.exitCode < 0 ? null : formatted.exitCode,
            stdout: scrub(new TextDecoder().decode(formatted.stdout), formatted.stdoutTruncated),
            stderr,
          };
        } finally {
          await evaluator.close().catch(() => undefined);
        }
      }
      return {
        // `runBytes` answers -1 for a child it had to kill (or one a signal ended): no exit code of its own.
        exitCode: result.exitCode < 0 ? null : result.exitCode,
        stdout: scrub(new TextDecoder().decode(result.stdout), result.stdoutTruncated),
        stderr: scrub(result.stderr, result.stderrTruncated),
      };
    } finally {
      await folder.close().catch(() => undefined);
    }
  }

  /**
   * Deletes the keys this machine registered (through the API, with the account's own token), then the sealed token,
   * then the record. A key GitHub will not delete is named in the answer for the person to remove there; it does not
   * keep the account connected. Revoking the app's grant needs the client secret we deliberately do not have.
   */
  remove(id: GitAccountId): Promise<GitAccountRemoved> {
    return this.exclusive(id, () => this.#removeLocked(id));
  }

  async #removeLocked(id: GitAccountId): Promise<GitAccountRemoved> {
    // Storage reads can fail too: first close every local capability, independently of metadata/token availability.
    const projectKeys = await this.beforeForget(id);
    const account = await this.book.find(id);
    if (account === undefined) {
      // A token with no record (a connect whose record never landed) must still be removable, or it is stranded.
      if ((await this.book.token(id)) === undefined)
        throw new ApiError(404, 'no such Git account', GIT_ACCOUNT_CODES.unknownAccount);
      await this.book.forget(id);
      await this.removed(id);
      return {
        id,
        removed: true,
        keysLeftOnProvider: fitLeftOnProvider(projectKeys),
        gpgUploadsToCheck: [],
        revokeAt: forgeFor(providerOfId(id)).revokeUrl,
      };
    }
    const left: string[] = [...projectKeys];
    this.#newEpoch(id);
    this.#refused.delete(id);
    const gpgUploadsToCheck: string[] = [];
    const forge = forgeFor(account.provider);
    const registered = [{ key: account.keys.signing, base: forge.keyPaths.gpg }];
    // Stop local signing before remote I/O. The lock keeps the snapshot and the capability consistent with creates.
    const token = await this.#fresh(id);
    for (const { key, base } of registered) {
      if (key === undefined) continue;
      if (key.hostKeyId === undefined) {
        if (key.registrationPending === true && key.openpgpFingerprint !== undefined)
          gpgUploadsToCheck.push(key.openpgpFingerprint);
        continue;
      }
      if (token === undefined) {
        left.push(key.title);
        continue;
      }
      try {
        const answer = await this.http.request({
          method: 'DELETE',
          url: `${forge.apiBase}${base}/${key.hostKeyId}`,
          bearer: token,
        });
        if (answer.status !== 204 && answer.status !== 404) left.push(key.title);
      } catch {
        left.push(key.title);
      }
    }
    await this.book.forget(id);
    await this.removed(id);
    return {
      id,
      removed: true,
      keysLeftOnProvider: fitLeftOnProvider(left),
      gpgUploadsToCheck,
      // A token has no revoke call Ferretry may make (and the OAuth app one is not it): point at the token list.
      revokeAt: account.connectedBy === 'token' ? GITHUB_TOKENS_URL : forge.revokeUrl,
      ...(account.connectedBy === undefined ? {} : { connectedBy: account.connectedBy }),
    };
  }

  async #accountOf(id: GitAccountId): Promise<GitAccount> {
    const account = await this.book.find(id);
    if (account === undefined) throw new ApiError(404, 'no such Git account', GIT_ACCOUNT_CODES.unknownAccount);
    return account;
  }

  /** The key to use now: renewed first when it ends soon (one renewal at a time for each account, written before it is given out). */
  async #fresh(id: GitAccountId): Promise<string | undefined> {
    return this.renewal === undefined ? await this.book.token(id) : await this.renewal.fresh(id, providerOfId(id));
  }

  async #tokenOf(id: GitAccountId): Promise<string> {
    await this.#accountOf(id);
    const token = await this.#fresh(id);
    if (token === undefined)
      throw new ApiError(
        409,
        'this Git account has no token on this machine; connect it again',
        GIT_ACCOUNT_CODES.unknownAccount,
      );
    return token;
  }
}
