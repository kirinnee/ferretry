/**
 * The `gh` shim's daemon half under a test host: the plugin booted with what its `launch.parts` hook hands out, so a test asks a
 * launch source for its parts. Two rigs, each born in a unit file and shared with the integration file that runs the written shim
 * for real (tests/integration/daemon/):
 *   - `bootGhShimDaemon`: tests/unit/gh-shim.test.ts ("the daemon half") and tests/integration/daemon/gh-shim-real.test.ts;
 *   - `ghShimLaunchSources`: tests/unit/gh-shim-security.test.ts and tests/integration/daemon/gh-shim-security-real.test.ts.
 */
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import type { LaunchPart, LaunchPartSource } from '@ferretry/core-ferrets/contract';
import type { PathsPort } from '@ferretry/kernel/contract';
import { testHost } from '@ferretry/kernel/testing';
import { FakeSealedDocuments } from '@ferretry/core-vault/contract/testing';
import { gitAccountsDaemon } from '../../daemon/index.ts';
import { ghHost } from '../unit/gh-host.ts';
import { tmpRunFolder } from '../unit/run-folder.ts';

type Item = { id: string; item: { parts(spec: object): Promise<readonly LaunchPart[]> } };

/** Boots the plugin over `folder`; `held.items` are its `launch.parts` sources (`git-accounts`, `git-accounts-gh`). */
export async function bootGhShimDaemon(
  folder: ReturnType<typeof tmpRunFolder>,
  clients: readonly string[] = ['/preview/bin/fy'],
  clientName = 'fy',
) {
  const held: { items: readonly Item[] } = { items: [] };
  const impl = gitAccountsDaemon({
    runFolder: folder,
    commonDirectory: async path => (path === '/linked' ? '/linked/.git' : undefined),
  });
  const wrapped = {
    ...impl,
    build: (ctx: never) => {
      const half = (impl.build as (ctx: never) => unknown)(ctx) as {
        hooks: { 'launch.parts': () => readonly Item[] };
      };
      held.items = half.hooks['launch.parts']();
      return half;
    },
  } as unknown as ReturnType<typeof gitAccountsDaemon>;
  const gate = new FakeGate();
  const host = await testHost({
    plugins: [wrapped],
    identity: {
      daemonId: 'synthetic-daemon',
      daemonName: 'test-daemon',
      binaries: { client: clientName, daemon: 'fyd' },
    },
    ...ghHost(clients.map(path => path.slice(0, path.lastIndexOf('/'))).join(':') || '/preview/bin', clients),
    stateHomeHolding: async path => (path.startsWith('/synthetic-state/') ? '/synthetic-state' : undefined),
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { sealed: new FakeSealedDocuments(), gate },
    uses: {
      projects: {
        list: async () => [
          {
            id: 'synthetic',
            name: 'synthetic',
            path: '/linked',
            accounts: ['github-4242'],
            source: 'existing-folder',
            createdAt: '2026-11-19T00:00:00.000Z',
          },
        ],
      },
    },
    spawn: () => ({ exitCode: 1, signal: null, stdout: '', stderr: '' }),
  });
  return { host, held };
}

/**
 * The file's `source(clients, folder, linked, binding)`: the plugin's `gh` launch source over a test host, asked for the parts of a
 * launch in `/synthetic-project`. Its run folder and host are undone through the `clean` list the file's `afterEach` drains.
 */
export function ghShimLaunchSources(clean: Array<() => void | Promise<void>>) {
  return async (clients: string[], folder = tmpRunFolder(), linked = true, binding?: PathsPort['bindProgram']) => {
    clean.push(() => folder.destroy());
    let parts: () => Promise<unknown> = async () => undefined;
    let ghSource: LaunchPartSource;
    const impl = gitAccountsDaemon({
      runFolder: folder,
      commonDirectory: async path => (path === '/synthetic-project' ? '/synthetic-project/.git' : undefined),
    });
    const wrapped = {
      ...impl,
      build: (ctx: never) => {
        const built = impl.build?.(ctx) as {
          hooks: { 'launch.parts': () => readonly { id: string; item: { parts(spec: object): Promise<unknown> } }[] };
        };
        const source = built.hooks['launch.parts']().find(item => item.id === 'git-accounts-gh');
        if (source === undefined) throw new Error('missing GitHub launch source');
        ghSource = source.item as LaunchPartSource;
        parts = () => source.item.parts({ folder: '/synthetic-project' });
        return built;
      },
    };
    const host = await testHost({
      plugins: [wrapped as never],
      ...ghHost(
        [`${folder.path}/shims`, ...clients.map(path => path.slice(0, path.lastIndexOf('/')))].join(':'),
        clients,
      ),
      // Use production trust: these clients are planted fixture files, not synthetic installed clients.
      bindProgram: binding,
      fakes: { sealed: new FakeSealedDocuments(), gate: new FakeGate() },
      uses: {
        projects: {
          list: async () =>
            linked
              ? [
                  {
                    id: 'synthetic',
                    name: 'synthetic',
                    path: '/synthetic-project',
                    accounts: ['github-4242'],
                    source: 'existing-folder',
                    createdAt: '2026-11-19T00:00:00.000Z',
                  },
                ]
              : [],
        },
      },
      spawn: () => ({ exitCode: 1, signal: null, stdout: '', stderr: '' }),
    });
    clean.push(() => host.stop());
    return {
      parts: () => parts(),
      folder,
      required: () => ghSource.required,
    };
  };
}
