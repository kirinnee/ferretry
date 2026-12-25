/**
 * Shared helpers of the topics walk (geary): boot a real daemon of ANY tree over ONE home, call it as the owner, stop it, read the
 * sqlite files while it is stopped. Made-up values only; loopback only; the home is a throwaway folder.
 * The boot is the one of scripts/test/going-back/going-back.ts (same env, same ready line), so the two rigs agree.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const STAMP = '2026-11-13T00:00:00.000Z';

export interface Running {
  readonly root: string;
  readonly url: string;
  readonly admin: string;
  readonly startedAt: number;
  readonly log: string[];
  stop(): Promise<number>;
}

export interface Rig {
  readonly root: string;
  readonly home: string;
  readonly userHome: string;
  readonly token: string;
  readonly env: Record<string, string>;
}

export const makeRig = async (root: string): Promise<Rig> => {
  const home = join(root, 'fy-home');
  const userHome = join(root, 'user-home');
  await mkdir(userHome, { recursive: true });
  await mkdir(join(home, 'config'), { recursive: true });
  await writeFile(join(home, 'home.json'), JSON.stringify({ format: 1, createdBy: 'topics-walk', createdAt: STAMP }));
  return rigOf(root);
};

/** A rig over a home that already exists (an untarred copy). */
export const rigOf = (root: string): Rig => {
  const home = join(root, 'fy-home');
  const userHome = join(root, 'user-home');
  const token = `fys_${randomBytes(32).toString('base64url')}`;
  return {
    root,
    home,
    userHome,
    token,
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: userHome,
      TMPDIR: process.env.TMPDIR ?? '/tmp',
      LANG: 'C.UTF-8',
      FY_HOME: home,
      FY_MODEL_CATALOG: 'off',
      FY_LOCAL_MODELS: 'off',
      FY_RELAY_DIRECTORY_ORIGIN: 'off',
      FY_UPDATE_CHECK: 'off',
      // background jobs (retention, the archive check) wait this long after boot; the fill keeps them away (3600), the walks let them run (TW_BG_DELAY=10)
      FYD_BACKGROUND_DELAY_SECONDS: process.env.TW_BG_DELAY ?? '3600',
    },
  };
};

/** The ferret records are schema-checked by the build that boots: write them with the schemas of the tree that boots. */
export const seedFerret = async (rig: Rig, tree: string, id = 'lead1'): Promise<void> => {
  const { FerretRecordSchema } = await import(join(tree, 'packages/core/ferrets/contract/ids.ts'));
  const { FerretTokensSchema } = await import(join(tree, 'packages/core/ferrets/contract/state.ts'));
  await mkdir(join(rig.home, 'state/ferrets', id), { recursive: true });
  await writeFile(
    join(rig.home, 'state/ferrets', id, 'ferret.json'),
    JSON.stringify(
      FerretRecordSchema.parse({
        format: 1,
        id,
        name: id,
        role: 'lead',
        mode: 'interactive',
        harness: 'codex',
        runner: 'tmux',
        folder: rig.root,
        state: 'starting',
        birth: 'person',
        createdAt: STAMP,
        stateAt: STAMP,
      }),
    ),
  );
  await writeFile(
    join(rig.home, 'state/ferrets/tokens.json'),
    JSON.stringify(
      FerretTokensSchema.parse({
        format: 1,
        tokens: [{ ferret: id, digest: createHash('sha256').update(rig.token).digest('hex'), issuedAt: STAMP }],
      }),
    ),
    { mode: 0o600 },
  );
};

export async function boot(rig: Rig, tree: string, extraEnv: Record<string, string> = {}): Promise<Running> {
  const { testDaemon } = await import(join(tree, 'packages/core/kernel/testing/test-daemon.ts'));
  const launch = testDaemon(join(tree, 'packages/core/kernel/host/fyd.ts'));
  const child = Bun.spawn({
    cmd: [...launch.cmd],
    cwd: tree,
    env: { ...rig.env, ...launch.env, FY_PORT: '0', ...extraEnv },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const log: string[] = [];
  let ready = false;
  const pump = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      const text = decoder.decode(chunk, { stream: true });
      log.push(text);
      if (/\bfyd \S+ ready \(/u.test(text)) ready = true;
    }
  };
  void pump(child.stderr as ReadableStream<Uint8Array>);
  void pump(child.stdout as ReadableStream<Uint8Array>);
  const until = Date.now() + 180_000;
  while (!ready && Date.now() < until) {
    if (child.exitCode !== null)
      throw new Error(`fyd (${tree}) exited ${String(child.exitCode)}: ${log.join('').slice(-2500)}`);
    await Bun.sleep(50);
  }
  if (!ready) throw new Error(`fyd (${tree}) was not ready: ${log.join('').slice(-2500)}`);
  const startedAt = Date.now();
  const run = JSON.parse(await readFile(join(rig.home, 'run/daemon.json'), 'utf8')) as { port: number };
  const admin = (await readFile(join(rig.home, 'state/gate/admin-token'), 'utf8')).trim();
  return {
    root: tree,
    url: `http://127.0.0.1:${String(run.port)}`,
    admin,
    startedAt,
    log,
    async stop() {
      child.kill('SIGTERM');
      await Promise.race([child.exited, Bun.sleep(20_000)]);
      if (child.exitCode === null) child.kill('SIGKILL');
      await Bun.sleep(500);
      return Math.round((Date.now() - startedAt) / 1000);
    },
  };
}

export interface Reply {
  readonly status: number;
  readonly text: string;
  readonly json: any;
}

export const call = async (
  d: Running,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
  requestId: string = crypto.randomUUID(),
): Promise<Reply> => {
  const response = await fetch(`${d.url}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${d.admin}`,
      'x-ferretry-client': 'cli',
      accept: 'application/json',
      'x-fy-request-id': requestId,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, text, json };
};

export const sha256 = (text: string | Uint8Array): string => createHash('sha256').update(text).digest('hex');
