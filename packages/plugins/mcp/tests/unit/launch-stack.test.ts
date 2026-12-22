import { describe, expect, test } from 'bun:test';
import type { LaunchPart, LaunchSpec } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { SecretName } from '@ferretry/core-vault/contract';
import { type McpItem, mcpOAuthSecretNames, mcpWrapperUrl } from '../../contract/index.ts';
import type { LiveCatalog } from '../../daemon/lib/catalog/service.ts';
import { claudeServers } from '../../daemon/lib/inventory/declarations.ts';
import { McpLaunchParts } from '../../daemon/lib/launch-parts.ts';

/**
 * Where three rules meet in one launch: grants belong to a launch attempt, the owner can switch the gateway off, and each
 * harness is written only what it can renew (Codex under a separate name). Fake hosts, names and credentials only.
 */
const SERVER = 'https://mcp.example.test/mcp';
const SSE_SERVER = 'https://mcp.example.test/sse';
const REPO_URL = 'https://repo.example.test/mcp';
const REPO_SSE = 'https://repo.example.test/sse';
const SUBJECT = 'grafana..0123456789ab';
const NAMES = mcpOAuthSecretNames('linear', SERVER);
const SSE_NAMES = mcpOAuthSecretNames('legacy', SSE_SERVER);
const REPO_NAMES = mcpOAuthSecretNames(SUBJECT, REPO_URL);
const REPO_SSE_NAMES = mcpOAuthSecretNames('oldrepo', REPO_SSE);
const WRAPPER = mcpWrapperUrl('127.0.0.1', 41_000, 'f1'.padEnd(43, 'z'));
const DISABLED = { url: 'http://localhost.invalid/', enabled: false };

const ITEMS = new Map<string, McpItem>([
  ['linear', { url: SERVER, auth: 'oauth' }],
  ['legacy', { url: SSE_SERVER, auth: 'oauth' }],
]);

const repoServer = (entry: Record<string, unknown>) => ({
  repo: { name: 'infra', root: '/work/app' },
  file: '/work/app/.mcp.json',
  format: 'json',
  declaration: claudeServers({ mcpServers: { x: entry } }).servers[0],
  digest: 'd'.repeat(64),
});
const LIVE = {
  items: ITEMS,
  blocked: [],
  repo: [
    { name: 'grafana', subject: SUBJECT, server: repoServer({ type: 'http', url: REPO_URL }) },
    { name: 'oldrepo', subject: 'oldrepo', server: repoServer({ type: 'sse', url: REPO_SSE }) },
  ],
} as unknown as LiveCatalog;

const specFor = (harness: string): Omit<LaunchSpec, 'parts'> =>
  ({
    ferret: ferretId('f1'),
    runtime: 'rt',
    name: 'one',
    role: 'lead',
    harness,
    folder: '/work/app',
    home: '/homes/f1',
    instructions: [],
  }) as unknown as Omit<LaunchSpec, 'parts'>;

/** `variables` reads tokens from its environment, `acp` can read none: the two kinds of harness beside Claude and Codex. */
const HARNESSES = ['claude-code', 'codex', 'variables', 'acp'] as const;

function rig(options: { enabled?: boolean; parked?: boolean; flipWhileReserving?: boolean } = {}) {
  const gateway = { enabled: options.enabled ?? true };
  const endpoints: { server: string; attempt?: string }[] = [];
  const launched: { servers: string[]; attempt: string | undefined }[] = [];
  const saved: { bindings: Record<string, SecretName>; attempt: string | undefined }[] = [];
  const launch = new McpLaunchParts({
    client: 'fy',
    items: () => ITEMS,
    held: async () => new Set([NAMES.access, SSE_NAMES.access, REPO_NAMES.access, REPO_SSE_NAMES.access]),
    renewal: { refreshForLaunch: async () => undefined },
    mcpFormat: harness => (harness === 'codex' ? 'toml' : 'json'),
    mcpEnvVariables: harness => harness === 'variables',
    mcpAcp: harness => harness === 'acp',
    layered: async () => new Set(),
    catalog: { live: async () => LIVE },
    reservedNames: async () => {
      if (options.flipWhileReserving === true) gateway.enabled = !gateway.enabled;
      return new Set<string>();
    },
    tokenBindings: {
      preparing: async () => async (bindings, attempt) =>
        void saved.push({ bindings: Object.fromEntries(bindings), attempt }),
      committed: async () => new Map(),
    },
    wrappers: {
      preparing: async () => 'attempt-1',
      endpoint: async ({ server, attempt }) => {
        endpoints.push({ server, ...(attempt === undefined ? {} : { attempt }) });
        return options.parked === true ? undefined : WRAPPER;
      },
      launched: (_ferret, servers, attempt) => void launched.push({ servers: [...servers].sort(), attempt }),
    },
    wrappersEnabled: () => gateway.enabled,
  });
  return { launch, endpoints, launched, saved };
}

