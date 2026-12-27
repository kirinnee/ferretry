/**
 * A BIG PROJECT THROUGH THE REAL DAEMON (the limit is 500; made-up names): a folder of 60 real git repositories, each with an
 * address on GitHub, scanned by the real scan job; then every read that lists repositories is asked of the running daemon and
 * answers 200 with what it left out, and the daemon's own memory is read from /proc before and after. Own FY_HOME, loopback, port
 * picked by the system, relay off. No GitHub account is linked, so nothing is asked of GitHub.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ProjectInfoSchema, ProjectJobSchema } from '../../contract/index.ts';
import { testDaemon } from '../../../../core/kernel/testing/test-daemon.ts';

const ROOT = path.resolve(import.meta.dir, '../../../../..');
const STAMP = '2026-12-12T00:00:00.000Z';
const projectId = '00000000-0000-4000-8000-000000000002';
const REPOS = 60;
const rssKb = async (pid: number): Promise<number> =>
  Number(/VmRSS:\s+(\d+) kB/u.exec(await readFile(`/proc/${String(pid)}/status`, 'utf8'))?.[1] ?? 0);
let child: ReturnType<typeof Bun.spawn> | undefined;
let temp: string;
let url: string;
let admin: string;

const git = async (cwd: string, ...args: string[]): Promise<void> => {
  const run = Bun.spawn(['git', ...args], { cwd, stdout: 'ignore', stderr: 'pipe' });
  if ((await run.exited) !== 0) throw new Error(`git ${args.join(' ')}: ${await new Response(run.stderr).text()}`);
};

beforeAll(async () => {
  temp = await mkdtemp(path.join(tmpdir(), 'projects-existing-repos-sit-'));
  const home = path.join(temp, 'fy-home');
  const folder = path.join(temp, 'user-home', 'Workspace', 'lantern');
  for (let n = 0; n < REPOS; n += 1) {
    const dir = path.join(folder, `g${String(n % 6)}`, `r${String(n)}`);
    await mkdir(dir, { recursive: true });
    await git(dir, 'init', '--quiet');
    await git(dir, 'remote', 'add', 'origin', `https://github.com/octo/r${String(n)}.git`);
  }
  for (const sub of ['config', 'state/projects', 'state/kernel', 'state/access'])
    await mkdir(path.join(home, sub), { recursive: true });
  await Bun.write(
    path.join(home, 'home.json'),
    JSON.stringify({ format: 1, createdBy: 'projects-sit', createdAt: STAMP }),
  );
  await Bun.write(path.join(home, 'config/limits.yaml'), 'enabled: false\n');
  await Bun.write(path.join(home, 'config/plugins.yaml'), 'work: on\n');
  await Bun.write(
    path.join(home, 'state/projects/projects.json'),
    JSON.stringify({
      format: 1,
      projects: [
        ProjectInfoSchema.parse({
          id: projectId,
          name: 'lantern',
          path: folder,
          source: 'existing-folder',
          createdAt: STAMP,
        }),
      ],
    }),
  );
  // Port 0: the system picks a free port, which is released at once for the daemon to bind.
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
  const port = probe.port;
  await probe.stop(true);
  url = `http://127.0.0.1:${port}`;
  const launch = testDaemon(path.join(ROOT, 'packages/core/kernel/host/fyd.ts'));
  child = Bun.spawn([...launch.cmd], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: path.join(temp, 'user-home'),
      FY_HOME: home,
      FY_PORT: String(port),
      LANG: 'C.UTF-8',
      FY_MODEL_CATALOG: 'off',
      FY_LOCAL_MODELS: 'off',
      FY_RELAY_DIRECTORY_ORIGIN: 'off',
      FY_UPDATE_CHECK: 'off',
      FYD_BACKGROUND_DELAY_SECONDS: '3600',
      ...launch.env,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  let logs = '';
  let ready = false;
  const pump = async (stream: ReadableStream<Uint8Array>) => {
    for await (const chunk of stream) {
      logs += new TextDecoder().decode(chunk);
      if (/\bfyd \S+ ready \(/u.test(logs)) ready = true;
    }
  };
  void pump(child.stdout as ReadableStream<Uint8Array>);
  void pump(child.stderr as ReadableStream<Uint8Array>);
  const until = Date.now() + 90_000;
  while (!ready && Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`test daemon exited: ${logs.slice(-2000)}`);
    await Bun.sleep(200);
  }
  if (!ready) throw new Error(`test daemon did not become ready: ${logs.slice(-2000)}`);
  admin = (await readFile(path.join(home, 'state/gate/admin-token'), 'utf8')).trim();
}, 100_000);

afterAll(async () => {
  if (child !== undefined) {
    child.kill('SIGTERM');
    await Promise.race([child.exited, Bun.sleep(10_000)]);
    if (child.exitCode === null) child.kill('SIGKILL');
    await child.exited;
  }
  if (temp !== undefined) await rm(temp, { recursive: true, force: true });
});

const asHost = async (method: string, route: string) =>
  await fetch(`${url}${route}`, { method, headers: { authorization: `Bearer ${admin}` } });

const record = async () => {
  const rows = (await (await asHost('GET', '/v1/projects')).json()) as unknown[];
  return ProjectInfoSchema.parse(rows[0]);
};

describe('a project of 60 GitHub repositories, through the real daemon', () => {
  test('the scan keeps all 60, and every list of repositories answers 200 and says what it left out', async () => {
    // A started daemon is still settling (its first minutes allocate and release): the baseline is read after it did.
    await Bun.sleep(5_000);
    const before = await rssKb(child?.pid ?? 0);
    const started = await asHost('POST', `/v1/projects/${projectId}/repos/scan`);
    expect(started.status).toBe(202);
    const clock = Date.now();
    let job = ProjectJobSchema.parse(await started.json());
    for (let attempt = 0; job.phase === 'scanning' && attempt < 600; attempt++) {
      await Bun.sleep(100);
      job = ProjectJobSchema.parse(await (await asHost('GET', `/v1/projects/jobs/${job.id}`)).json());
    }
    const scanMs = Math.round(Date.now() - clock);
    expect(job.phase).toBe('done');
    expect(job.repos?.repos).toHaveLength(REPOS);
    expect((await record()).repos).toHaveLength(REPOS);

    const answers: Record<string, unknown> = {};
    for (const [name, route] of [
      ['releases', `/v1/pulls/${projectId}/releases`],
      ['issues', `/v1/pulls/${projectId}/issues`],
      ['merge', `/v1/git-accounts/merge-consent/${projectId}`],
      ['webhook', '/v1/pulls/webhook'],
      ['watch', '/v1/pulls/watch'],
    ] as const) {
      const answer = await asHost('GET', route);
      expect(answer.status, name).toBe(200);
      answers[name] = await answer.json();
    }
    const left = (name: string) => (answers[name] as { notListed?: number }).notListed;
    expect(left('releases')).toBe(10);
    expect(left('issues')).toBe(10);
    expect(left('merge')).toBe(10);
    expect(left('webhook')).toBeUndefined();
    expect(
      (answers.watch as { projects: { waiting?: number }[] }).projects.find(each => each.waiting !== undefined),
    ).toBeUndefined();
    await Bun.sleep(2_000);
    const after = await rssKb(child?.pid ?? 0);
    console.info(
      `DAEMON60 scan_ms=${scanMs} rss_before_mb=${Math.round(before / 1024)} rss_after_mb=${Math.round(after / 1024)}`,
    );
  }, 120_000);
});
