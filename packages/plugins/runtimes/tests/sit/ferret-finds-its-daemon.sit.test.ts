import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../support/fresh-daemon.ts';

setDefaultTimeout(240_000);

/**
 * A FERRET FINDS ITS OWN DAEMON (SIT), on a real daemon whose home is not `~/.ferretry` and whose port is not 7457. What the
 * daemon hands the ferret's tool is all that its `fy` and the report hooks of its harness have. The tests of the hooks
 * themselves hand `FY_HOME` in, so none of them could see that no ferret had it. Here nothing is handed in: a ferret is
 * started through the product, the stand-in `claude` in its pane runs the hooks its own launch gave it, and only the daemon's
 * answers are read.
 */
const ROOT = path.resolve(import.meta.dir, '../../../../..');
type Environment = Record<string, string>;
let daemon: FreshDaemon;
let lead = '';
let pane: Environment = {};

/** The real `curl`, first on the daemon's own PATH, behind a wrapper that keeps the status each report was answered with. */
const curlThatTells = (answers: string): string =>
  `#!/bin/sh\nexec "${String(Bun.which('curl'))}" --write-out '%{http_code}\\n' "$@" >>"${answers}"\n`;

/** What the stand-in runs as it starts: every report hook of the `--settings` it was launched with, in the pane's environment. */
const FIRE_HOOKS = `
const fired = [];
const payload = new TextEncoder().encode(JSON.stringify({ session_id: 'c0ffee00-0000-4000-8000-000000000000' }));
const argv = process.argv.slice(3);
const overlays = argv.flatMap((word, at) =>
  word === '--settings' ? [argv[at + 1]] : word.startsWith('--settings=') ? [word.slice('--settings='.length)] : [],
);
// Claude takes the last of a repeated flag.
for (const value of overlays.slice(-1)) {
  const overlay = JSON.parse(value.trim().startsWith('{') ? value : await Bun.file(value).text());
  for (const [event, groups] of Object.entries(overlay.hooks ?? {}))
    for (const group of groups)
      for (const { command } of group.hooks)
        if (command.includes('/v1/ferrets/hook-event')) {
          await Bun.spawn(['/bin/sh', '-c', command], { stdin: payload, stdout: 'ignore', stderr: 'ignore' }).exited;
          fired.push(event);
        }
}
if (overlays.length > 0) await Bun.write(process.argv[2], JSON.stringify(fired));
`;

/** Puts both in place on a machine that has the repository's stand-in `claude`, which still is what the pane shows. */
const claudeThatRunsItsHooks = async (where: { readonly root: string; readonly bin: string }): Promise<void> => {
  const tui = path.join(where.bin, 'claude-tui');
  const fire = path.join(where.root, 'fire-hooks.ts');
  await rename(path.join(where.bin, 'claude'), tui);
  await writeFile(fire, FIRE_HOOKS);
  await writeFile(path.join(where.bin, 'curl'), curlThatTells(path.join(where.root, 'answers')), { mode: 0o755 });
  await writeFile(
    path.join(where.bin, 'claude'),
    `#!/bin/sh\n"${process.execPath}" "${fire}" "${path.join(where.root, 'fired')}" "$@" >/dev/null 2>&1 &\nexec "${tui}" "$@"\n`,
    { mode: 0o755 },
  );
};

const ok = async (method: string, route: string, body?: unknown) => {
  const answer = await daemon.call(method, route, body);
  expect(answer.status, `${method} ${route} ${answer.text}\n${daemon.logs().slice(-3000)}`).toBeLessThan(300);
  return answer.json;
};

const until = async <T>(what: string, read: () => Promise<T | undefined | false>): Promise<T> => {
  const end = Date.now() + 90_000;
  for (;;) {
    const found = await read();
    if (found !== undefined && found !== false) return found;
    if (Date.now() > end) throw new Error(`never happened: ${what}\n${daemon.logs().slice(-3000)}`);
    await Bun.sleep(300);
  }
};

const run = async (argv: readonly string[], env: Environment) => {
  const child = Bun.spawn([...argv], {
    cwd: daemon.project,
    env,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 90_000,
  });
  const [out, error] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code: await child.exited, said: `${out}${error}`.slice(0, 600) };
};

