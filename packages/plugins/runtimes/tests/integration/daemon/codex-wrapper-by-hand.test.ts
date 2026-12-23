import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { readlink } from 'node:fs/promises';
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

beforeAll(async () => {
  daemon = await startFreshDaemon({ withoutClaude: true, signedInToCodex: true });
  const linked = await run([process.execPath, CLI, 'runtime', 'link', 'codex', '--yes', '--name', 'codex-default'], {
    FY_HOME: daemon.home,
    FY_URL: daemon.url,
    XDG_CONFIG_HOME: path.join(daemon.userHome, '.config'),
    XDG_CACHE_HOME: path.join(daemon.userHome, '.cache'),
  });
  expect(linked.code, `${linked.out}${linked.err}\n${daemon.logs().slice(-3000)}`).toBe(0);
});

afterAll(async () => {
  await daemon?.stop();
});

it('starts Codex by hand, signed in as the person, in the runtime’s own home', async () => {
  const ran = await run([path.join(daemon.home, 'fleet/bin/codex-default')]);

  expect(ran.err).toBe('');
  expect(ran.code).toBe(0);
  const home = /^home=(.+)$/mu.exec(ran.out)?.[1] ?? '';
  expect(home).toStartWith(path.join(daemon.home, 'fleet'));
  // One sign-in, shared in place: the runtime's home links to the person's own file and holds no copy.
  expect(await readlink(path.join(home, 'auth.json'))).toBe(path.join(daemon.userHome, '.codex/auth.json'));
  expect(ran.out).toContain('made-up-account');
});
