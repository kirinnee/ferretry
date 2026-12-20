import { afterAll, expect, test } from 'bun:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { childEnvironments, realAdapters } from '@ferretry/kernel/host';
import { keychainFinder } from '../../../../daemon/adapters/secrets/keychain-finder.ts';

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

test('fyd childEnvironments -> realAdapters -> verified keychain helper carries only the two session names', async () => {
  const root = await mkdtemp(`${tmpdir()}/keychain-env-`);
  roots.push(root);
  const program = `${root}/gjs`;
  const output = `${root}/environment`;
  await writeFile(program, `#!/bin/sh\nenv > '${output}'\nprintf '{"kind":"empty"}\\n'\n`);
  await chmod(program, 0o755);
  const source = {
    PATH: '/usr/bin:/bin',
    HOME: '/home/test',
    XDG_RUNTIME_DIR: '/run/user/1000',
    DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
    GH_TOKEN: 'must-not-leak',
    FY_TOKEN: 'must-not-leak',
    ANTHROPIC_API_KEY: 'must-not-leak',
    LD_PRELOAD: 'must-not-leak',
    GJS_DEBUG_OUTPUT: 'must-not-leak',
    SSH_AUTH_SOCK: '/agent',
  };
  const adapters = realAdapters(root, () => undefined, {
    binary: 'fy',
    childEnv: { PATH: source.PATH, HOME: source.HOME },
    ...childEnvironments(source),
  });
  let verifications = 0;
  const find = keychainFinder({
    // Only binding is a fixture: kernel binding correctly refuses executables in temporary directories.
    paths: {
      bindProgram: async path =>
        path === '/usr/bin/gjs'
          ? {
              program,
              check: { argv: [], expected: '' },
              verify: async () => {
                verifications++;
                return true;
              },
            }
          : undefined,
    },
    spawn: adapters.spawn,
    daemonId: 'env-test',
    now: () => 0,
  });
  const found = await find();
  expect(found.kind).toBe('usable');
  if (found.kind !== 'usable') throw new Error('helper unavailable');
  await found.source.read();
  expect(verifications).toBe(2);
  const environment = await readFile(output, 'utf8');
  expect(environment).toContain('DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus');
  expect(environment).toContain('XDG_RUNTIME_DIR=/run/user/1000');
  for (const name of ['GH_TOKEN', 'FY_TOKEN', 'ANTHROPIC_API_KEY', 'LD_PRELOAD', 'GJS_DEBUG_OUTPUT', 'SSH_AUTH_SOCK'])
    expect(environment).not.toContain(name);
});
