import { afterEach, expect, it, setDefaultTimeout } from 'bun:test';
import { existsSync } from 'node:fs';
import { readFile, readlink } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../../support/fresh-daemon.ts';

setDefaultTimeout(240_000);

/**
 * A person links their own Codex and types the runtime's name in a terminal. `CODEX_HOME` is set nowhere, yet the wrapper
 * refused with "CODEX_HOME is set to a relative path": the running daemon never told the wrapper where the person's Codex home is.
 */
const CLI = path.resolve(import.meta.dir, '../../../../../cli/bin/fy.ts');

let daemon: FreshDaemon;

const run = async (command: readonly string[], env: Readonly<Record<string, string>> = {}) => {
  const child = Bun.spawn([...command], {
    env: { HOME: daemon.userHome, PATH: `${path.join(daemon.root, 'bin')}:/usr/bin:/bin`, LANG: 'C.UTF-8', ...env },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, out, err };
};
const link = async (harness: 'claude' | 'codex') => {
  const linked = await run(
    [process.execPath, CLI, 'runtime', 'link', harness, '--yes', '--name', `${harness}-default`],
    {
      FY_HOME: daemon.home,
      FY_URL: daemon.url,
      XDG_CONFIG_HOME: path.join(daemon.userHome, '.config'),
      XDG_CACHE_HOME: path.join(daemon.userHome, '.cache'),
    },
  );
  expect(linked.code, `${linked.out}${linked.err}\n${daemon.logs().slice(-3000)}`).toBe(0);
};
const wrapper = (name: string) => path.join(daemon.home, 'fleet/bin', name);
const homeOf = (out: string) => /^home=(.+)$/mu.exec(out)?.[1] ?? '';

afterEach(async () => {
  await daemon?.stop();
});

it('starts Codex by hand, signed in as the person, in the runtime’s own home', async () => {
  daemon = await startFreshDaemon({ withoutClaude: true, codex: 'signed-in' });
  await link('codex');

  const ran = await run([wrapper('codex-default')]);

  expect(ran.err).toBe('');
  expect(ran.code).toBe(0);
  expect(homeOf(ran.out)).toStartWith(path.join(daemon.home, 'fleet'));
  // One sign-in, shared in place: the runtime's home links to the person's own file and holds no copy.
  expect(await readlink(path.join(homeOf(ran.out), 'auth.json'))).toBe(path.join(daemon.userHome, '.codex/auth.json'));
  expect(ran.out).toContain('made-up-account');
});

it('publishes every runtime when Codex was never started, and the first sign-in by hand is the person’s own', async () => {
  daemon = await startFreshDaemon({ signedInToClaude: true, codex: 'never-started' });
  const own = path.join(daemon.userHome, '.codex');
  await link('codex');
  await link('claude');
  // Publishing makes nothing in the person's home, and no runtime is lost over the folder that is not there.
  expect(existsSync(own)).toBe(false);
  expect(existsSync(wrapper('claude-default'))).toBe(true);

  const ran = await run([wrapper('codex-default'), 'made-up-sign-in']);

  expect(ran.err).toBe('');
  expect(ran.code).toBe(0);
  expect(await readFile(path.join(own, 'auth.json'), 'utf8')).toBe('signed-in-through-the-link\n');
});
