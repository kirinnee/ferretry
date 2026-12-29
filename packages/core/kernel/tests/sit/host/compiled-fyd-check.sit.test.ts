import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import pkg from '../../../package.json' with { type: 'json' };

/**
 * `fyd --check` FROM THE COMPILED BINARY, on a FRESH `FY_HOME`, must report NO failure. This guards the release blocker
 * where every worker-db worker (reservations, loops-db, board-db) failed the check in a compiled fyd while source runs
 * passed, and `--check` named only the first failure and still exited 0. A fresh, healthy machine passes `--check`:
 * no `!` line at all and exit 0. Nothing is faked: no tmux server is started, nothing is seeded.
 *
 * The binary is the one CI's Compile Binaries + SIT job just wrote to `dist/bin` (or beside `CLI_BIN`, as
 * `task test:sit` sets it). Under CI a missing binary FAILS; on a laptop without a compile it is skipped, out loud.
 */
/** The repository root: host → sit → tests → kernel → core → packages → root. */
const ROOT = resolve(import.meta.dir, '../../../../../..');
const DAEMON = Object.keys(pkg.bin)[0] ?? 'fyd';

/** This host's release-target suffix, as scripts/release/compile.sh names it. */
function hostSuffix(): string | undefined {
  if (process.platform === 'linux' && process.arch === 'x64') return 'linux-x64-baseline';
  if (process.platform === 'linux' && process.arch === 'arm64') return 'linux-arm64';
  if (process.platform === 'darwin' && process.arch === 'arm64') return 'darwin-arm64';
  return undefined;
}

function compiledDaemon(): string | undefined {
  const named = process.env.FYD_BIN;
  if (named !== undefined && named !== '') return named;
  const suffix = hostSuffix();
  if (suffix === undefined) return undefined;
  const cli = process.env.CLI_BIN;
  const folder = cli !== undefined && cli !== '' ? dirname(resolve(ROOT, cli)) : join(ROOT, 'dist/bin');
  const candidate = join(folder, `${DAEMON}-${suffix}`);
  return existsSync(candidate) ? candidate : undefined;
}

const binary = compiledDaemon();
const inCi = process.env.CI === 'true' || process.env.CI === '1';
if (binary === undefined && !inCi)
  console.warn(
    `⚠️ no compiled ${DAEMON} for this host in dist/bin: the compiled --check SIT is skipped (run \`task compile\`)`,
  );

const scratch: string[] = [];
afterAll(async () => {
  for (const folder of scratch.splice(0)) await rm(folder, { recursive: true, force: true });
});

describe.skipIf(binary === undefined && !inCi)(`compiled ${DAEMON} --check on a fresh home (SIT)`, () => {
  test('reports no failure, every worker ready, exit 0, and creates nothing', async () => {
    expect(binary, `no compiled ${DAEMON} for this host: CI must compile before SIT`).toBeDefined();
    // Short: the home's socket path must fit the platform's limit.
    const parent = await mkdtemp(join(tmpdir(), 'fyc-'));
    scratch.push(parent);
    const home = join(parent, 'h');
    const userHome = join(parent, 'u');
    const proc = Bun.spawn([binary as string, '--check'], {
      cwd: parent,
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: userHome,
        LANG: 'C.UTF-8',
        FY_HOME: home,
        FY_PORT: '0',
        FY_RELAY_DIRECTORY_ORIGIN: 'off',
        FY_UPDATE_CHECK: 'off',
        FY_MODEL_CATALOG: 'off',
        FY_LOCAL_MODELS: 'off',
      },
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 180_000,
      killSignal: 'SIGKILL',
    });
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    const report = `exit ${String(code)}\n--- stdout\n${out}\n--- stderr\n${err}`;
    const failures = out.split('\n').filter(line => line.startsWith('!') || line.slice(13).startsWith('!'));

    expect(failures, report).toEqual([]);
    expect(code, report).toBe(0);
    const workers = out.split('\n').filter(line => line.startsWith('workers '));
    expect(workers, report).toHaveLength(1);
    for (const name of ['reservations', 'loops-db', 'board-db', 'designs-db'])
      expect(workers[0], report).toContain(name);
    expect(workers[0], report).toEndWith(' ready');
    expect(existsSync(home), 'a check creates no home').toBe(false);
  });
});