/** The environment of the process in the ferret's pane, once the ferret is ready. */
const paneOf = async (ferret: string): Promise<Environment> => {
  await until('the ferret is ready', async () => (await ok('GET', `/v1/ferrets/${ferret}`)).state === 'idle');
  const socket = path.join(daemon.home, 'state/terminals/tmux.sock');
  const panes = Bun.spawnSync(['tmux', '-S', socket, 'list-panes', '-a', '-F', '#{session_name} #{pane_pid}']);
  const line = panes.stdout
    .toString()
    .split('\n')
    .find(entry => entry.includes(ferret));
  const read = await readFile(`/proc/${String(line?.split(' ').at(-1))}/environ`, 'utf8');
  return Object.fromEntries(
    read
      .split('\0')
      .filter(Boolean)
      .map(entry => [entry.slice(0, entry.indexOf('=')), entry.slice(entry.indexOf('=') + 1)]),
  );
};

/** `fy status <itself>` as the ferret types it: its own daemon answers, or none does. */
const status = async (env: Environment) =>
  await run([process.execPath, path.join(ROOT, 'packages/cli/bin/fy.ts'), 'status', lead], env);

/** What the daemon answered to the reports sent so far, read once `count` of them are there or five seconds went by. */
const answers = async (count: number): Promise<readonly string[]> => {
  const end = Date.now() + 5_000;
  for (;;) {
    const said = (await readFile(path.join(daemon.root, 'answers'), 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean);
    if (said.length >= count || Date.now() > end) return said;
    await Bun.sleep(100);
  }
};

beforeAll(async () => {
  daemon = await startFreshDaemon({ signedInToClaude: true, seed: claudeThatRunsItsHooks });
  await mkdir(path.join(daemon.home, 'config'), { recursive: true });
  // A limited ferret's first process is the limits wrapper; without them it is the tool itself.
  await writeFile(path.join(daemon.home, 'config/limits.yaml'), 'enabled: false\n');
  await until('the limits are off', async () => {
    const pending = ((await ok('GET', '/v1/config/status')).pending ?? []) as { path: string; etag: string }[];
    const held = pending.filter(item => item.path.startsWith('limits'));
    for (const item of held) await ok('POST', '/v1/config/confirm', { path: item.path, etag: item.etag });
    return held.length > 0;
  });
  const setup = { change: { kind: 'setup.import', include: ['claude-code'] } };
  const staged = await ok('POST', '/v1/runtimes/proposals', setup);
  await ok('POST', `/v1/runtimes/proposals/${staged.id as string}/apply`, {});
  const start = { folder: daemon.project, harness: 'claude-code', mode: 'interactive' };
  lead = (await ok('POST', '/v1/ferrets', start)).id as string;
  pane = await paneOf(lead);
});

afterAll(async () => {
  await daemon?.stop();
});

describe.skipIf(process.platform !== 'linux')('what a ferret is handed to reach its daemon (SIT)', () => {
  it('names the home of the daemon that started it, beside its credential', () => {
    expect(pane['FY_SESSION_TOKEN']?.length ?? 0).toBeGreaterThan(10);
    expect(pane['FY_HOME']).toBe(daemon.home);
  });

  it('lets a plain `fy` reach that daemon', async () => {
    const answer = await status(pane);
    expect(answer.code, answer.said).toBe(0);
  });

  it('the report hooks of its own launch arrive at that daemon, which takes every one', async () => {
    const fired = await until('the tool ran its hooks', async () => {
      const text = await readFile(path.join(daemon.root, 'fired'), 'utf8').catch(() => '');
      return text === '' ? undefined : (JSON.parse(text) as readonly string[]);
    });
    expect(new Set(fired)).toEqual(new Set(['Stop', 'Notification', 'PreCompact', 'SessionStart', 'UserPromptSubmit']));
    expect(await answers(fired.length)).toEqual(fired.map(() => '202'));
  });

  it('hands it to a ferret that a ferret starts, and to one that is resumed after the daemon restarted', async () => {
    const asked = await fetch(`${daemon.url}/v1/ferrets`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${String(pane['FY_SESSION_TOKEN'])}`,
        'content-type': 'application/json',
        'x-fy-request-id': crypto.randomUUID(),
      },
      body: JSON.stringify({ folder: daemon.project, harness: 'claude-code', mode: 'interactive' }),
    });
    const said = await asked.text();
    expect(asked.status, said).toBeLessThan(300);
    const helper = (JSON.parse(said) as { id: string }).id;
    const helperPane = await paneOf(helper);
    expect(helperPane).toMatchObject({ FY_HOME: daemon.home, FY_SUB_FERRET: '1' });

    await daemon.restart();
    // The pane outlived the daemon, with the environment it was given.
    await until('the plain `fy` is answered after the restart', async () => (await status(pane)).code === 0);
    await ok('POST', `/v1/ferrets/${lead}/stop?how=now`, {});
    await ok('POST', `/v1/ferrets/${lead}/resume`, {});
    expect((await paneOf(lead))['FY_HOME']).toBe(daemon.home);
  });
});
