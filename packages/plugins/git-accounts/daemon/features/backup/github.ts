/**
 * The backup's whole use of GitHub, over the account's own API seam (`api`): look at the repository, make it (private),
 * read its files, and write one commit with the Git Data API (blobs → tree → commit → ref). The token never appears here:
 * `api` places it on the request and only the answer comes back.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { BACKUP_MARKER_PATH, BACKUP_REPO_NAME, type GitApiAnswer, type GitApiCall } from '../../../contract/index.ts';

export type BackupApi = (call: GitApiCall) => Promise<GitApiAnswer>;

/** GitHub asked Ferretry to wait (a limit, a 429, a secondary limit). Nothing was lost; try again later. */
export class BackupWait extends Error {}
/** A run that could not finish, with the one plain sentence a screen shows. */
export class BackupFailure extends Error {}

const RepoSchema = z.object({ private: z.boolean(), default_branch: z.string().min(1).max(250) });
const RefSchema = z.object({ object: z.object({ sha: z.string().regex(/^[0-9a-f]{40}$/u) }) });
const CommitSchema = z.object({ tree: z.object({ sha: z.string().regex(/^[0-9a-f]{40}$/u) }) });
const ShaSchema = z.object({ sha: z.string().regex(/^[0-9a-f]{40}$/u) });
const TreeSchema = z.object({
  truncated: z.boolean().optional(),
  tree: z.array(z.object({ path: z.string(), type: z.string(), sha: z.string().regex(/^[0-9a-f]{40}$/u) })),
});
const BlobSchema = z.object({ content: z.string(), encoding: z.string() });

export interface RepoFacts {
  readonly private: boolean;
  readonly branch: string;
}

/** Git's own blob id of a text: what a tree entry's `sha` is, so an unchanged file is known without fetching it. */
export const blobSha = (text: string): string => {
  const bytes = Buffer.from(text, 'utf8');
  return createHash('sha1')
    .update(`blob ${String(bytes.length)}\0`)
    .update(bytes)
    .digest('hex');
};

/** A file of the repository at a commit: its path and Git blob id. */
export interface TreeFile {
  readonly path: string;
  readonly sha: string;
}

export type Creation =
  | { readonly kind: 'made'; readonly repo: RepoFacts }
  /** GitHub would not (a policy, a missing right, a name taken another way): the backup stays off. */
  | { readonly kind: 'refused' };

const enc = encodeURIComponent;

export class BackupGithub {
  /** Conditional reads: the last answer of a path, with its ETag, so an unchanged resource is a free 304. */
  readonly #cache = new Map<string, { etag: string; body: unknown }>();

  constructor(private readonly api: BackupApi) {}

