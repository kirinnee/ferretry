import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import type { KernelPorts, RootHandle } from '@ferretry/kernel/contract';
import { join } from 'node:path';
import type { HarnessFacts, LaunchPart, LaunchSpec } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { SecretName } from '@ferretry/core-vault/contract';
import { type McpItem, mcpOAuthSecretNames, mcpWrapperUrl } from '../../contract/index.ts';
import { McpLaunchParts } from '../../daemon/lib/launch-parts.ts';

/**
 * EVERY HARNESS THAT DECLARES MCP FACTS is served a signed-in server the same way (docs/mcp-oauth.md › One wrapper per server):
 * a streamable-HTTP server is the wrapper's plain address, a server nobody signed in to is left out, and a legacy `/sse` server
 * (which has no wrapper) is written only for Claude, the one harness with a `headersHelper` to renew its token. The harnesses are
 * DISCOVERED, never listed here: every manifest's `harnesses` registration must yield its facts, so a harness added
 * tomorrow is covered by this file the day it lands. Fake hosts, names and credentials only.
 */

const PLUGINS = join(import.meta.dir, '../../..');

interface Harness {
  /** The registered harness key, including each distinct mode of a plugin. */
  readonly label: string;
  readonly plugin: string;
  readonly key: string;
  readonly facts: HarnessFacts;
}

/** Registered keys come from evaluated manifests, including every mode of a plugin. Facts are values, never source spellings. */
async function discover(): Promise<readonly Harness[]> {
  const found: Harness[] = [];
  const looksLikeFacts = (value: unknown): value is HarnessFacts =>
    typeof value === 'object' && value !== null && 'mcp' in value && 'displayName' in value;
  for (const plugin of readdirSync(PLUGINS).sort()) {
    const path = join(PLUGINS, plugin, 'manifest.ts');
    if (!existsSync(path)) continue;
    const { default: manifest } = await import(path);
    const keys: string[] = (manifest.hooks?.takes ?? [])
      .filter((entry: { hook: { name: string } }) => entry.hook.name === 'harnesses')
      .map((entry: { key: string }) => entry.key);
    if (keys.length === 0) continue;
    const facts = new Map<string, HarnessFacts>();
    for (const file of ['daemon/lib/home.ts', 'daemon/lib/facts.ts', 'daemon/lib/harness/facts.ts']) {
      const source = join(PLUGINS, plugin, file);
      if (!existsSync(source)) continue;
      for (const value of Object.values(await import(source))) {
        if (looksLikeFacts(value)) facts.set('', value);
        else if (typeof value === 'object' && value !== null)
          for (const [mode, each] of Object.entries(value)) if (looksLikeFacts(each)) facts.set(mode, each);
      }
    }
    for (const key of keys) {
      const own = facts.get('') ?? [...facts].find(([mode]) => key.endsWith('-' + mode))?.[1];
      if (own === undefined) throw new Error('No MCP facts for registered harness ' + key);
      found.push({ label: key, key, plugin, facts: own });
    }
  }
  return found;
}

/** The harness's own last writer/converter, over an in-memory root: inspect the actual bytes handed to the harness. */
async function finalConfig(harness: Harness, parts: readonly LaunchPart[]): Promise<string> {
  const root = join(PLUGINS, harness.plugin);
  const launch = { ...specFor(harness.key), parts, model: 'fake/model' } as LaunchSpec;
  if (harness.facts.mcp.acp === true) {
    const converter = await import(join(root, 'daemon/lib/mcp.ts'));
    return JSON.stringify(converter.mcpServers(parts));
  }
  const files = new Map<string, string>();
  const handle = (base: string): RootHandle =>
    ({
      resolve: (relative: string) => ({ ok: true, value: join(base, relative) }),
      writeText: async (path: string, text: string) => {
        files.set(path, text);
      },
      stat: async () => undefined,
      lstat: async () => undefined,
      list: async () => [],
      makeDirectory: async () => {},
      ensurePrivateDirectory: async () => {},
    }) as unknown as RootHandle;
  const roots = {
    root: (_name: string, scope?: { subfolder?: string }) => handle(join('/homes', scope?.subfolder ?? '')),
  } as KernelPorts['roots'];
  if (harness.key === 'codex') {
    const { configDocument } = await import(join(root, 'daemon/harness/parts/home.ts'));
    return configDocument(launch, new Map());
  }
  if (harness.key === 'claude-code') {
    const { writeHomeFiles } = await import(join(root, 'daemon/lib/harness/home-files.ts'));
    await writeHomeFiles(handle(launch.home), {
      spec: launch,
      inputs: { permissionMode: 'auto', settings: new Map(), hooks: new Map() },
      version: undefined,
      fyCommand: 'fy',
    });
  } else {
    const home = await import(join(root, 'daemon/lib/home.ts'));
    const factory = Object.entries(home).find(
      ([key, value]) => key.endsWith('Homes') && typeof value === 'function',
    )?.[1];
    if (typeof factory !== 'function') throw new Error('No final MCP writer for registered harness ' + harness.key);
    const homes = factory({ roots });
    await homes.prepareHome({ ...launch, home: await homes.homeFor(launch.ferret) });
  }
  for (const text of files.values())
    for (const forbidden of [FAKE_TOKEN, NAMES.variable, NAMES.access]) expect(text).not.toContain(forbidden);
  const mcp = [...files].filter(([path]) => path.endsWith(harness.facts.mcp.file));
  expect(mcp.length).toBeGreaterThan(0);
  return mcp.map(([, text]) => text).join('\n');
}