/**
 * A PLUGIN'S CHILD LOADS ITS OWN PROGRAM AND NOT EVERY PLUGIN, and answers. Only the compiled binary can show it: there the names of
 * the programs are compiled in (`scripts/release/compile-executable.ts`), and a child that reads the plugin registry instead still works,
 * but holds about 240 MiB more for as long as it lives. The highest memory is read from `/proc` at its first answer, while it lives: what
 * the system reports of an ENDED child (`maxRSS`) counts the memory of the process that started it as well, this test runner's.
 * Linux alone: no other system was measured.
 */
describe.skipIf((binary === undefined && !inCi) || process.platform !== 'linux')(
  `compiled ${DAEMON} --plugin-child (SIT)`,
  () => {
    const start = async (program: string) => {
      const parent = await mkdtemp(join(tmpdir(), 'fyp-'));
      scratch.push(parent);
      return Bun.spawn([binary as string, '--plugin-child', program], {
        cwd: parent,
        env: { HOME: parent },
        stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
        timeout: 60_000,
        killSignal: 'SIGKILL',
      });
    };
    /** One request in the voice host's frame: `FYSH`, the payload's length, the header's length, the header (no binary part). */
    const frame = (message: unknown): Uint8Array => {
      const header = new TextEncoder().encode(JSON.stringify(message));
      const lengths = new DataView(new ArrayBuffer(8));
      lengths.setUint32(0, 4 + header.byteLength);
      lengths.setUint32(4, header.byteLength);
      return Buffer.concat([Buffer.from('FYSH'), new Uint8Array(lengths.buffer), header]);
    };
    const line = (message: unknown): Uint8Array => new TextEncoder().encode(`${JSON.stringify(message)}\n`);

    for (const { program, ask, answersOn, answer } of [
      {
        program: 'voice-host',
        ask: frame({ id: 7, kind: 'host.close', ch: 1 }),
        answersOn: 3,
        answer: '"id":7,"ok":true',
      },
      {
        program: 'mcp-wrapper',
        ask: line({ type: 'configure', upstream: 'http://127.0.0.1:9/mcp', host: '127.0.0.1', port: 0 }),
        answersOn: 1,
        answer: '"type":"ready"',
      },
    ])
      test(`${program} answers without loading every plugin`, async () => {
        const child = await start(program);
        const err = new Response(child.stderr).text();
        const answers = answersOn === 1 ? child.stdout : Bun.file(child.stdio[3] as number).stream();
        void child.stdin.write(ask);
        void child.stdin.flush();
        const first = await answers.getReader().read();
        const said = new TextDecoder().decode(first.value ?? new Uint8Array());
        const status = said === '' ? '' : await Bun.file(`/proc/${String(child.pid)}/status`).text();
        await child.stdin.end();
        const code = await child.exited;

        expect(said, await err).toContain(answer);
        expect(code, await err).toBe(0);
        const peakMiB = Number(/^VmHWM:\s+(\d+) kB$/mu.exec(status)?.[1]) / 1024;
        console.log(`${program}: highest ${peakMiB.toFixed(1)} MiB`);
        // Measured 2026-12-29: 121 to 127 MiB with the names compiled in, 369 to 373 with every plugin loaded.
        expect(peakMiB).toBeGreaterThan(40);
        expect(peakMiB).toBeLessThan(240);
      });

    test('a name that is no program of a plugin is refused', async () => {
      const child = await start('no-such-program');
      const [err, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
      expect(code).toBe(64);
      expect(err).toContain('is not a program a plugin declared');
    });
  },
);