  /** A GET that spends no rate budget when nothing changed. Throws {@link BackupWait} when GitHub asks to wait. */
  async #get(path: string): Promise<{ status: number; body: unknown }> {
    const known = this.#cache.get(path);
    const answer = await this.api({ method: 'GET', path, ...(known === undefined ? {} : { ifNoneMatch: known.etag }) });
    this.#checkLimit(answer);
    if (answer.status === 304 && known !== undefined) return { status: 200, body: known.body };
    if (answer.status === 200 && answer.headers.etag !== undefined)
      this.#cache.set(path, { etag: answer.headers.etag, body: answer.body });
    return { status: answer.status, body: answer.body };
  }

  #checkLimit(answer: GitApiAnswer): void {
    const limited =
      answer.status === 429 ||
      answer.headers.retryAfter !== undefined ||
      ((answer.status === 403 || answer.status === 503) && answer.headers.rateLimitRemaining === '0');
    if (limited) throw new BackupWait('GitHub asked to wait');
  }

  #parse<T>(schema: z.ZodType<T>, body: unknown, what: string): T {
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new BackupFailure(`GitHub's answer about ${what} was not what Ferretry expected.`);
    return parsed.data;
  }

  /** The repository, or `undefined` when there is none (or this account cannot see one). */
  async repo(owner: string): Promise<RepoFacts | undefined> {
    const answer = await this.#get(`/repos/${enc(owner)}/${BACKUP_REPO_NAME}`);
    if (answer.status === 404) return undefined;
    if (answer.status !== 200) throw new BackupFailure('GitHub would not show the backup repository.');
    const facts = this.#parse(RepoSchema, answer.body, 'the backup repository');
    return { private: facts.private, branch: facts.default_branch };
  }

  /** Makes `<owner>/ferretry-backup`, private, with a first commit. `user` is the account's own login. */
  async create(owner: string, kind: 'user' | 'org'): Promise<Creation> {
    const answer = await this.api({
      method: 'POST',
      path: kind === 'user' ? '/user/repos' : `/orgs/${enc(owner)}/repos`,
      body: {
        name: BACKUP_REPO_NAME,
        private: true,
        auto_init: true,
        description: 'Ferretry project settings backup. No secrets.',
      },
    });
    this.#checkLimit(answer);
    // Only a policy refusal means "this account may not make one"; a server error or an expired token is tried again later.
    if (answer.status === 403 || answer.status === 422) return { kind: 'refused' };
    if (answer.status !== 201)
      throw new BackupFailure('GitHub would not make the backup repository right now. Ferretry will try again.');
    const facts = this.#parse(RepoSchema, answer.body, 'the new backup repository');
    // Whatever GitHub did, a repository that is not private is never written to.
    return facts.private
      ? { kind: 'made', repo: { private: true, branch: facts.default_branch } }
      : { kind: 'refused' };
  }

  /** Whether the repository holds our marker file. */
  async hasMarker(owner: string, branch: string): Promise<boolean> {
    const answer = await this.#get(
      `/repos/${enc(owner)}/${BACKUP_REPO_NAME}/contents/${BACKUP_MARKER_PATH}?ref=${enc(branch)}`,
    );
    return answer.status === 200;
  }

  async #head(owner: string, branch: string): Promise<string> {
    const answer = await this.#get(`/repos/${enc(owner)}/${BACKUP_REPO_NAME}/git/ref/heads/${enc(branch)}`);
    if (answer.status !== 200) throw new BackupFailure('GitHub would not show the backup repository’s latest commit.');
    return this.#parse(RefSchema, answer.body, 'the latest commit').object.sha;
  }

  /** The head commit and every file in it. */
  async files(owner: string, branch: string): Promise<{ head: string; files: readonly TreeFile[] }> {
    const head = await this.#head(owner, branch);
    const commit = await this.#get(`/repos/${enc(owner)}/${BACKUP_REPO_NAME}/git/commits/${head}`);
    if (commit.status !== 200) throw new BackupFailure('GitHub would not show the backup repository’s latest commit.');
    const tree = this.#parse(CommitSchema, commit.body, 'the latest commit').tree.sha;
    const listing = await this.#get(`/repos/${enc(owner)}/${BACKUP_REPO_NAME}/git/trees/${tree}?recursive=1`);
    if (listing.status !== 200) throw new BackupFailure('GitHub would not list the backup repository’s files.');
    const parsed = this.#parse(TreeSchema, listing.body, 'the backup repository’s files');
    if (parsed.truncated === true)
      throw new BackupFailure('The backup repository holds more files than Ferretry reads.');
    return { head, files: parsed.tree.filter(entry => entry.type === 'blob').map(({ path, sha }) => ({ path, sha })) };
  }

  /** A file's text by its blob id. Never trusted: the caller parses it against a strict schema. */
  async blob(owner: string, sha: string): Promise<string> {
    const answer = await this.#get(`/repos/${enc(owner)}/${BACKUP_REPO_NAME}/git/blobs/${sha}`);
    if (answer.status !== 200) throw new BackupFailure('GitHub would not give a backup file.');
    const blob = this.#parse(BlobSchema, answer.body, 'a backup file');
    if (blob.encoding !== 'base64')
      throw new BackupFailure('GitHub gave a backup file in a form Ferretry does not read.');
    return Buffer.from(blob.content.replace(/\s+/gu, ''), 'base64').toString('utf8');
  }

  /**
   * One commit that sets `write` (path → text) and deletes `remove`, on top of `head`. `stillPrivate` is asked right before
   * the branch moves: a repository that was made public in the meantime is left alone.
   */
  async commit(
    owner: string,
    branch: string,
    head: string,
    write: ReadonlyMap<string, string>,
    remove: readonly string[],
    message: string,
    stillPrivate: () => Promise<boolean>,
  ): Promise<string> {
    const base = `/repos/${enc(owner)}/${BACKUP_REPO_NAME}`;
    const baseCommit = this.#parse(
      CommitSchema,
      (await this.#get(`${base}/git/commits/${head}`)).body,
      'the latest commit',
    );
    const entries: { path: string; mode: '100644'; type: 'blob'; sha: string | null }[] = [];
    for (const [path, text] of write) {
      const made = await this.api({
        method: 'POST',
        path: `${base}/git/blobs`,
        body: { content: text, encoding: 'utf-8' },
      });
      this.#checkLimit(made);
      if (made.status !== 201) throw new BackupFailure('GitHub would not take a backup file.');
      entries.push({ path, mode: '100644', type: 'blob', sha: this.#parse(ShaSchema, made.body, 'a new file').sha });
    }
    for (const path of remove) entries.push({ path, mode: '100644', type: 'blob', sha: null });
    const tree = await this.api({
      method: 'POST',
      path: `${base}/git/trees`,
      body: { base_tree: baseCommit.tree.sha, tree: entries },
    });
    this.#checkLimit(tree);
    if (tree.status !== 201) throw new BackupFailure('GitHub would not build the backup tree.');
    const commit = await this.api({
      method: 'POST',
      path: `${base}/git/commits`,
      body: { message, tree: this.#parse(ShaSchema, tree.body, 'the new tree').sha, parents: [head] },
    });
    this.#checkLimit(commit);
    if (commit.status !== 201) throw new BackupFailure('GitHub would not make the backup commit.');
    const sha = this.#parse(ShaSchema, commit.body, 'the new commit').sha;
    if (!(await stillPrivate())) throw new BackupFailure('private-changed');
    const moved = await this.api({
      method: 'PATCH',
      path: `${base}/git/refs/heads/${enc(branch)}`,
      body: { sha, force: false },
    });
    this.#checkLimit(moved);
    if (moved.status !== 200) throw new BackupFailure('GitHub would not move the backup branch (it may have changed).');
    return sha;
  }

  /** The owners (organisations) this account belongs to. A miss is an empty list, never a failure. */
  async orgs(): Promise<readonly string[]> {
    const answer = await this.#get('/user/orgs?per_page=100');
    if (answer.status !== 200) return [];
    const parsed = z.array(z.object({ login: z.string() })).safeParse(answer.body);
    return parsed.success ? parsed.data.map(org => org.login) : [];
  }
}
