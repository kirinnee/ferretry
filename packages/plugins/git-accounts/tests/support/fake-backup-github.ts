/**
 * A scripted GitHub for the backup: just enough of the repository and Git Data API (`repos`, `contents`, `git/refs`,
 * `git/commits`, `git/trees`, `git/blobs`) to keep a `ferretry-backup` repository, recording every call. ETags are honoured.
 */
import { createHash } from 'node:crypto';
import { blobSha } from '../../daemon/features/backup/github.ts';

export interface Answer {
  readonly status: number;
  readonly body: unknown;
  readonly headers: { etag?: string };
}

interface Commit {
  readonly tree: ReadonlyMap<string, string>;
  readonly parent: string | undefined;
}

export interface FakeRepo {
  private: boolean;
  /** Bumped when the visibility changes, so a conditional read sees it. */
  version: number;
  head: string;
  readonly commits: Map<string, Commit>;
}

const sha1 = (text: string): string => createHash('sha1').update(text).digest('hex');

export class FakeBackupGithub {
  readonly repos = new Map<string, FakeRepo>();
  readonly calls: { method: string; path: string; body: unknown }[] = [];
  /** What making a repository answers per owner: the default is 201. */
  creation = new Map<string, number>();
  userLogin = 'octo-fake';
  /** Runs right before the branch is moved: a test makes the repository public here. */
  beforeRefMoves: (() => void) | undefined;
  #blobs = new Map<string, string>();
  #trees = new Map<string, ReadonlyMap<string, string>>();
  #counter = 0;

  static key = (owner: string): string => owner.toLowerCase();

  /** A repository that was there before Ferretry: `files` is its first commit. */
  seed(owner: string, files: Record<string, string>, options: { private?: boolean } = {}): FakeRepo {
    const tree = new Map(Object.entries(files));
    const head = this.#commit(tree, undefined);
    const repo: FakeRepo = { private: options.private ?? true, version: 1, head, commits: new Map() };
    this.repos.set(FakeBackupGithub.key(owner), repo);
    return repo;
  }

