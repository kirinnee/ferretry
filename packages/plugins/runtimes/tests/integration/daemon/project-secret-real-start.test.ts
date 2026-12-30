import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { chmod, copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../../support/fresh-daemon.ts';

/**
 * Which project secrets does a ferret made by the REAL start get (a real `fyd`, the app's start route and the ferret's own `fy new`, a
 * real `fy secret use` run as the ferret)? The record is never touched by hand: its project is whatever the start wrote. All names and
 * values are made up. The owner's start in a project's folder is of that project; a helper told ANOTHER project's folder is of its lead's
 * project and never the folder's; an owner's start in a folder no project owns is of none.
 */
setDefaultTimeout(400_000);
const ROOT = path.resolve(import.meta.dir, '../../../../../..');
const FAKE = path.join(ROOT, 'packages/plugins/logins/tests/support/fake-claude-tui.sh');
const FY = `#!/bin/sh\nexec "${process.execPath}" "${path.join(ROOT, 'packages/cli/bin/fy.ts')}" "$@"\n`;
const NAMES = ['FAKE_MACHINE_Q1', 'FAKE_P1_Q2', 'FAKE_P2_Q3'] as const;
let daemon: FreshDaemon;
let root = '';
let results = '';

const sh = async (cwd: string, ...cmd: string[]) => {
  const child = Bun.spawn(cmd, { cwd, stdout: 'ignore', stderr: 'pipe' });
  if ((await child.exited) !== 0) throw new Error(`${cmd.join(' ')} failed`);
};
const repo = async (name: string): Promise<string> => {
  const dir = path.join(root, name);
  await mkdir(dir, { recursive: true });
  await sh(dir, 'git', 'init', '-q', '.');
  await sh(
    dir,
    'git',
    '-c',
    'user.email=a@example.test',
    '-c',
    'user.name=a',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'init',
  );
  return dir;
};

beforeAll(async () => {
  daemon = await startFreshDaemon({
    signedInToClaude: true,
    clientBesideDaemon: FY,
    seed: async where => {
      root = where.root;
      results = path.join(root, 'probe.txt');
      const fake = path.join(root, 'fake.sh');
      await copyFile(FAKE, fake);
      const script = String.raw`#!/bin/sh
case "@ARG@" in --version|-v|auth) exec sh ${fake} "$@";; esac
probe() {
  # The three names at once: each is one whole program start, so one after another they cost three.
  for N in ${NAMES.join(' ')}; do
    ( if fy secret use --with "$N" -- sh -c "[ -n \"\$$N\" ]" >/dev/null 2>>${results}.err; then r=GOT; else r="NOT GOT"; fi
      echo "$FY_SESSION_ID $N $r" >> ${results} ) &
  done
  wait
}
probe
( while [ ! -e ${root}/helper-dir ]; do sleep 1; done
  if mkdir ${root}/helper-started 2>/dev/null; then fy new --runtime claude-starter --cwd "$(cat ${root}/helper-dir)" --allow-scratch --name helper go >> ${results}.new 2>&1; fi ) &
exec sh ${fake} "$@"
`.replaceAll('@ARG@', '${1:-}');
      await writeFile(path.join(where.bin, 'claude'), script, { mode: 0o755 });
      await chmod(path.join(where.bin, 'claude'), 0o755);
    },
  });
  await mkdir(path.join(daemon.home, 'config'), { recursive: true });
  await writeFile(path.join(daemon.home, 'config/limits.yaml'), 'enabled: false\n');
  const until = Date.now() + 30_000;
  for (;;) {
    const status = await daemon.call('GET', '/v1/config/status');
    const held = ((status.json?.pending ?? []) as { path: string; etag: string }[]).filter(item =>
      item.path.startsWith('limits'),
    );
    for (const item of held) await daemon.call('POST', '/v1/config/confirm', { path: item.path, etag: item.etag });
    if (held.length > 0 || Date.now() > until) break;
    await Bun.sleep(300);
  }
  const staged = await daemon.call('POST', '/v1/runtimes/proposals', {
    change: { kind: 'setup.import', include: ['claude-code'] },
  });
  await daemon.call('POST', `/v1/runtimes/proposals/${staged.json.id as string}/apply`, {});
});
afterAll(async () => {
  await daemon?.stop();
});

const lines = async (): Promise<string[]> =>
  (await readFile(results, 'utf8').catch(() => '')).split('\n').filter(line => line !== '');
const until = async (count: number): Promise<string[]> => {
  // 240 s: a helper started by a ferret is an UNATTENDED start and waits in the machine's own start line while a server is busy (kernel MachineLoadGuard: fixed lines, no switch); alone and on a quiet machine the whole file takes 14 to 20 s. Do not shorten it.
  for (const end = Date.now() + 240_000; Date.now() < end; await Bun.sleep(500)) {
    const got = await lines();
    if (got.length >= count) return got;
  }
  return await lines();
};
const record = async (id: string): Promise<Record<string, unknown>> =>
  JSON.parse(await readFile(path.join(daemon.home, 'state/ferrets', id, 'ferret.json'), 'utf8')) as Record<
    string,
    unknown
  >;
const register = async (dir: string): Promise<string> => {
  const made = await daemon.call('POST', '/v1/projects', { kind: 'existing-folder', path: dir });
  return (made.json.project?.id ?? made.json.id) as string;
};
// A ferret is a folder that holds a `ferret.json` (the state folder also holds others, such as `conversation-leases`).
const ids = async (): Promise<string[]> => {
  const base = path.join(daemon.home, 'state/ferrets');
  const held = await Promise.all(
    (await readdir(base)).map(async name =>
      (await Bun.file(path.join(base, name, 'ferret.json')).exists()) ? [name] : [],
    ),
  );
  return held.flat();
};

it('a ferret of the real start gets its own project’s secrets, a helper told another project’s folder only its lead’s', async () => {
  const p1dir = daemon.project;
  const p2dir = await repo('project-two');
  const nodir = await repo('no-project');
  const p1 = await register(p1dir);
  const p2 = await register(p2dir);
  const put = async (name: string, target?: unknown) =>
    (
      await daemon.call('POST', '/v1/secrets', {
        name,
        value: `made-up-${name}-value`,
        ...(target === undefined ? {} : { target }),
      })
    ).status;
  expect([
    await put('FAKE_MACHINE_Q1'),
    await put('FAKE_P1_Q2', { scope: 'project', id: p1 }),
    await put('FAKE_P2_Q3', { scope: 'project', id: p2 }),
  ]).toEqual([200, 200, 200]);
  const start = async (folder: string) => {
    const started = await daemon.call('POST', '/v1/ferrets', {
      folder,
      harness: 'claude-code',
      mode: 'interactive',
      runtime: 'claude-starter',
    });
    if (started.status !== 201) throw new Error(`start ${started.status} ${started.text.slice(0, 300)}`);
    return started.json.id as string;
  };
  const answers = (all: string[], id: string): string[] =>
    all
      .filter(line => line.startsWith(`${id} `))
      .map(line => line.slice(id.length + 1))
      .sort();

  // A: the owner's own start in project one's folder.
  const a = await start(p1dir);
  // On a red, say what the start said about the project (the notice it keeps in details.json).
  const said = await readFile(path.join(daemon.home, 'state/ferrets', a, 'details.json'), 'utf8').catch(
    () => '(no details)',
  );
  expect({ projectId: (await record(a)).projectId, details: said.slice(0, 600) }).toMatchObject({ projectId: p1 });
  let all = await until(3);
  expect(answers(all, a)).toEqual(['FAKE_MACHINE_Q1 GOT', 'FAKE_P1_Q2 GOT', 'FAKE_P2_Q3 NOT GOT']);

  // H: a helper A starts with the folder of project TWO: its lead's project, never the folder's.
  await writeFile(path.join(root, 'helper-dir'), p2dir);
  all = await until(6);
  const helper = (await ids()).find(id => id !== a);
  // On a red, say what the helper's own `fy new` printed.
  const newOut = await readFile(`${results}.new`, 'utf8').catch(() => '(nothing)');
  if (helper === undefined) throw new Error(`the helper was not started: ${newOut.slice(0, 500)}`);
  if (helper === undefined) return;
  const held = await record(helper);
  expect(held.parent).toBe(a);
  expect(held.projectId).toBe(p1);
  if (answers(all, helper).length !== 3) {
    // The helper's own probe did not report: say where its start stood.
    const err = await readFile(`${results}.err`, 'utf8').catch(() => '(none)');
    throw new Error(
      `the helper never reported: state=${String(held.state)} ${newOut.slice(0, 300)} | lines=${all.join(' / ').slice(0, 600)} | err=${err.slice(0, 300)}`,
    );
  }
  expect(answers(all, helper)).toEqual(['FAKE_MACHINE_Q1 GOT', 'FAKE_P1_Q2 GOT', 'FAKE_P2_Q3 NOT GOT']);

  // N: the owner's start in a folder no project owns: the machine's secret only.
  const n = await start(nodir);
  expect((await record(n)).projectId).toBeUndefined();
  all = await until(9);
  expect(answers(all, n)).toEqual(['FAKE_MACHINE_Q1 GOT', 'FAKE_P1_Q2 NOT GOT', 'FAKE_P2_Q3 NOT GOT']);
});