const configs = (parts: readonly LaunchPart[]): Record<string, unknown> =>
  Object.fromEntries(parts.flatMap(part => (part.kind === 'mcp' ? [[part.name, part.config]] : [])));

describe('a Codex repository server under its separate name', () => {
  test('its grant and the servers handed over name the sign-in subject, for one attempt, and never the alias', async () => {
    const t = rig();
    const parts = await t.launch.parts(specFor('codex'));
    expect(configs(parts)).toEqual({
      linear: { url: WRAPPER },
      'grafana-wrapped': { url: WRAPPER },
      grafana: DISABLED,
      oldrepo: DISABLED,
    });
    expect(parts.find(part => part.kind === 'mcp' && part.name === 'grafana-wrapped')).toMatchObject({
      pin: true,
      yieldsTo: 'settings',
    });
    expect(t.endpoints).toEqual([
      { server: 'linear', attempt: 'attempt-1' },
      { server: SUBJECT, attempt: 'attempt-1' },
    ]);
    expect(t.launched).toEqual([{ servers: [SUBJECT, 'linear'].sort(), attempt: 'attempt-1' }]);
  });

  test('a parked wrapper hands nothing over: the original name stays off and no server is recorded', async () => {
    const t = rig({ parked: true });
    expect(configs(await t.launch.parts(specFor('codex')))).toEqual({ grafana: DISABLED, oldrepo: DISABLED });
    expect(t.launched).toEqual([{ servers: [], attempt: 'attempt-1' }]);
  });

  test('the sweep and the token route read the same subjects without a grant, a launch record or a saved row', async () => {
    const t = rig();
    expect(await t.launch.wrappedServers(specFor('codex'))).toEqual(new Set(['linear', SUBJECT]));
    await t.launch.bindings(specFor('codex'));
    expect([t.endpoints, t.launched, t.saved]).toEqual([[], [], []]);
  });

  test('the gateway switched while Codex names are being reserved changes nothing in that read', async () => {
    const launching = rig({ flipWhileReserving: true });
    expect(configs(await launching.launch.parts(specFor('codex')))).toMatchObject({
      linear: { url: WRAPPER },
      'grafana-wrapped': { url: WRAPPER },
      grafana: DISABLED,
    });
    const sweeping = rig({ flipWhileReserving: true });
    expect(await sweeping.launch.wrappedServers(specFor('codex'))).toEqual(new Set(['linear', SUBJECT]));
  });
});

describe('the gateway switched off', () => {
  test.each(HARNESSES)('%s is given no wrapper address, no grant and no alias', async harness => {
    const t = rig({ enabled: false });
    const parts = await t.launch.parts(specFor(harness));
    expect(t.endpoints).toEqual([]);
    expect(t.launched).toEqual([{ servers: [], attempt: 'attempt-1' }]);
    expect(JSON.stringify(parts)).not.toContain(WRAPPER);
    expect(Object.keys(configs(parts))).not.toContain('grafana-wrapped');
  });

  test('a Codex repository server keeps its own name, switched on and pinned, with its launch-time variable', async () => {
    const parts = await rig({ enabled: false }).launch.parts(specFor('codex'));
    expect(configs(parts)).toEqual({
      linear: { url: SERVER, bearer_token_env_var: NAMES.variable },
      grafana: { url: REPO_URL, bearer_token_env_var: REPO_NAMES.variable },
      oldrepo: DISABLED,
    });
    expect(parts.every(part => part.kind !== 'mcp' || part.pin === true)).toBe(true);
  });

  test('an ACP harness is written no signed-in server, the machine’s or the repository’s', async () => {
    expect(configs(await rig({ enabled: false }).launch.parts(specFor('acp')))).toEqual({});
  });
});

describe('an /sse server and the saved evidence', () => {
  test.each([true, false])(
    'gateway %p: only Claude is written one, from the machine or a repository',
    async enabled => {
      for (const harness of HARNESSES) {
        const written = JSON.stringify(await rig({ enabled }).launch.parts(specFor(harness)));
        expect([harness, written.includes(SSE_SERVER), written.includes(REPO_SSE)]).toEqual([
          harness,
          harness === 'claude-code',
          harness === 'claude-code',
        ]);
      }
    },
  );

  const direct = { [NAMES.variable]: NAMES.access, [REPO_NAMES.variable]: REPO_NAMES.access };
  const sse = { [SSE_NAMES.variable]: SSE_NAMES.access, [REPO_SSE_NAMES.variable]: REPO_SSE_NAMES.access };
  test.each([
    ['claude-code', true, sse],
    ['claude-code', false, { ...direct, ...sse }],
    ['codex', true, {}],
    ['codex', false, direct],
    ['variables', true, {}],
    ['variables', false, direct],
    ['acp', true, {}],
    ['acp', false, {}],
  ] as const)(
    '%s, gateway %p: the row names exactly the tokens the launch was written',
    async (harness, enabled, row) => {
      const t = rig({ enabled });
      await t.launch.parts(specFor(harness));
      expect(t.saved).toEqual([{ bindings: row, attempt: 'attempt-1' }]);
    },
  );
});
