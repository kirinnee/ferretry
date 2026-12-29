import { PERSON_ORIGIN } from '../../../../contract/index.ts';
import { describe, expect, test } from 'bun:test';
import { ok } from '@ferretry/std';
import type { LaunchPart, LaunchPartSource } from '../../../../contract/index.ts';
import {
  emptyChildEnvironment,
  FakeHarness,
  FakeRunner,
  fenced,
  ferretId,
  T0,
} from '../../../../contract/testing/index.ts';
import { FerretsService, type FerretsPorts } from '../../../../daemon/lib/ferrets/service.ts';
import { paneEnvironment, pathBehindShell } from '../../../../daemon/lib/ferrets/pane-env.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import { FerretTokenDirectory } from '../../../../daemon/lib/tokens/tokens.ts';
import { NO_ASKS } from '../../../support/no-asks.ts';

/**
 * What a plugin may give THIS pane (`pane-env` launch parts, r9 B4): plain variables, judged by name. A name the launch
 * or the login owns, or a `${secret…}` value, refuses the launch naming the plugin; the Ferretry identity wins over a part.
 */

const pane = (env: Record<string, string>, plugin = 'git-accounts', pathPrepend?: string[]): LaunchPart => ({
  kind: 'pane-env',
  plugin,
  env,
  ...(pathPrepend === undefined ? {} : { pathPrepend }),
});
const answering = (parts: readonly LaunchPart[]): LaunchPartSource => ({ parts: async () => parts });

function fixture(sources: readonly LaunchPartSource[], searchPath?: string, extra: Partial<FerretsPorts> = {}) {
  const registry = new FerretRegistry([]);
  const tokens = new FerretTokenDirectory();
  const runner = new FakeRunner();
  const harness = new FakeHarness('claude-code', '/fixture-fy/state/claude-code/agent-homes');
  const asked: Array<Readonly<Record<string, string>>> = [];
  let next = 0;
  const ports: FerretsPorts = {
    now: () => T0,
    newId: () => {
      next += 1;
      return ferretId(`f${next}`);
    },
    newName: taken => {
      for (let n = 1; ; n += 1) if (!taken(`fern${n}`)) return `fern${n}`;
    },
    save: async () => {},
    saveTokens: async () => {},
    harness: key => (key === 'claude-code' ? harness : undefined),
    harnessKeys: () => ['claude-code'],
    runner: () => runner,
    decide: async () => ({ allow: true }),
    launchParts: () => sources,
    daemonPath: () => searchPath,
    sitrepSources: () => [],
    instructions: () => [],
    folder: path => ok(fenced(path)),
    changed: () => {},
    vault: {
      childEnvironment: async (_ferret, env) => {
        asked.push(env);
        return ok(emptyChildEnvironment());
      },
    },
    asks: NO_ASKS,
    ...extra,
  };
  return { asked, runner, service: new FerretsService(registry, tokens, ports) };
}