const HARNESSES = await discover();

const SERVER = 'https://mcp.example.test/mcp';
const SSE_SERVER = 'https://old.example.test/sse';
const NAMES = mcpOAuthSecretNames('linear', SERVER);
const SSE_NAMES = mcpOAuthSecretNames('legacy', SSE_SERVER);
/** What the Vault would hold: a fake token no launch may ever carry. */
const FAKE_TOKEN = `fake-access-${'q'.repeat(24)}`;
const WRAPPER = mcpWrapperUrl('127.0.0.1', 41_000, 'f1'.padEnd(43, 'z'));

const ITEMS: ReadonlyMap<string, McpItem> = new Map<string, McpItem>([
  ['linear', { url: SERVER, auth: 'oauth', everywhere: true }],
  ['legacy', { url: SSE_SERVER, auth: 'oauth', everywhere: true }],
  ['lint', { command: 'npx', args: ['lint-mcp'], everywhere: true }],
]);

const specFor = (key: string): Omit<LaunchSpec, 'parts'> =>
  ({
    ferret: ferretId('f1'),
    runtime: 'rt',
    name: 'one',
    role: 'lead',
    harness: key,
    folder: '/work/app',
    home: '/homes/f1',
    instructions: [],
  }) as unknown as Omit<LaunchSpec, 'parts'>;

/** The real launch source, wired the way the daemon wires a harness's facts (`daemon/index.ts`). */
function launchOver(
  facts: HarnessFacts | undefined,
  options: { held: readonly SecretName[]; wrapped?: boolean } = { held: [] },
) {
  return new McpLaunchParts({
    client: 'fy',
    items: () => ITEMS,
    held: async () => new Set(options.held),
    renewal: { refreshForLaunch: async () => {} },
    mcpFormat: () => facts?.mcp.format,
    mcpEnvVariables: () => facts?.mcp.envVariables === true,
    mcpAcp: () => facts?.mcp.acp === true,
    layered: async () => new Set(ITEMS.keys()),
    ...(options.wrapped === false ? {} : { wrappers: { endpoint: async () => WRAPPER } }),
  });
}

const configOf = (parts: readonly LaunchPart[], name: string): unknown =>
  parts.find(part => part.kind === 'mcp' && part.name === name)?.['config' as never];
const namesOf = (parts: readonly LaunchPart[]): readonly string[] =>
  parts.flatMap(part => (part.kind === 'mcp' ? [part.name] : [])).sort();

/** Nothing of a sign-in a harness could read or a person could copy: no variable, header, helper, bearer key, token or secret name. */
function expectNoSignIn(parts: readonly LaunchPart[]): void {
  expectNoSignInText(JSON.stringify(parts));
  expect(parts.some(part => part.kind === 'env')).toBe(false);
}

function expectNoSignInText(written: string): void {
  for (const forbidden of [
    NAMES.variable,
    NAMES.access,
    SSE_NAMES.variable,
    SSE_NAMES.access,
    'FY_MCP_',
    'headersHelper',
    'Authorization',
    'bearer_token_env_var',
    FAKE_TOKEN,
  ])
    expect(written).not.toContain(forbidden);
}

