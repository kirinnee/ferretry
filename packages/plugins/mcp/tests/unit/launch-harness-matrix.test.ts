import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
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
 * DISCOVERED, never listed here: every plugin whose manifest says `kinds: ['harness']` must yield its facts, so a harness added
 * tomorrow is covered by this file the day it lands. Fake hosts, names and credentials only.
 */

const PLUGINS = join(import.meta.dir, '../../..');

interface Harness {
  /** The plugin's id: the harness key (`claude-code`, `codex`, …); a plugin with several modes adds `:mode`. */
  readonly label: string;
  readonly key: string;
  readonly facts: HarnessFacts;
}

/** The facts every harness plugin exports (`*_FACTS`, one value or one per mode), read from the plugin's own daemon sources. */
async function discover(): Promise<readonly Harness[]> {
  const found: Harness[] = [];
  const looksLikeFacts = (value: unknown): value is HarnessFacts =>
    typeof value === 'object' && value !== null && 'mcp' in value && 'displayName' in value;
  for (const plugin of readdirSync(PLUGINS).sort()) {
    let manifest: string;
    try {
      manifest = readFileSync(join(PLUGINS, plugin, 'manifest.ts'), 'utf8');
    } catch {
      continue;
    }
    if (!/kinds:\s*\[[^\]]*'harness'/u.test(manifest)) continue;
    const root = join(PLUGINS, plugin, 'daemon');
    const sources = [...new Bun.Glob('**/*.ts').scanSync({ cwd: root })].sort();
    for (const source of sources) {
      if (!/export const \w*FACTS\b/u.test(readFileSync(join(root, source), 'utf8'))) continue;
      const loaded = (await import(join(root, source))) as Record<string, unknown>;
      for (const [name, value] of Object.entries(loaded)) {
        if (!name.endsWith('FACTS')) continue;
        if (looksLikeFacts(value)) found.push({ label: plugin, key: plugin, facts: value });
        else if (typeof value === 'object' && value !== null)
          for (const [mode, each] of Object.entries(value))
            if (looksLikeFacts(each)) found.push({ label: `${plugin}:${mode}`, key: plugin, facts: each });
      }
    }
  }
  return found;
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
  const written = JSON.stringify(parts);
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
  expect(parts.some(part => part.kind === 'env')).toBe(false);
}

test('the discovery finds every harness plugin, and each of them says how it takes MCP servers', () => {
  const plugins = readdirSync(PLUGINS).filter(plugin => {
    try {
      return /kinds:\s*\[[^\]]*'harness'/u.test(readFileSync(join(PLUGINS, plugin, 'manifest.ts'), 'utf8'));
    } catch {
      return false;
    }
  });
  expect(plugins.length).toBeGreaterThanOrEqual(8);
  // A harness plugin that exports no facts would be skipped silently: it fails here instead.
  for (const plugin of plugins) expect(HARNESSES.map(harness => harness.key)).toContain(plugin);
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

  test('a streamable-HTTP server alone leaves no sign-in anywhere in the launch', async () => {
    const parts = await launchOver(harness.facts, { held: [NAMES.access] }).parts(specFor(harness.key));
    expectNoSignIn(parts);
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
