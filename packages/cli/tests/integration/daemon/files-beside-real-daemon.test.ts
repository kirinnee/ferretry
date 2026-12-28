/**
 * A project's files listed by the REAL `fyd work` a REAL daemon starts (its own process, its own launch, the real bus and
 * disk): started by the first question, gone with one that is killed, and gone with a daemon that is killed.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from '../support/real-daemon.ts';

let daemon: RealDaemon | undefined;
afterEach(async () => {
  await daemon?.dispose();
  daemon = undefined;
});

interface ListProgram {
  readonly pid: number;
  readonly parent: number;
}

/** The list programs of THIS test's daemon: a process is one only when its own environment names this home (a new temp folder). */
async function programs(home: string): Promise<readonly ListProgram[]> {
  const found: ListProgram[] = [];
  for (const name of await readdir('/proc')) {
    if (!/^\d+$/u.test(name)) continue;
    const read = async (file: string): Promise<string> =>
      await readFile(`/proc/${name}/${file}`, 'utf8').catch(() => '');
    if (!(await read('environ')).includes(`"home":${JSON.stringify(home)}`)) continue;
    if (!(await read('cmdline')).endsWith('\0work\0')) continue;
    found.push({ pid: Number(name), parent: Number(/^PPid:\s*(\d+)$/mu.exec(await read('status'))?.[1]) });
  }
  return found;
}
async function until<T>(what: string, look: () => Promise<T | undefined>): Promise<T> {
  for (let tries = 0; tries < 150; tries += 1) {
    const found = await look();
    if (found !== undefined) return found;
    await Bun.sleep(200);
  }
  throw new Error(`waited too long for ${what}`);
}

async function started() {
  const running = await bootRealDaemon([]);
  daemon = running;
  const project = join(dirname(running.home), 'user-home', 'alpha');
  for (const path of ['src/app.ts', 'src/deep/readme.ts', 'README.md', 'store/auth.json', 'store/readme.txt']) {
    await mkdir(dirname(join(project, path)), { recursive: true });
    await writeFile(join(project, path), '');
  }
  const made = await running.call('POST', '/v1/projects', { kind: 'existing-folder', path: project });
  const { id } = JSON.parse(made.text) as { id: string };
  const read = async (query: string) => {
    const answer = await running.call('GET', `/v1/projects/${id}/files?${query}`);
    expect([answer.status, answer.text]).toEqual([200, expect.any(String)]);
    const body = JSON.parse(answer.text) as { files: { path: string }[]; total: number; more?: true; reduced?: true };
    return { files: body.files.map(file => file.path), total: body.total, reduced: body.reduced };
  };
  return { running, read };
}
const READMES = { files: ['README.md', 'src/deep/readme.ts'], total: 2, reduced: undefined };

describe.if(process.platform === 'linux')('a project’s files beside a real daemon', () => {
  test('the first question starts the one program; when it is killed the question is answered all the same, and it comes back', async () => {
    const { running, read } = await started();
    expect(await programs(running.home)).toEqual([]);

    expect(await read('q=readme')).toEqual(READMES);
    // The private folder's names are neither listed nor counted.
    expect(await read('q=store')).toEqual({ files: [], total: 0, reduced: undefined });
    const [first, ...others] = await programs(running.home);
    if (first === undefined) throw new Error(`no list program runs. ${await running.warnings()}`);
    expect(others).toEqual([]);

    process.kill(first.pid, 'SIGKILL');
    expect(await read('q=readme')).toEqual(READMES);

    const next = await until('the next list program', async () =>
      (await programs(running.home)).find(one => one.pid !== first.pid),
    );
    expect(next.pid).not.toBe(first.pid);
    expect(await read('q=readme')).toEqual(READMES);
  }, 180_000);

  test('it ends when its daemon is killed', async () => {
    const { running, read } = await started();
    await read('q=readme');
    const [program] = await programs(running.home);
    if (program === undefined) throw new Error(`no list program runs. ${await running.warnings()}`);

    const served = JSON.parse(await readFile(join(running.home, 'run/daemon.json'), 'utf8')) as { pid: number };
    expect(program.parent).toBe(served.pid);
    process.kill(served.pid, 'SIGKILL');

    await until('the list program to end', async () =>
      (await programs(running.home)).length === 0 ? true : undefined,
    );
  }, 180_000);
});
