/**
 * `context-imports` over the real workspace's resolution: the kernel's pure wire (`@ferretry/kernel/wire`) and its
 * browser-safe session codec (`@ferretry/kernel/session`) are contract surface any package may import, while
 * `@ferretry/kernel/host` stays the shells' and the test host's.
 */
import { describe, expect, test } from 'bun:test';
import { dirname, join, relative } from 'node:path';
import { type ImportEdge, areaOf, resolveSpecifier } from '../lib/imports.ts';
import { loadWorkspace } from '../lib/workspace.ts';
import { refusal } from '../../validate/context-imports.ts';

const ws = loadWorkspace(join(import.meta.dir, '..', '..', '..'));

const moveRelayImports = {
  'tests/support/relay-machine.ts': [
    'app/carriers/router.ts',
    'app/adapters/browser-relay-dial.ts',
    'tests/support/browser-network.ts',
    'tests/support/kernel-session.ts',
    'tests/support/rendezvous-bridge.ts',
  ],
  'tests/integration/relay/resume.test.ts': ['tests/support/rendezvous-bridge.ts'],
};

function relayEdge(pkg: string, from: string, target: string): ImportEdge {
  const source = ws.byId(pkg);
  const connections = ws.byId('connections');
  if (source === undefined || connections === undefined) throw new Error('missing fixture package');
  return edge(pkg, from, relative(dirname(join(source.dir, from)), join(connections.dir, target)));
}

describe('context-imports: Move relay acceptance', () => {
  test('only the two named Move fixtures may drive the exact production carrier and rendezvous fixtures', () => {
    for (const [from, targets] of Object.entries(moveRelayImports))
      for (const target of targets) {
        const imported = relayEdge('relocate', from, target);
        expect(imported.toPkg?.id).toBe('connections');
        expect(refusal(imported)).toBeUndefined();
      }
  });

  test('other tests, product halves, packages and Connections private modules remain refused', () => {
    for (const target of moveRelayImports['tests/support/relay-machine.ts'])
      for (const [pkg, from] of [
        ['relocate', 'tests/support/other.ts'],
        ['relocate', 'app/relay-machine.ts'],
        ['relocate', 'daemon/relay-machine.ts'],
        ['accounts', 'tests/support/relay-machine.ts'],
      ])
        expect(refusal(relayEdge(pkg!, from!, target))).toContain(
          'another package is reached only through its contract',
        );
    expect(refusal(relayEdge('relocate', 'tests/support/relay-machine.ts', 'daemon/lib/relay/link.ts'))).toContain(
      'another package is reached only through its contract',
    );
  });
});

function edge(fromPackage: string, fromFile: string, specifier: string): ImportEdge {
  const fromPkg = ws.byId(fromPackage);
  if (fromPkg === undefined) throw new Error(`no package ${fromPackage}`);
  const from = join(fromPkg.dir, fromFile);
  return {
    from,
    fromPkg,
    fromArea: areaOf(fromPkg, from),
    specifier,
    line: 1,
    typeOnly: false,
    kind: 'import',
    ...resolveSpecifier(ws, from, specifier),
  };
}

describe('context-imports: the kernel wire and session subpaths', () => {
  test('a plugin half imports @ferretry/kernel/wire and @ferretry/kernel/session as it imports the contract', () => {
    for (const specifier of ['@ferretry/kernel/wire', '@ferretry/kernel/session', '@ferretry/kernel/contract']) {
      expect(refusal(edge('connections', 'daemon/lib/relay/link.ts', specifier))).toBeUndefined();
      expect(refusal(edge('connections', 'app/index.ts', specifier))).toBeUndefined();
    }
  });

  test('the push envelope is contract surface by its own subpath: the signed worker and a plugin contract import it', () => {
    const specifier = '@ferretry/kernel/contract/push-envelope';
    expect(edge('access', 'contract/push.ts', specifier).toArea).toBe('kernel-contract');
    expect(refusal(edge('access', 'contract/push.ts', specifier))).toBeUndefined();
  });

  test('the notification filter document is contract surface by its own subpath, like the envelope', () => {
    const specifier = '@ferretry/kernel/contract/notification-filter';
    expect(edge('agenda', 'app/lib/notification-filter.ts', specifier).toArea).toBe('kernel-contract');
    expect(refusal(edge('agenda', 'app/lib/notification-filter.ts', specifier))).toBeUndefined();
    expect(refusal(edge('access', 'app/lib/push-clear.ts', '@ferretry/kernel/contract/push-envelope'))).toBeUndefined();
  });

  test('the hosted app origin is contract surface by its own subpath, for the app build config Node loads', () => {
    const specifier = '@ferretry/kernel/contract/hosted-app';
    expect(edge('connections', 'contract/hosted-directory.ts', specifier).toArea).toBe('kernel-contract');
    expect(refusal(edge('connections', 'contract/hosted-directory.ts', specifier))).toBeUndefined();
  });

  test('the home port reader is contract surface by its own subpath, for the CLI that dials what the daemon binds', () => {
    const specifier = '@ferretry/kernel/contract/home-port';
    expect(edge('connections', 'contract/home-port.ts', specifier).toArea).toBe('kernel-contract');
    expect(refusal(edge('connections', 'contract/home-port.ts', specifier))).toBeUndefined();
  });

  test('the Process bus contract is contract surface by its own subpath, for hosted processes and the plugin SDK', () => {
    const specifier = '@ferretry/kernel/contract/bus';
    expect(edge('connections', 'contract/index.ts', specifier).toArea).toBe('kernel-contract');
    expect(refusal(edge('connections', 'contract/index.ts', specifier))).toBeUndefined();
  });

  test('a plugin contract may import them too (they are pure)', () => {
    expect(refusal(edge('connections', 'contract/index.ts', '@ferretry/kernel/wire'))).toBeUndefined();
  });

  test('@ferretry/kernel/host is still refused to a plugin half', () => {
    expect(refusal(edge('connections', 'daemon/lib/relay/link.ts', '@ferretry/kernel/host'))).toBe(
      '@ferretry/kernel/host is imported only by the shells and the test host',
    );
  });
});