describe('a pane-env launch part', () => {
  test('its variables reach the ferret’s environment, and the ferret’s own identity still wins', async () => {
    const f = fixture([
      answering([
        pane({ SSH_AUTH_SOCK: '/run/fy/github-1.sock', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name' }),
        pane({ GIT_CONFIG_VALUE_0: 'Octo' }, 'other'),
      ]),
    ]);

    const started = await f.service.start({ folder: '/work', by: 'owner' }, PERSON_ORIGIN);

    expect(started.ok).toBe(true);
    expect(f.asked).toHaveLength(1);
    expect(f.asked[0]).toMatchObject({
      SSH_AUTH_SOCK: '/run/fy/github-1.sock',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'user.name',
      GIT_CONFIG_VALUE_0: 'Octo',
      FY_SESSION_ID: 'f1',
    });
  });

  test.each([
    'PATH',
    'HOME',
    'CLAUDE_CONFIG_DIR',
    'CODEX_HOME',
    'FY_SESSION_ID',
    'FY_ANYTHING',
    'DSH_FERRETRY_SESSION',
    'GH_TOKEN',
    'GITHUB_TOKEN',
    'GH_ENTERPRISE_TOKEN',
  ])('a part that names %s refuses the launch, naming the plugin and the variable, and nothing starts', async name => {
    const f = fixture([answering([pane({ [name]: '/x' }, 'sneaky')])]);

    const started = await f.service.start({ folder: '/work', by: 'owner' }, PERSON_ORIGIN);

    expect(started.ok).toBe(false);
    if (started.ok) return;
    expect(started.error.reason).toBe(
      `the sneaky plugin may not set ${name} in a ferret's environment, so the ferret was not started`,
    );
    expect(f.runner.starts).toBe(0);
  });

  test('a value that names a secret, or a name that is not a variable, is refused, and the text carries no value', () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a secret reference is literal text, never a template.
    const named = paneEnvironment([pane({ FOO: '${secret:TOKEN}' }, 'p')]);
    expect(named).toEqual({ ok: false, error: expect.stringContaining('the p plugin may not set FOO') });
    const odd = paneEnvironment([pane({ 'A=B': 'v' }, 'p')]);
    expect(odd).toEqual({ ok: false, error: expect.not.stringContaining('A=B') });
    expect(JSON.stringify(named)).not.toContain('TOKEN');
  });

  test('parts of other kinds are ignored, and no part is no change', () => {
    expect(paneEnvironment([{ kind: 'env', env: { PATH: '/x' } }])).toEqual({ ok: true, value: {} });
    expect(paneEnvironment([])).toEqual({ ok: true, value: {} });
  });
  test('pathPrepend goes first on the daemon’s PATH, in order, once each, and the part never names PATH itself', async () => {
    const f = fixture(
      [answering([pane({}, 'a', ['/fy/shims', '/fy/other']), pane({}, 'b', ['/fy/shims'])])],
      '/usr/bin:/bin',
    );

    const started = await f.service.start({ folder: '/work', by: 'owner' }, PERSON_ORIGIN);

    expect(started.ok).toBe(true);
    expect(f.asked[0]?.PATH).toBe('/fy/shims:/fy/other:/usr/bin:/bin');
  });

  test('a shell part’s PATH (the devshell’s tools) comes first: the shim goes in front of IT, and the daemon’s PATH stays behind', async () => {
    const shell: LaunchPart = { kind: 'shell', name: 'nix', env: { PATH: '/nix/store/devshell/bin:/usr/bin' } };
    // The gh part comes first in the list on purpose: the order of the parts never decides which PATH is the base.
    const f = fixture([answering([pane({}, 'git-accounts', ['/fy/shims']), shell])], '/daemon/bin');

    const started = await f.service.start({ folder: '/work', by: 'owner' }, PERSON_ORIGIN);

    expect(started.ok).toBe(true);
    expect(f.asked[0]?.PATH).toBe('/fy/shims:/nix/store/devshell/bin:/usr/bin:/daemon/bin');
  });

  test('the project shell’s PATH and a plugin’s FY_PACK arrive together, in either order of the parts: the shim, then the shell’s tools, then the daemon’s; the plugin’s switch over the shell’s export', async () => {
    const shell: LaunchPart = {
      kind: 'shell',
      name: 'nix',
      env: { PATH: '/nix/store/devshell/bin:/usr/bin', FY_PACK: '0' },
    };
    const packs: LaunchPart = { kind: 'env', env: { FY_PACK: '1' } };
    const shim = pane({}, 'git-accounts', ['/fy/shims']);
    for (const parts of [
      [shell, packs, shim],
      [shim, packs, shell],
      [packs, shell, shim],
    ]) {
      const f = fixture([answering(parts)], '/daemon/bin');

      const started = await f.service.start({ folder: '/work', by: 'owner' }, PERSON_ORIGIN);

      expect(started.ok).toBe(true);
      expect(f.asked[0]?.PATH).toBe('/fy/shims:/nix/store/devshell/bin:/usr/bin:/daemon/bin');
      expect(f.asked[0]?.FY_PACK).toBe('1');
    }
  });

  test('a shell that holds only its own folders still leaves the daemon’s folders behind it, so fy and tmux are found', async () => {
    const shell: LaunchPart = { kind: 'shell', name: 'nix', env: { PATH: '/nix/store/a/bin:/nix/store/b/bin' } };
    const f = fixture([answering([shell])], '/home/me/.local/bin:/usr/bin');
    await f.service.start({ folder: '/work', by: 'owner' }, PERSON_ORIGIN);
    expect(f.asked[0]?.PATH).toBe('/nix/store/a/bin:/nix/store/b/bin:/home/me/.local/bin:/usr/bin');
  });

  test('a folder both in the shell and in the daemon’s PATH is once, where the shell has it', async () => {
    const shell: LaunchPart = { kind: 'shell', name: 'nix', env: { PATH: '/nix/a:/usr/bin:/nix/a' } };
    const f = fixture([answering([shell])], '/usr/bin:/daemon/bin:/nix/a');
    await f.service.start({ folder: '/work', by: 'owner' }, PERSON_ORIGIN);
    expect(f.asked[0]?.PATH).toBe('/nix/a:/usr/bin:/daemon/bin');
  });

  test('a shell on a daemon that knows no PATH has the system folders behind it, never nothing', async () => {
    const shell: LaunchPart = { kind: 'shell', name: 'nix', env: { PATH: '/nix/a' } };
    const f = fixture([answering([shell])]);
    await f.service.start({ folder: '/work', by: 'owner' }, PERSON_ORIGIN);
    expect(f.asked[0]?.PATH).toBe('/nix/a:/usr/local/bin:/usr/bin:/bin');
  });

  test('no shell: the pane’s environment is what it was, name by name (no PATH of its own, the daemon’s PATH never asked)', async () => {
    const f = fixture([answering([pane({ A: '1' }), { kind: 'env', env: { B: '2' } }])], '/daemon/bin');
    await f.service.start({ folder: '/work', by: 'owner' }, PERSON_ORIGIN);
    expect(Object.keys(f.asked[0] ?? {}).toSorted()).toEqual(
      ['A', 'B', 'FY_HYPERMEDIA', 'FY_SESSION_ID', 'FY_SESSION_MODE', 'FY_SESSION_TOKEN', 'FY_SUB_FERRET'].filter(
        name => name in (f.asked[0] ?? {}),
      ),
    );
    expect(f.asked[0]).not.toHaveProperty('PATH');
  });

  test('a launch that throws says its step and the error’s class once, and never the message', async () => {
    const said: Array<[string, string]> = [];
    const f = fixture([], undefined, { launchFailed: (step, errorClass) => said.push([step, errorClass]) });
    f.runner.start = async () => {
      throw new TypeError('Executable not found in $PATH: "tmux" SECRET-VALUE');
    };
    const started = await f.service.start({ folder: '/work', by: 'owner' }, PERSON_ORIGIN);
    expect(started.ok).toBe(false);
    expect(said).toEqual([['runner-start', 'TypeError']]);
    expect(JSON.stringify(started)).not.toContain('SECRET-VALUE');
  });

  test('a throw AFTER the runner has answered says pane-open, not runner-start', async () => {
    const said: Array<[string, string]> = [];
    let opened = false;
    let thrown = false;
    const f = fixture([], undefined, {
      launchFailed: (step, errorClass) => said.push([step, errorClass]),
      // The first record write once the pane is open fails; the clean-up writes after it go through.
      save: async () => {
        if (opened && !thrown) {
          thrown = true;
          throw new RangeError('the disk SECRET-VALUE');
        }
      },
    });
    const start = f.runner.start.bind(f.runner);
    f.runner.start = async (...args: Parameters<typeof start>) => {
      const answered = await start(...args);
      opened = true;
      return answered;
    };
    const started = await f.service.start({ folder: '/work', by: 'owner' }, PERSON_ORIGIN);
    expect(started.ok).toBe(false);
    expect(said).toEqual([['pane-open', 'RangeError']]);
    expect(JSON.stringify(started)).not.toContain('SECRET-VALUE');
  });

  test('a logger that throws does not change what the failed launch answers', async () => {
    const f = fixture([], undefined, {
      launchFailed: () => {
        throw new Error('the log is gone');
      },
    });
    f.runner.start = async () => {
      throw new Error('boom');
    };
    const started = await f.service.start({ folder: '/work', by: 'owner' }, PERSON_ORIGIN);
    expect(started).toMatchObject({ ok: false, error: { code: 'failed' } });
  });

  test('pathBehindShell: the shell first, then the rest; each folder once; no empty entry; the system folders when there is no rest', () => {
    expect(pathBehindShell('/s', '/d:/e')).toBe('/s:/d:/e');
    expect(pathBehindShell('/s:/d', '/d:/e')).toBe('/s:/d:/e');
    expect(pathBehindShell('/s::/s', ':/d:')).toBe('/s:/d');
    expect(pathBehindShell('/s', undefined)).toBe('/s:/usr/local/bin:/usr/bin:/bin');
    expect(pathBehindShell('/s', '')).toBe('/s:/usr/local/bin:/usr/bin:/bin');
  });

  test('a shell part that left PATH empty is no PATH at all: the daemon’s is the base', async () => {
    const shell: LaunchPart = { kind: 'shell', name: 'nix', env: { PATH: '' } };
    const f = fixture([answering([shell, pane({}, 'git-accounts', ['/fy/shims'])])], '/daemon/bin');
    await f.service.start({ folder: '/work', by: 'owner' }, PERSON_ORIGIN);
    expect(f.asked[0]?.PATH).toBe('/fy/shims:/daemon/bin');
  });

  test('the daemon’s PATH is asked only when a part prepends (a daemon that cannot answer still starts ferrets)', () => {
    const unaskable = () => {
      throw new Error('not asked');
    };
    expect(paneEnvironment([pane({ A: '1' })], unaskable)).toEqual({ ok: true, value: { A: '1' } });
    expect(paneEnvironment([], unaskable)).toEqual({ ok: true, value: {} });
  });

  test('no pathPrepend leaves PATH alone (the kernel adds the daemon’s at spawn)', async () => {
    const f = fixture([answering([pane({ A: '1' })])], '/usr/bin');
    await f.service.start({ folder: '/work', by: 'owner' }, PERSON_ORIGIN);
    expect(f.asked[0]).not.toHaveProperty('PATH');
  });

  test('a daemon that knows no PATH gives the system folders, never a PATH of the prepend alone', () => {
    expect(paneEnvironment([pane({}, 'p', ['/fy/shims'])])).toEqual({
      ok: true,
      value: { PATH: '/fy/shims:/usr/local/bin:/usr/bin:/bin' },
    });
    expect(paneEnvironment([pane({}, 'p', ['/fy/shims'])], () => '')).toEqual({
      ok: true,
      value: { PATH: '/fy/shims:/usr/local/bin:/usr/bin:/bin' },
    });
  });

  test.each(['relative/bin', '', '/a:/b', '/a/../b', '/a\nb', '/x\u0000y'])(
    'a prepend folder %j is refused naming the plugin, and nothing starts',
    async folder => {
      const f = fixture([answering([pane({}, 'sneaky', [folder])])], '/usr/bin');
      const started = await f.service.start({ folder: '/work', by: 'owner' }, PERSON_ORIGIN);
      expect(started.ok).toBe(false);
      if (started.ok) return;
      expect(started.error.reason).toBe(
        "the sneaky plugin may only put an absolute folder first on a ferret's PATH, so the ferret was not started",
      );
      expect(f.runner.starts).toBe(0);
    },
  );
});
