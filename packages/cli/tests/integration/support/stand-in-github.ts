import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A STAND-IN GITHUB OVER HTTP, over ONE real bare repository: what a real `git push` changed there is what it answers. Its pull requests,
 * runs and logs follow from the commits: CI of a commit is red while its `apples.txt` is not in order. Every request nobody
 * planned is a 404 and is kept in {@link StandInGithub.unknown}. Made-up names only.
 */
export const REPO = 'acme/orchard';
export const CI_LOG = 'apples.txt: "pear" must come after "apple"';

interface Pull {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly branch: string;
  readonly createdAt: string;
  mergedAt?: string;
  mergeCommit?: string;
  /** The head it was merged at: the branch may move on. */
  mergedHead?: string;
}

export class StandInGithub {
  readonly pulls: Pull[] = [];
  readonly unknown: string[] = [];
  /** What `gh` was started with, without the token. */
  readonly ghRuns: string[][] = [];
  /** How often the board has read its pull requests. */
  boardLooks = 0;
  readonly #server: ReturnType<typeof Bun.serve>;
  readonly #bare: string;

  /** @param hub the folder that holds `acme/orchard.git`, which is where the stand-in `ssh` sends a push. */
  constructor(readonly hub: string) {
    this.#bare = join(hub, `${REPO}.git`);
    mkdirSync(this.#bare, { recursive: true });
    this.git('init', '-q', '--bare', '-b', 'main');
    this.#server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: async request => await this.#serve(request) });
  }

  get url(): string {
    return `http://127.0.0.1:${String(this.#server.port)}`;
  }

  /** The stand-in `gh` as a program: what it is started with goes to this server, whose answer is what it prints. The token is not looked at. */
  get gh(): string {
    const code = `
      const argv = process.argv.slice(process.argv.indexOf("@@") + 1);
      const answer = await fetch("${this.url}/stand-in/gh", { method: "POST", body: JSON.stringify({ argv }) });
      const { code, out, err } = await answer.json();
      process.stdout.write(out);
      process.stderr.write(err);
      process.exitCode = code;`;
    return `#!/bin/sh\nexec '${process.execPath}' -e '${code}' -- @@ "$@"\n`;
  }

  async stop(): Promise<void> {
    await this.#server.stop(true);
  }

  git(...args: readonly string[]): string {
    const ran = Bun.spawnSync(['git', ...args], { cwd: this.#bare, env: { ...GIT_WHO, PATH: process.env.PATH ?? '' } });
    if (ran.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${ran.stderr.toString()}`);
    return ran.stdout.toString().trim();
  }

  sha(branch: string): string | undefined {
    try {
      return this.git('rev-parse', '--verify', '-q', `refs/heads/${branch}`);
    } catch {
      return undefined;
    }
  }

  #green(sha: string): boolean {
    let apples: string[];
    try {
      apples = this.git('show', `${sha}:apples.txt`).split('\n');
    } catch {
      return true;
    }
    return apples.join() === [...apples].sort().join();
  }

  #at(sha: string): string {
    return new Date(this.git('show', '-s', '--format=%cI', sha)).toISOString().replace('.000', '');
  }

  /** The run of a commit: its number is made of the commit, so a new push is a new run. */
  #run(sha: string, branch: string) {
    const at = this.#at(sha);
    return {
      id: Number.parseInt(sha.slice(0, 7), 16) + 1,
      name: 'ci',
      display_title: 'ci',
      event: 'push',
      head_branch: branch,
      head_sha: sha,
      status: 'completed',
      conclusion: this.#green(sha) ? 'success' : 'failure',
      run_attempt: 1,
      run_started_at: at,
      created_at: at,
      updated_at: at,
      html_url: `https://github.com/${REPO}/actions/runs/1`,
    };
  }

  #branches(): { readonly branch: string; readonly sha: string }[] {
    return this.git('for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads')
      .split('\n')
      .filter(line => line !== '')
      .map(line => ({ branch: line.split(' ')[0] ?? '', sha: line.split(' ')[1] ?? '' }));
  }

  #headOf(pull: Pull): string {
    return pull.mergedHead ?? this.sha(pull.branch) ?? '0'.repeat(40);
  }

  #pull(pull: Pull) {
    return {
      number: pull.number,
      title: pull.title,
      state: pull.mergedAt === undefined ? 'open' : 'closed',
      draft: false,
      merged: pull.mergedAt !== undefined,
      merged_at: pull.mergedAt ?? null,
      mergeable: true,
      mergeable_state: 'clean',
      merge_commit_sha: pull.mergeCommit ?? null,
      html_url: `https://github.com/${REPO}/pull/${String(pull.number)}`,
      user: { login: 'orchard-owner' },
      created_at: pull.createdAt,
      updated_at: pull.mergedAt ?? pull.createdAt,
      head: { sha: this.#headOf(pull), ref: pull.branch, repo: { full_name: REPO, default_branch: 'main' } },
      base: { ref: 'main', sha: this.sha('main'), repo: { full_name: REPO, default_branch: 'main' } },
    };
  }

  /** A pull request as the board's one query reads it. */
  #node(pull: Pull) {
    const head = this.#headOf(pull);
    return {
      number: pull.number,
      url: `https://github.com/${REPO}/pull/${String(pull.number)}`,
      state: pull.mergedAt === undefined ? 'OPEN' : 'MERGED',
      isDraft: false,
      createdAt: pull.createdAt,
      mergedAt: pull.mergedAt ?? null,
      mergeCommit: pull.mergeCommit === undefined ? null : { oid: pull.mergeCommit },
      headRefName: pull.branch,
      baseRefName: 'main',
      headRefOid: head,
      commits: {
        nodes: [{ commit: { oid: head, statusCheckRollup: { state: this.#green(head) ? 'SUCCESS' : 'FAILURE' } } }],
      },
      files: { totalCount: 1, nodes: [{ path: 'apples.txt' }] },
    };
  }

  #graphql(query: string, variables: Readonly<Record<string, string>>) {
    const repository: Record<string, unknown> = { defaultBranchRef: { name: 'main' } };
    for (const [, name, number] of query.matchAll(/(p[0-9]+): pullRequest\(number: ([0-9]+)\)/gu)) {
      const pull = this.pulls.find(each => each.number === Number(number));
      repository[name ?? ''] = pull === undefined ? null : this.#node(pull);
    }
    for (const [, name] of query.matchAll(/(b[0-9]+): pullRequests\(/gu))
      repository[name ?? ''] = {
        nodes: this.pulls.filter(each => each.branch === variables[name ?? '']).map(each => this.#node(each)),
      };
    if (query.includes('releases(')) repository['releases'] = { nodes: [] };
    return { data: { repository } };
  }

  /** Merges as GitHub does with "squash": the changes as one commit on main, only at the head that was named. */
  #merge(pull: Pull, sha: string | undefined): Response {
    const head = this.#headOf(pull);
    if (sha !== undefined && sha !== head)
      return Response.json({ message: 'Head branch was modified' }, { status: 409 });
    const main = this.sha('main') ?? '';
    const commit = this.git('commit-tree', `${head}^{tree}`, '-p', main, '-m', pull.title);
    this.git('update-ref', 'refs/heads/main', commit, main);
    Object.assign(pull, { mergedAt: new Date().toISOString(), mergeCommit: commit, mergedHead: head });
    return Response.json({ merged: true, sha: commit, message: 'Pull Request successfully merged' });
  }

  async #rest(method: string, url: URL, body: unknown): Promise<Response | undefined> {
    const path = url.pathname;
    if (method === 'GET' && path === '/user') return Response.json({ id: 4242, login: 'orchard-owner' });
    if (path === '/user/keys' || path === '/user/ssh_signing_keys')
      return method === 'GET' ? Response.json([]) : Response.json({ id: 77, ...(body as object) }, { status: 201 });
    const rest = path.startsWith(`/repos/${REPO}`) ? path.slice(`/repos/${REPO}`.length) : undefined;
    if (rest === undefined) return undefined;
    const pull = this.pulls.find(each => each.number === Number(/^\/pulls\/([0-9]+)(?:\/|$)/u.exec(rest)?.[1]));
    if (method === 'PUT' && pull !== undefined && rest.endsWith('/merge'))
      return this.#merge(pull, (body as { sha?: string } | undefined)?.sha);
    if (method !== 'GET') return undefined;
    if (rest === '') return Response.json({ full_name: REPO, default_branch: 'main', private: true });
    if (rest === '/pulls') {
      const branch = url.searchParams.get('head')?.split(':')[1];
      const state = url.searchParams.get('state') ?? 'open';
      return Response.json(
        this.pulls
          .filter(each => branch === undefined || each.branch === branch)
          .filter(each => state === 'all' || (each.mergedAt === undefined) === (state === 'open'))
          .map(each => this.#pull(each)),
      );
    }
    if (pull !== undefined) return Response.json(/^\/pulls\/[0-9]+$/u.test(rest) ? this.#pull(pull) : []);
    if (rest === '/actions/runs') {
      const [sha, branch] = [url.searchParams.get('head_sha'), url.searchParams.get('branch')];
      const runs = this.#branches()
        .filter(each => (sha === null || each.sha === sha) && (branch === null || each.branch === branch))
        .map(each => this.#run(each.sha, each.branch));
      return Response.json({ total_count: runs.length, workflow_runs: runs });
    }
    if (rest === '/commits') {
      const sha = this.sha(url.searchParams.get('sha') ?? 'main');
      // As GitHub answers before the first push, and for a branch nobody pushed.
      if (this.#branches().length === 0) return Response.json({ message: 'Git Repository is empty.' }, { status: 409 });
      if (sha === undefined) return Response.json({ message: 'Not Found' }, { status: 404 });
      return Response.json([{ sha, commit: { message: 'x', committer: { date: this.#at(sha) } } }]);
    }
    const commit = /^\/commits\/([0-9a-f]{40})\/(check-runs|status|statuses)$/u.exec(rest);
    if (commit?.[2] === 'check-runs') {
      const { id, status, conclusion, created_at: at } = this.#run(commit[1] ?? '', '');
      const run = {
        id,
        name: 'build',
        status,
        conclusion,
        started_at: at,
        completed_at: at,
        app: { slug: 'github-actions' },
      };
      return Response.json({ total_count: 1, check_runs: [run] });
    }
    if (commit !== null) return Response.json(commit[2] === 'status' ? { state: 'success', statuses: [] } : []);
    const branch = /^\/branches\/([^/]+)$/u.exec(rest)?.[1];
    if (branch !== undefined && this.sha(branch) !== undefined)
      return Response.json({ name: branch, commit: { sha: this.sha(branch) } });
    return undefined;
  }

  /** The few commands of `gh` this road uses. */
  async #gh(argv: readonly string[]): Promise<{ code: number; out: string; err: string }> {
    const flag = (name: string): string | undefined =>
      argv.find(arg => arg.startsWith(`${name}=`))?.slice(name.length + 1) ??
      (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
    const command = argv.slice(0, 2).join(' ');
    const fields = argv.flatMap((arg, at) => (arg === '-f' ? [argv[at + 1] ?? ''] : []));
    const read = Object.fromEntries(fields.map(field => [field.split('=', 1)[0], field.slice(field.indexOf('=') + 1)]));
    if (command === 'api -X') {
      const [method = '', path = ''] = argv.slice(2);
      const answer = await this.#rest(method, new URL(path, `${this.url}/`), read);
      if (answer?.ok === true) return { code: 0, out: await answer.text(), err: '' };
      return { code: 1, out: '', err: `gh: ${String(answer?.status ?? 404)} ${method} ${path}` };
    }
    if (command === 'api graphql') {
      this.boardLooks += 1;
      return { code: 0, out: JSON.stringify(this.#graphql(read['query'] ?? '', read)), err: '' };
    }
    if (command === 'pr create') {
      const branch = flag('--head') ?? '';
      if (this.sha(branch) === undefined) return { code: 1, out: '', err: `no branch ${branch}` };
      const number = 12 + this.pulls.length;
      this.pulls.push({
        number,
        title: flag('--title') ?? '',
        body: flag('--body') ?? '',
        branch,
        createdAt: new Date().toISOString(),
      });
      return { code: 0, out: `https://github.com/${REPO}/pull/${String(number)}\n`, err: '' };
    }
    if (command === 'run list') {
      const branch = flag('--branch') ?? '';
      const sha = this.sha(branch);
      const run = sha === undefined ? undefined : this.#run(sha, branch);
      return {
        code: 0,
        out: run === undefined ? '' : `completed\t${run.conclusion}\tci\t${branch}\t${String(run.id)}\n`,
        err: '',
      };
    }
    if (command === 'run view' && argv.includes('--log-failed'))
      return { code: 0, out: `build\ttest\t${CI_LOG}\n`, err: '' };
    return { code: 1, out: '', err: `the stand-in gh does not know: ${argv.join(' ')}` };
  }

  async #serve(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const text = request.method === 'GET' ? '' : await request.text();
    const body = text === '' ? undefined : (JSON.parse(text) as unknown);
    if (url.pathname === '/stand-in/gh') {
      const { argv } = body as { argv: string[] };
      if (argv[1] !== 'graphql') this.ghRuns.push(argv);
      return Response.json(await this.#gh(argv));
    }
    const answer = await this.#rest(request.method, url, body);
    if (answer !== undefined) return answer;
    this.unknown.push(`${request.method} ${url.pathname}${url.search}`);
    return Response.json({ message: 'Not Found' }, { status: 404 });
  }
}

/** Who makes a commit here: nobody. */
export const GIT_WHO = {
  GIT_AUTHOR_NAME: 'Linden',
  GIT_AUTHOR_EMAIL: 'linden@example.test',
  GIT_COMMITTER_NAME: 'Linden',
  GIT_COMMITTER_EMAIL: 'linden@example.test',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
} as const;
