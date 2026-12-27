/** A start through the WHOLE plugin over the kernel's own roots (no folder of the test's own): what Git is handed, and the file behind it. */
import { expect, test } from 'bun:test';
import type { LaunchPart } from '@ferretry/core-ferrets/contract';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeSealedDocuments } from '@ferretry/core-vault/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import { gitAccountsDaemon } from '../../daemon/index.ts';
import { ghHost } from './gh-host.ts';

type Source = { readonly id: string; readonly item: { parts(spec: object): Promise<readonly LaunchPart[]> } };

test('a folder above a linked repository: the start names the settings file, and it stands on the disk', async () => {
  let sources: readonly Source[] = [];
  const plugin = gitAccountsDaemon({ commonDirectory: async () => undefined });
  const wrapped = {
    ...plugin,
    build: (context: never) => {
      const half = (plugin.build as (context: never) => { hooks: { 'launch.parts': () => readonly Source[] } })(context);
      sources = half.hooks['launch.parts']();
      return half;
    },
  } as unknown as typeof plugin;
  const repos = [{ path: '.', remote: 'https://github.com/acme/app' }];
  const project = { id: 'p', name: 'p', path: '/code/app', accounts: ['github-4242'], repos, source: 'existing-folder' };
  const host = await testHost({
    plugins: [wrapped],
    ...ghHost(),
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { sealed: new FakeSealedDocuments(), gate: new FakeGate() },
    uses: { projects: { list: async () => [project] } },
    spawn: () => ({ exitCode: 1, signal: null, stdout: '', stderr: '' }),
  });
  try {
    const parts = await sources.find(each => each.id === 'git-accounts')?.item.parts({ folder: '/code' });
    console.log('DEBUG', JSON.stringify(parts).slice(0, 300), await Bun.file('/tmp/flor-debug').text().catch(() => 'none'));
    const env = parts?.flatMap(part => (part.kind === 'pane-env' ? [part.env] : []))[0]?.['GIT_CONFIG_PARAMETERS'] ?? '';
    const file = /'include\.path'='([^']+)'$/u.exec(env)?.[1] ?? '';
    expect(file).toEndWith('/closed-pushes.gitconfig');
    expect(host.roots.get(file)).toContain('pushInsteadOf = "git@github.com:acme/app"');
  } finally {
    await host.stop();
  }
});