  #commits = new Map<string, Commit>();
  #commit(tree: ReadonlyMap<string, string>, parent: string | undefined): string {
    this.#counter += 1;
    const sha = sha1(`commit ${String(this.#counter)}`);
    this.#commits.set(sha, { tree, parent });
    return sha;
  }

  /** The text of a file at a repository's head. */
  file(owner: string, path: string): string | undefined {
    const repo = this.repos.get(FakeBackupGithub.key(owner));
    return repo === undefined ? undefined : this.#commits.get(repo.head)?.tree.get(path);
  }
  paths(owner: string): string[] {
    const repo = this.repos.get(FakeBackupGithub.key(owner));
    return repo === undefined ? [] : [...(this.#commits.get(repo.head)?.tree.keys() ?? [])].sort();
  }
  commitCount(owner: string): number {
    let count = 0;
    for (
      let at = this.repos.get(FakeBackupGithub.key(owner))?.head;
      at !== undefined;
      at = this.#commits.get(at)?.parent
    )
      count += 1;
    return count;
  }
  writes(): string[] {
    return this.calls.filter(call => call.method !== 'GET').map(call => `${call.method} ${call.path}`);
  }

  handle(method: string, rawPath: string, body?: unknown, ifNoneMatch?: string): Answer {
    this.calls.push({ method, path: rawPath, body });
    const [path = '', query = ''] = rawPath.split('?');
    const json = (status: number, value: unknown, etag?: string): Answer => ({
      status,
      body: value,
      headers: etag === undefined ? {} : { etag },
    });
    if (method === 'POST' && (path === '/user/repos' || /^\/orgs\/[^/]+\/repos$/u.test(path))) {
      const owner = path === '/user/repos' ? '@user' : (path.split('/')[2] as string);
      const status = this.creation.get(owner.toLowerCase()) ?? this.creation.get('*') ?? 201;
      if (status !== 201) return json(status, { message: 'refused' });
      const asked = body as { name: string; private: boolean; auto_init: boolean };
      const tree = new Map([['README.md', '# new\n']]);
      this.repos.set(FakeBackupGithub.key(owner === '@user' ? this.userLogin : owner), {
        private: asked.private,
        version: 1,
        head: this.#commit(tree, undefined),
        commits: new Map(),
      });
      return json(201, { private: asked.private, default_branch: 'main' });
    }
    const match = /^\/repos\/([^/]+)\/ferretry-backup(\/.*)?$/u.exec(path);
    if (match === null) return json(404, { message: 'not found' });
    const repo = this.repos.get(FakeBackupGithub.key(decodeURIComponent(match[1] as string)));
    if (repo === undefined) return json(404, { message: 'not found' });
    const rest = match[2] ?? '';
    const etag = `W/"${String(repo.version)}-${repo.head}"`;
    const head = this.#commits.get(repo.head);
    if (method === 'GET' && rest === '')
      return ifNoneMatch === etag
        ? json(304, undefined, etag)
        : json(200, { private: repo.private, default_branch: 'main' }, etag);
    if (method === 'GET' && rest.startsWith('/contents/'))
      return head?.tree.has(decodeURIComponent(rest.slice('/contents/'.length))) === true
        ? json(200, { type: 'file' })
        : json(404, { message: 'not found' });
    if (method === 'GET' && rest === '/git/ref/heads/main')
      return ifNoneMatch === etag ? json(304, undefined, etag) : json(200, { object: { sha: repo.head } }, etag);
    const commitMatch = /^\/git\/commits\/([0-9a-f]{40})$/u.exec(rest);
    if (method === 'GET' && commitMatch !== null) {
      const commit = this.#commits.get(commitMatch[1] as string);
      if (commit === undefined) return json(404, {});
      const treeSha = sha1(`tree ${commitMatch[1] as string}`);
      this.#trees.set(treeSha, commit.tree);
      return json(200, { tree: { sha: treeSha } });
    }
    const treeMatch = /^\/git\/trees\/([0-9a-f]{40})$/u.exec(rest);
    if (method === 'GET' && treeMatch !== null && query === 'recursive=1') {
      const tree = this.#trees.get(treeMatch[1] as string);
      if (tree === undefined) return json(404, {});
      return json(200, {
        truncated: false,
        tree: [...tree].map(([p, text]) => ({ path: p, type: 'blob', sha: blobSha(text) })),
      });
    }
    const blobMatch = /^\/git\/blobs\/([0-9a-f]{40})$/u.exec(rest);
    if (method === 'GET' && blobMatch !== null) {
      const text = this.#blobs.get(blobMatch[1] as string) ?? this.#allText(blobMatch[1] as string);
      return text === undefined
        ? json(404, {})
        : json(200, { content: Buffer.from(text).toString('base64'), encoding: 'base64' });
    }
    if (method === 'POST' && rest === '/git/blobs') {
      const text = (body as { content: string }).content;
      const sha = blobSha(text);
      this.#blobs.set(sha, text);
      return json(201, { sha });
    }
    if (method === 'POST' && rest === '/git/trees') {
      const asked = body as { base_tree: string; tree: { path: string; sha: string | null }[] };
      const next = new Map(this.#trees.get(asked.base_tree) ?? []);
      for (const entry of asked.tree) {
        if (entry.sha === null) next.delete(entry.path);
        else next.set(entry.path, this.#blobs.get(entry.sha) ?? '');
      }
      const treeSha = sha1(`tree-made ${String(++this.#counter)}`);
      this.#trees.set(treeSha, next);
      return json(201, { sha: treeSha });
    }
    if (method === 'POST' && rest === '/git/commits') {
      const asked = body as { tree: string; parents: string[] };
      const sha = this.#commit(this.#trees.get(asked.tree) ?? new Map(), asked.parents[0]);
      return json(201, { sha });
    }
    if (method === 'PATCH' && rest === '/git/refs/heads/main') {
      this.beforeRefMoves?.();
      repo.head = (body as { sha: string }).sha;
      return json(200, { object: { sha: repo.head } });
    }
    return json(404, { message: 'not found' });
  }

  #allText(sha: string): string | undefined {
    for (const commit of this.#commits.values())
      for (const text of commit.tree.values()) if (blobSha(text) === sha) return text;
    return undefined;
  }
}