test('the discovery finds every harness plugin, and each of them says how it takes MCP servers', () => {
  expect(HARNESSES.map(harness => harness.key)).toContain('ferretry-free');
  expect(HARNESSES.map(harness => harness.key)).toContain('ferretry-strict');
  expect(HARNESSES.length).toBeGreaterThanOrEqual(9);
  expect(new Set(HARNESSES.map(harness => harness.key)).size).toBe(HARNESSES.length);
  for (const { facts } of HARNESSES) expect(['json', 'toml']).toContain(facts.mcp.format);
});

describe.each(HARNESSES.map(harness => [harness.label, harness] as const))('%s', (_label, harness) => {
  const both = [NAMES.access, SSE_NAMES.access];

  test('a signed-in streamable-HTTP server is the wrapper’s plain address: no token, header, helper, variable or env part', async () => {
    const parts = await launchOver(harness.facts, { held: both }).parts(specFor(harness.key));
    const entry = configOf(parts, 'linear') as Record<string, unknown>;
    expect(entry.url).toBe(WRAPPER);
    expect(Object.keys(entry).filter(key => key !== 'url' && key !== 'type')).toEqual([]);
    // The stdio server is untouched, and only a harness that can renew a legacy token carries the /sse one.
    expect(namesOf(parts)).toEqual(harness.key === 'claude-code' ? ['legacy', 'linear', 'lint'] : ['linear', 'lint']);
    for (const part of parts)
      if (part.kind === 'mcp' && part.name !== 'legacy') expect(JSON.stringify(part)).not.toContain(NAMES.variable);
  });

  test('a public legacy /sse server cannot refuse the final writer or ACP converter', async () => {
    const publicItems = new Map<string, McpItem>([['public-sse', { url: SSE_SERVER, everywhere: true }]]);
    const source = new McpLaunchParts({
      client: 'fy',
      items: () => publicItems,
      held: async () => new Set(),
      renewal: { refreshForLaunch: async () => {} },
      mcpFormat: () => harness.facts.mcp.format,
      mcpAcp: () => harness.facts.mcp.acp === true,
      layered: async () => new Set(publicItems.keys()),
    });
    const parts = await source.parts(specFor(harness.key));
    const final = await finalConfig(harness, parts);
    if (harness.key !== 'claude-code') {
      expect(namesOf(parts)).toEqual([]);
      expect(final).not.toContain(SSE_SERVER);
    }
  });

  test('a streamable-HTTP server alone leaves no sign-in anywhere in the launch', async () => {
    const parts = await launchOver(harness.facts, { held: [NAMES.access] }).parts(specFor(harness.key));
    expectNoSignIn(parts);
    const final = await finalConfig(harness, parts);
    expect(final).toContain(WRAPPER);
    expectNoSignInText(final);
  });

  test('a server nobody signed in to is LEFT OUT for this harness, and the launch still resolves with the rest', async () => {
    const parts = await launchOver(harness.facts, { held: [] }).parts(specFor(harness.key));
    expect(namesOf(parts)).toEqual(['lint']);
    expectNoSignIn(parts);
  });

  test('a legacy /sse server is written with a token variable only where a headersHelper renews it (Claude); everywhere else it is left out', async () => {
    const parts = await launchOver(harness.facts, { held: [SSE_NAMES.access] }).parts(specFor(harness.key));
    if (harness.key === 'claude-code') {
      expect(configOf(parts, 'legacy')).toMatchObject({
        type: 'sse',
        headersHelper: expect.stringContaining('mcp token'),
      });
      return;
    }
    expect(namesOf(parts)).toEqual(['lint']);
    expectNoSignIn(parts);
  });

  test('with no wrapper on this machine a legacy /sse server is still never given to a harness that cannot renew it', async () => {
    const parts = await launchOver(harness.facts, { held: [SSE_NAMES.access], wrapped: false }).parts(
      specFor(harness.key),
    );
    if (harness.key !== 'claude-code') expect(namesOf(parts)).not.toContain('legacy');
    expect(JSON.stringify(parts)).not.toContain(FAKE_TOKEN);
  });
});

describe('a harness that declares no MCP facts', () => {
  test('is handed no servers at all, signed in or not, never another harness’s', async () => {
    for (const held of [[], [NAMES.access, SSE_NAMES.access]])
      expect(await launchOver(undefined, { held }).parts(specFor('unheard-of'))).toEqual([]);
  });
});