describe('context-imports: a plugin’s halves share pure code through their own contract folder', () => {
  test('a half imports its own contract folder by relative path; another plugin’s non-contract path is refused', () => {
    expect(refusal(edge('accounts', 'daemon/lib/defaults.ts', '../../contract/shared.ts'))).toBeUndefined();
    expect(refusal(edge('accounts', 'app/screens/defaults.ts', '../../contract/shared.ts'))).toBeUndefined();
    expect(refusal(edge('accounts', 'daemon/lib/defaults.ts', '@ferretry/plugin-runtimes/contract'))).toBeUndefined();
    expect(refusal(edge('accounts', 'daemon/lib/defaults.ts', '@ferretry/plugin-runtimes/daemon'))).toContain(
      'another package is reached only through its contract',
    );
    expect(refusal(edge('accounts', 'daemon/lib/defaults.ts', '../../../runtimes/daemon/lib/x.ts'))).toContain(
      'another package is reached only through its contract',
    );
    // and its own other half stays refused: halves share only the manifest and the contract
    expect(refusal(edge('accounts', 'daemon/lib/defaults.ts', '../../app/screens/x.ts'))).toContain(
      'halves share only',
    );
  });
});

describe('context-imports: Runtimes’ public import kit', () => {
  test('an app half may import exactly the kit; every other path of Runtimes’ app half, and any other half, is refused', () => {
    expect(refusal(edge('codex', 'app/index.ts', '@ferretry/plugin-runtimes/import-kit'))).toBeUndefined();
    for (const specifier of ['@ferretry/plugin-runtimes/app', '../../runtimes/app/features/import-kit/index.ts'])
      expect(refusal(edge('codex', 'app/index.ts', specifier))).toContain(
        'another package is reached only through its contract',
      );
    expect(refusal(edge('codex', 'daemon/index.ts', '@ferretry/plugin-runtimes/import-kit'))).toContain(
      'another package is reached only through its contract',
    );
  });
});

describe('context-imports: @ferretry/kernel/worker', () => {
  test('a daemon half (its worker module) imports it; an app half or a contract does not', () => {
    expect(refusal(edge('asks', 'daemon/lib/archive/worker.ts', '@ferretry/kernel/worker'))).toBeUndefined();
    expect(refusal(edge('asks', 'app/index.ts', '@ferretry/kernel/worker'))).toBe(
      "@ferretry/kernel/worker is imported only by a daemon half's worker module",
    );
    expect(refusal(edge('asks', 'contract/index.ts', '@ferretry/kernel/worker'))).toBeDefined();
  });
});

