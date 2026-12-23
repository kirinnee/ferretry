/**
 * A Codex ferret's reports, from a REAL launch: the real `fyd` on an empty home, the real pinned Codex (no login, a loopback model), one
 * ferret asked for over the daemon's own API. Nothing here sets a pane variable: `report-hooks.test.ts` gives its pane `FY_HOME` and
 * the credential by hand, so it could not see that no pane of a real daemon had the first, and every report ended before it was sent.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir, rename, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../../../runtimes/tests/support/fresh-daemon.ts';
import { loopbackConfig, loopbackModel, until } from '../support/launch-world.ts';
import { binary, skipSit } from '../support/sit-binary.ts';

setDefaultTimeout(240_000);

/** The daemon asks Codex about the hooks 5 s after it starts and gives the answer 10 s: by then it is there. */
const HOOKS_CHECKED_MS = 16_000;

let model: ReturnType<typeof loopbackModel> | undefined;
let daemon: FreshDaemon | undefined;
let front: ReturnType<typeof Bun.serve> | undefined;
/** Every report a hook sent: its kind and what the DAEMON answered. The credential is passed on and never kept. */
const reports: string[] = [];

/** Stands on the daemon's own socket, where a hook looks for it, and passes every request on to the daemon. */
async function lookThrough(home: string): Promise<ReturnType<typeof Bun.serve>> {
  const socket = join(home, 'run', 'fyd.sock');
  const real = join(home, 'run', 'fyd-real.sock');
  await rename(socket, real);
  return Bun.serve({
    unix: socket,
    async fetch(request) {
      const body = await request.text();
      const answer = await fetch(request.url, {
        unix: real,
        method: request.method,
        headers: request.headers,
        ...(body === '' ? {} : { body }),
      });
      if (new URL(request.url).pathname === '/v1/ferrets/hook-event')
        reports.push(`${(JSON.parse(body) as { kind: string }).kind} ${String(answer.status)}`);
      return new Response(await answer.arrayBuffer(), { status: answer.status, headers: answer.headers });
    },
  });
}

/** What the ferrets' panes show. */
const panes = (home: string): string => {
  const tmux = (...args: string[]) =>
    Bun.spawnSync(['tmux', '-S', join(home, 'state/terminals/tmux.sock'), ...args]).stdout.toString();
  return tmux('list-panes', '-a', '-F', '#{pane_id}')
    .split('\n')
    .filter(id => id !== '')
    .map(id => tmux('capture-pane', '-p', '-t', id).trimEnd())
    .join('\n=====\n');
};

beforeAll(async () => {
  if (skipSit) return;
  if (binary === undefined) throw new Error('CODEX_SIT_BINARY must name the pinned release');
  const codex = binary;
  const asked = loopbackModel();
  model = asked;
  const fresh = await startFreshDaemon({
    withoutClaude: true,
    prepare: async ({ bin, userHome, project }) => {
      // A link, never a chmod through it: the file is shared, and a new ctime makes it a new Codex to every daemon that uses it.
      await symlink(codex, join(bin, 'codex'));
      const bash = Bun.which('bash');
      if (bash !== null) await symlink(bash, join(bin, 'sh'));
      const home = join(userHome, '.codex');
      await mkdir(home, { mode: 0o700 });
      await writeFile(
        join(home, 'config.toml'),
        `${loopbackConfig(asked.server.port ?? 0).replace('env_key = "FAKE_KEY"\n', '')}[projects.${JSON.stringify(project)}]\ntrust_level = "trusted"\n`,
      );
      await writeFile(join(home, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'synthetic-not-a-real-key' }), {
        mode: 0o600,
      });
    },
  });
  daemon = fresh;
  const checked = Bun.sleep(HOOKS_CHECKED_MS);
  // Limits off, as the owner does it at the machine, so no systemd scope is ever asked for.
  await writeFile(join(fresh.home, 'config/limits.yaml'), 'enabled: false\n');
  for (let tries = 0, confirmed = false; !confirmed && tries < 100; tries += 1) {
    const status = await fresh.call('GET', '/v1/config/status');
    for (const item of (status.json?.pending ?? []) as { path: string; etag: string }[]) {
      if (!item.path.startsWith('limits')) continue;
      await fresh.call('POST', '/v1/config/confirm', { path: item.path, etag: item.etag });
      confirmed = true;
    }
    if (!confirmed) await Bun.sleep(300);
  }
  const staged = await fresh.call('POST', '/v1/runtimes/proposals', {
    change: { kind: 'setup.import', include: ['codex'] },
  });
  expect(staged.status, staged.text).toBe(200);
  const applied = await fresh.call('POST', `/v1/runtimes/proposals/${String(staged.json.id)}/apply`, {});
  expect(applied.status, applied.text).toBe(200);
  await checked;
  front = await lookThrough(fresh.home);
});

afterAll(async () => {
  front?.stop(true);
  await daemon?.stop();
  model?.server.stop(true);
});

test.skipIf(skipSit)(
  'the first Codex ferret of a real daemon reports its turn end, and the daemon takes it',
  async () => {
    const fresh = daemon as FreshDaemon;
    const listed = await fresh.call('GET', '/v1/runtimes');
    const runtime = (listed.json.runtimes as { name: string }[])[0]?.name;
    const started = await fresh.call('POST', '/v1/ferrets', {
      folder: fresh.project,
      harness: 'codex',
      mode: 'auto',
      runtime,
      prompt: 'hello',
    });
    expect(started.status, started.text).toBe(201);
    const seen = () =>
      `${panes(fresh.home)}\nreports: ${reports.join(', ')}\nmodel asked: ${String(model?.asked.length)}`;
    await until('the model asked', () => (model?.asked.length ?? 0) > 0, seen);
    await until("the turn's end told to the daemon", () => reports.length > 0, seen);
    expect(reports[0]).toBe('turn-done 202');
    expect(panes(fresh.home)).not.toContain('need review');
  },
);
