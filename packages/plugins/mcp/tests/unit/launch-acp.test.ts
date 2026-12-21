import { NO_HOSTED_PORT } from '@ferretry/kernel/contract';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { describe, expect, test } from 'bun:test';
import type {
  HarnessFacts,
  HarnessKey,
  LaunchPart,
  LaunchPartSource,
  LaunchSpec,
} from '@ferretry/core-ferrets/contract';
import { FAKE_HARNESS_FACTS, FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeSealedDocuments, FakeVault } from '@ferretry/core-vault/contract/testing';
import type { DaemonContext } from '@ferretry/kernel/manifest';
import type { RuntimeId } from '@ferretry/plugin-runtimes/contract';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { mcpOAuthSecretNames, type McpItem } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { McpLaunchParts } from '../../daemon/lib/launch-parts.ts';
import manifest from '../../manifest.ts';

/**
 * Review finding 2 (dsh): a harness that takes its MCP servers over ACP `session/new` (`HarnessFacts.mcp.acp`) is served the
 * profile's servers by MCP's launch parts. It is neither a recorded harness nor one that reads `${VARIABLE}`, so it used to get
 * none and its servers were dropped without a word. Fake names only.
 */
const RUNTIME = 'rt' as RuntimeId;
const spec = (harness: string): Omit<LaunchSpec, 'parts'> =>
  ({
    ferret: ferretId('f1'),
    runtime: RUNTIME,
    name: 'one',
    role: 'lead',
    harness,
    folder: '/work/app',
    home: '/homes/f1',
    instructions: [],
  }) as unknown as Omit<LaunchSpec, 'parts'>;

const ITEMS: ReadonlyMap<string, McpItem> = new Map<string, McpItem>([
  ['plain', { command: '/usr/bin/tool', args: ['--serve'], env: { MODE: 'fast' } }],
  ['remote', { url: 'https://mcp.example.test/mcp' }],
  ['vaulted', { command: '/usr/bin/tool', env: { TOKEN: '${secret:WORK_TOKEN}' } }],
  ['signed', { url: 'https://signed.example.test/mcp', auth: 'oauth' }],
]);

const composer = (acp: boolean, format: 'json' | 'none' = 'json') =>
  new McpLaunchParts({
    client: 'fy',
    items: () => ITEMS,
    // A token IS held for the signed-in server: it must still not be written for a harness that cannot read it.
    held: async () => new Set([mcpOAuthSecretNames('signed', 'https://signed.example.test/mcp').access]),
    renewal: { refreshForLaunch: async () => {} },
    mcpFormat: () => (format === 'none' ? undefined : format),
    mcpAcp: () => acp,
    layered: async () => new Set(ITEMS.keys()),
  });
const configs = (parts: readonly LaunchPart[]) =>
  Object.fromEntries(parts.flatMap(part => (part.kind === 'mcp' ? [[part.name, part.config]] : [])));

describe('the launch parts an ACP harness gets', () => {
  test('a plain stdio server, a remote one and a stored-secret one reach it as plain servers, with no env part and no sign-in rewrite', async () => {
    const parts = await composer(true).parts(spec('dsh'));
    expect(configs(parts)).toEqual({
      plain: { command: '/usr/bin/tool', args: ['--serve'], env: { MODE: 'fast' } },
      remote: { type: 'http', url: 'https://mcp.example.test/mcp' },
      // The reference stays a reference: the harness refuses it in one sentence instead of silently dropping the server.
      vaulted: { command: '/usr/bin/tool', env: { TOKEN: '${secret:WORK_TOKEN}' } },
      signed: { type: 'http', url: 'https://signed.example.test/mcp' },
    });
    expect(parts.some(part => part.kind === 'env')).toBe(false);
  });

  test('a harness that declares no MCP document and no ACP is served nothing', async () => {
    expect((await composer(false, 'none').parts(spec('dsh'))).some(part => part.kind === 'mcp')).toBe(false);
  });

  test('a recorded harness is unaffected: its signed-in server still names its token variable', async () => {
    const parts = await composer(false).parts(spec('claude-code'));
    expect(configs(parts).signed).toMatchObject({ headers: { Authorization: expect.stringContaining('Bearer ${') } });
  });
});

describe('the production wiring: the MCP daemon half asks the harness what it takes', () => {
  class DshFerrets extends FakeFerrets {
    override harnessFacts(key: HarnessKey): HarnessFacts | undefined {
      if (key === 'no-mcp') return undefined;
      return key === 'dsh'
        ? { ...FAKE_HARNESS_FACTS, mcp: { format: 'json', file: 'mcp.json', acp: true } }
        : super.harnessFacts(key);
    }
  }
  const launchFor = (ferrets: FakeFerrets): LaunchPartSource => {
    const runtimes = fakeRuntimes();
    runtimes.setProfiles([], [{ runtime: RUNTIME, profile: 'work', mcp: ['plain'], skills: [] }]);
    const half = daemon.build?.({
      manifest,
      needs: { asks: new StubAsksV2(), ferrets, vault: new FakeVault(), sealed: new FakeSealedDocuments() },
      uses: {
        usage: { enabled: () => false, current: () => undefined },
        tools: { enabled: () => false, current: () => undefined },
        claudeCode: { enabled: () => false, current: () => undefined },
        conversation: { enabled: () => false, current: () => undefined },
        logins: { enabled: () => false, current: () => undefined },
        projects: { enabled: () => false, current: () => undefined },
        runtimes: { enabled: () => true, current: () => runtimes },
        hostMcp: { enabled: () => false, current: () => undefined },
      },
      hooks: {} as never,
      kernel: {
        hosted: NO_HOSTED_PORT,
        jobs: { add: () => undefined },
        identity: { binaries: { client: 'fy' } },
        config: { collection: () => ITEMS },
        clock: { nowMs: () => 0 },
        lifecycle: { onStop: () => undefined },
        state: { read: async () => ({ ok: true, value: undefined }), write: async () => undefined },
        roots: { root: () => ({ resolve: () => ({ ok: false }) }) },
      } as unknown as DaemonContext<typeof manifest>['kernel'],
    } as DaemonContext<typeof manifest>);
    const hooks = half?.hooks as unknown as Record<string, () => readonly { item: LaunchPartSource }[]>;
    const source = hooks['launch.parts']?.()[0]?.item;
    if (source === undefined) throw new Error('MCP contributes no launch.parts source');
    return source;
  };

  test('the production source gives dsh the profile’s plain stdio server, and a harness that declares no MCP document none', async () => {
    const ferrets = new DshFerrets();
    ferrets.add({ id: ferretId('f1'), folder: '/work/app' });
    const launch = launchFor(ferrets);
    expect(configs(await launch.parts(spec('dsh') as LaunchSpec))).toEqual({
      plain: { command: '/usr/bin/tool', args: ['--serve'], env: { MODE: 'fast' } },
    });
    expect((await launch.parts(spec('no-mcp') as LaunchSpec)).some(part => part.kind === 'mcp')).toBe(false);
  });
});