describe('context-imports: the app shell public API', () => {
  test('an app half imports @ferretry/app, /ui and /worker; its tests also /testing', () => {
    for (const specifier of ['@ferretry/app', '@ferretry/app/ui', '@ferretry/app/worker'])
      expect(refusal(edge('connections', 'app/index.ts', specifier))).toBeUndefined();
    expect(refusal(edge('connections', 'tests/unit/app/x.test.ts', '@ferretry/app/testing'))).toBeUndefined();
  });

  test("an app half also imports the two pure subpaths a worker can carry, and nothing else of the shell's src", () => {
    for (const specifier of ['@ferretry/app/fy-render', '@ferretry/app/references/grammar'])
      expect(refusal(edge('conversation', 'app/hypermedia/x.ts', specifier))).toBeUndefined();
    expect(
      refusal(edge('conversation', 'app/hypermedia/x.ts', '@ferretry/app/src/session/session-client.ts')),
    ).toContain('only by app halves');
    expect(refusal(edge('conversation', 'daemon/index.ts', '@ferretry/app/fy-render'))).toContain('only by app halves');
  });

  test('a daemon half, a contract, or an app half reaching for the fakes is refused', () => {
    expect(refusal(edge('connections', 'daemon/index.ts', '@ferretry/app'))).toContain('only by app halves');
    expect(refusal(edge('connections', 'app/index.ts', '@ferretry/app/testing'))).toContain('only by tests');
    expect(refusal(edge('connections', 'contract/index.ts', '@ferretry/app'))).toBeDefined();
  });

  test('tests import the public API and /testing only: a private or unknown subpath of the shell is refused', () => {
    for (const specifier of ['@ferretry/app', '@ferretry/app/ui', '@ferretry/app/worker', '@ferretry/app/testing'])
      expect(refusal(edge('connections', 'tests/unit/app/x.test.ts', specifier))).toBeUndefined();
    for (const specifier of [
      '@ferretry/app/src/main.tsx',
      '@ferretry/app/src/session/session-client.ts',
      '@ferretry/app/internal',
    ])
      expect(refusal(edge('connections', 'tests/unit/app/x.test.ts', specifier))).toContain(
        "not the app shell's public API",
      );
  });
});

describe('context-imports: Create’s real paid-approval regressions', () => {
  test('only the named regression may reach exactly the Asks adapter and its service fixture', () => {
    for (const target of ['daemon/adapters/asks-port.ts', 'tests/unit/daemon/routes/support.ts']) {
      const path = '../../../../core/asks/' + target;
      expect(refusal(edge('create', 'tests/unit/spend-renewal.test.ts', path))).toBeUndefined();
      expect(refusal(edge('create', 'tests/unit/another.test.ts', path))).toBeDefined();
      expect(refusal(edge('agenda', 'tests/unit/spend-renewal.test.ts', path))).toBeDefined();
      expect(
        refusal(
          edge('create', 'daemon/lib/tests/unit/spend-renewal.test.ts', join(ws.root, 'packages/core/asks', target)),
        ),
      ).toBeDefined();
    }
    expect(
      refusal(edge('create', 'tests/unit/spend-renewal.test.ts', '../../../../core/asks/daemon/index.ts')),
    ).toBeDefined();
    expect(
      refusal(edge('create', 'daemon/lib/spend.ts', '../../../../core/asks/daemon/adapters/asks-port.ts')),
    ).toBeDefined();
  });

  test('only the sub-ferret regression can wire the real lineage service', () => {
    for (const target of [
      'daemon/adapters/asks-port.ts',
      'daemon/lib/agenda/index.ts',
      'tests/unit/daemon/routes/support.ts',
    ]) {
      const path = '../../../../core/asks/' + target;
      expect(refusal(edge('create', 'tests/unit/spend-subferret.test.ts', path))).toBeUndefined();
      expect(refusal(edge('create', 'tests/unit/another.test.ts', path))).toBeDefined();
      expect(refusal(edge('agenda', 'tests/unit/spend-subferret.test.ts', path))).toBeDefined();
      expect(
        refusal(
          edge('create', 'daemon/lib/tests/unit/spend-subferret.test.ts', join(ws.root, 'packages/core/asks', target)),
        ),
      ).toBeDefined();
    }
    expect(
      refusal(edge('create', 'tests/unit/spend-subferret.test.ts', '../../../../core/asks/daemon/index.ts')),
    ).toBeDefined();
    expect(
      refusal(edge('create', 'tests/unit/spend-renewal.test.ts', '../../../../core/asks/daemon/lib/agenda/index.ts')),
    ).toBeDefined();
  });
});

describe('context-imports: the kernel worker-db subpath', () => {
  test('a daemon half and a test may import @ferretry/kernel/worker-db; an app half, a contract and a CLI may not', () => {
    const specifier = '@ferretry/kernel/worker-db';
    expect(edge('connections', 'daemon/lib/store.ts', specifier).toArea).toBe('kernel-worker');
    expect(refusal(edge('connections', 'daemon/lib/store.ts', specifier))).toBeUndefined();
    expect(refusal(edge('connections', 'tests/unit/store.test.ts', specifier))).toBeUndefined();
    for (const from of ['app/index.ts', 'contract/index.ts', 'cli/index.ts'])
      expect(refusal(edge('connections', from, specifier))).toBeDefined();
  });

  test('the folder is the worker-db area, so its own files may import the kernel contract and host by path', () => {
    const kernel = ws.byId('kernel');
    if (kernel === undefined) throw new Error('no kernel package');
    expect(areaOf(kernel, join(kernel.dir, 'worker-db/client.ts'))).toBe('kernel-worker');
    expect(areaOf(kernel, join(kernel.dir, 'worker.ts'))).toBe('kernel-worker');
  });
});
