/**
 * A daemon that is the COMPILED `fyd` binary, run as its own process in a temp home (loopback, an ephemeral port, no relay, no
 * network the test did not ask for). The in-process daemon of `scripts/test/two-release/daemon.ts` cannot run the speech host:
 * voice may run only `<daemon> --plugin-child voice-host`, and in-process the daemon's own executable is `bun`. A compiled
 * binary is its own executable, so this is the only way a test reaches the real speech engine through the real daemon.
 *
 * It offers the part of `StartedDaemon` the world reads: `home`, `url`, `adminToken`, `stop`. The home is first made by a real
 * boot, which is stopped; the seed then writes STATE into it, and the daemon boots a second time over the seeded home.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface CompiledDaemon {
  readonly home: string;
  readonly url: string;
  /** A process has no route meter: the in-process daemon's meter wraps its own dispatcher. */
  readonly routeMeter?: undefined;
  adminToken(): Promise<string>;
  stop(): Promise<void>;
}

export interface CompiledDaemonOptions {
  /** The compiled `fyd` executable. */
  readonly binary: string;
  /** Writes state into the home between the two boots. */
  readonly seed?: (home: string) => Promise<void>;
  /** The PATH the daemon (and so every child it starts) sees. */
  readonly path: string;
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const adminTokenOf = async (home: string): Promise<string> => {
  for (let tried = 0; tried < 200; tried += 1) {
    try {
      const token = (await readFile(join(home, 'state', 'gate', 'admin-token'), 'utf8')).trim();
      if (token !== '') return token;
    } catch {
      // not minted yet
    }
    await sleep(100);
  }
  throw new Error('the daemon minted no admin token');
};

export const startCompiledDaemon = async (options: CompiledDaemonOptions): Promise<CompiledDaemon> => {
  const parent = mkdtempSync(join(tmpdir(), 'fyd-'));
  const home = join(parent, 'h');
  const environment: Record<string, string> = {
    PATH: options.path,
    HOME: join(parent, 'user-home'),
    FY_HOME: home,
    FY_PORT: '0',
    LANG: 'C.UTF-8',
    FY_MODEL_CATALOG: 'off',
    FY_LOCAL_MODELS: 'off',
    FY_RELAY_DIRECTORY_ORIGIN: 'off',
    FY_UPDATE_CHECK: 'off',
    FYD_BACKGROUND_DELAY_SECONDS: '3600',
  };
  const boot = async (): Promise<{ readonly child: ReturnType<typeof Bun.spawn>; readonly url: string }> => {
    const child = Bun.spawn([options.binary], { cwd: parent, env: environment, stdout: 'pipe', stderr: 'pipe' });
    let logs = '';
    let ready = false;
    const pump = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
      for await (const chunk of stream) {
        logs += new TextDecoder().decode(chunk);
        if (/\bfyd \S+ ready \(/u.test(logs)) ready = true;
      }
    };
    void pump(child.stdout as ReadableStream<Uint8Array>);
    void pump(child.stderr as ReadableStream<Uint8Array>);
    const until = Date.now() + 180_000;
    while (!ready && Date.now() < until) {
      if (child.exitCode !== null) throw new Error(`the compiled daemon exited: ${logs.slice(-2000)}`);
      await sleep(100);
    }
    if (!ready) {
      child.kill();
      throw new Error(`the compiled daemon was not ready in time: ${logs.slice(-2000)}`);
    }
    const run = JSON.parse(readFileSync(join(home, 'run', 'daemon.json'), 'utf8')) as { host: string; port: number };
    return { child, url: `http://${run.host}:${run.port}` };
  };
  const halt = async (child: ReturnType<typeof Bun.spawn>): Promise<void> => {
    child.kill('SIGTERM');
    await Promise.race([child.exited, sleep(20_000)]);
    if (child.exitCode === null) child.kill('SIGKILL');
    await child.exited;
  };
  try {
    const first = await boot();
    const admin = await adminTokenOf(home);
    // Agenda on, as the owner at the machine (the admin token over loopback applies it at once); plugins start at boot.
    const put = await fetch(`${first.url}/v1/config/file`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${admin}`, 'x-ferretry-client': 'cli', 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'plugins.yaml', text: 'work: on\n' }),
    });
    if (!put.ok) throw new Error(`turning work on failed (${String(put.status)}): ${await put.text()}`);
    await halt(first.child);
    await options.seed?.(home);
    const fill = (globalThis as { fillHome?: (home: string, url: string, admin: string) => Promise<void> }).fillHome;
    if (fill !== undefined) {
      const full = await boot();
      try {
        await fill(home, full.url, await adminTokenOf(home));
      } finally {
        await halt(full.child);
      }
    }
    let second = await boot();
    // Test support: the same home started again on the same port, so the app's links go on.
    (globalThis as { againHome?: () => Promise<void> }).againHome = async () => {
      environment.FY_PORT = new URL(second.url).port;
      await halt(second.child);
      second = await boot();
    };
    return {
      home,
      url: second.url,
      adminToken: () => adminTokenOf(home),
      stop: async () => {
        await halt(second.child);
        rmSync(parent, { recursive: true, force: true });
      },
    };
  } catch (error) {
    rmSync(parent, { recursive: true, force: true });
    throw error;
  }
};
