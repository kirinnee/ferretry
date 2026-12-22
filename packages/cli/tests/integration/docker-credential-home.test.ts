/**
 * The helper mode (`docker-credential-<client> get`) reads NOTHING from `HOME`.
 *
 * The daemon seals the run folder, but `HOME` inside it is listed as unsealed and is not watched afterwards (docker starts
 * and reads nothing from it, since `DOCKER_CONFIG` is set), so a helper that read a file from `HOME` would let a same-user
 * writer feed it. The product client is compiled by the release script and run under `strace`, with `HOME` a folder
 * of trap files (a bunfig, an env file, a config folder, a Bun cache, a Docker config); every file-system call it makes is
 * read back, and none may name the `HOME` folder. The helper still has to do its job: it asks the daemon's socket and
 * prints the answer.
 *
 * Skipped, naming what is missing, where `strace` is not installed.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const STRACE = Bun.which('strace');
const repo = resolve(import.meta.dir, '../../../..');
const ANSWER = '{"ServerURL":"fixture.invalid:5000","Username":"octocat","Secret":"DUMMY-NOT-A-SECRET"}';

let work: string;
let fy: string;
let server: { stop(force?: boolean): void } | undefined;

beforeAll(async () => {
  work = realpathSync(mkdtempSync(join(tmpdir(), 'fy-dchome-')));
  if (STRACE === null) return;
  // The product client as the RELEASE builds it, started under the helper's name as docker starts it.
  const built = Bun.spawn(
    [
      process.execPath,
      join(repo, 'scripts/release/compile-executable.ts'),
      '--entry',
      join(repo, 'packages/cli/bin/fy.ts'),
      '--outfile',
      join(work, 'fy'),
    ],
    { cwd: repo, stdout: 'ignore', stderr: 'pipe' },
  );
  if ((await built.exited) !== 0)
    throw new Error(`the product client did not compile: ${await new Response(built.stderr).text()}`);
  fy = join(work, 'docker-credential-fy');
  symlinkSync(join(work, 'fy'), fy);
}, 300_000);
afterAll(() => {
  server?.stop(true);
  rmSync(work, { recursive: true, force: true });
});

describe.skipIf(STRACE === null)('the helper mode reads nothing from HOME (compiled, under strace)', () => {
  test('no file-system call names HOME, and the helper still asks the socket and prints the answer', async () => {
    const home = join(work, 'home');
    const cwd = join(work, 'cwd');
    mkdirSync(join(home, '.config/docker'), { recursive: true });
    mkdirSync(join(home, '.bun/install/cache'), { recursive: true });
    mkdirSync(join(home, '.docker'), { recursive: true });
    mkdirSync(cwd);
    for (const trap of ['.bunfig.toml', 'bunfig.toml', '.env', '.docker/config.json', '.config/docker/config.json'])
      writeFileSync(join(home, trap), 'trap = true\n');
    const socket = join(work, 'h.sock');
    const asked: string[] = [];
    server = Bun.listen({
      unix: socket,
      socket: {
        data(connection, data) {
          asked.push(Buffer.from(data).toString('utf8'));
          connection.write(ANSWER);
          connection.end();
        },
        open() {},
        close() {},
        error() {},
      },
    });
    const log = join(work, 'strace.log');
    const run = Bun.spawn(
      [
        STRACE as string,
        '-f',
        '-qq',
        '-e',
        'trace=file,openat,openat2,readlink,readlinkat,chdir,getcwd',
        '-o',
        log,
        fy,
        'get',
      ],
      {
        cwd,
        env: { PATH: join(work, 'empty-bin'), HOME: home, FY_HELPER_SOCKET: socket },
        stdin: new Blob(['fixture.invalid:5000\n']),
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    const [out, err, code] = await Promise.all([
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
      run.exited,
    ]);
    expect({ code, err, out }).toEqual({ code: 0, err: '', out: ANSWER });
    expect(asked.join('')).toContain('get fixture.invalid:5000');
    const trace = readFileSync(log, 'utf8');
    // The trace is only worth reading if it saw the helper work: it opened its own binary and the socket path was reached.
    expect(trace).toContain('docker-credential-fy');
    expect(trace.split('\n').filter(line => line.includes(home))).toEqual([]);
  }, 60_000);
});
