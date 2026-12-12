/**
 * AN EXISTING PROJECT'S REPOS THROUGH THE REAL DAEMON (preview2-repos): a project registered the way an existing one is
 * (a record with no `repos`, as `fy project add` or a ferret's first card makes it) over a folder holding two git
 * repositories. The registry holds none until a scan runs; the scan job then finds both and keeps them. So the daemon is
 * right, and the cause was the screens: they read the record and never asked for the scan. Own FY_HOME, loopback, port
 * picked by the system, relay off.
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
  const folder = path.join(temp, 'user-home', 'Workspace', 'nitroso');
  for (const name of ['argon', 'helium']) {
    await mkdir(path.join(folder, name), { recursive: true });
    await git(path.join(folder, name), 'init', '--quiet');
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
          name: 'nitroso',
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

describe('an existing project over a folder of two git repos, through the real daemon', () => {
  test('the registry holds no repos until a scan runs; the scan job finds both and keeps them', async () => {
    expect((await record()).repos).toBeUndefined();

    const started = await asHost('POST', `/v1/projects/${projectId}/repos/scan`);
    expect(started.status).toBe(202);
    let job = ProjectJobSchema.parse(await started.json());
    for (let attempt = 0; job.phase === 'scanning' && attempt < 100; attempt++) {
      await Bun.sleep(100);
      job = ProjectJobSchema.parse(await (await asHost('GET', `/v1/projects/jobs/${job.id}`)).json());
    }
    expect(job.phase).toBe('done');
    expect(job.repos?.repos.map(repo => repo.path).sort()).toEqual(['argon', 'helium']);

    expect((await record()).repos?.map(repo => repo.path).sort()).toEqual(['argon', 'helium']);
  }, 30_000);
});
