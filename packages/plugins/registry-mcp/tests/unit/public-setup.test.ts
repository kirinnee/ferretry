import { describe, expect, test } from 'bun:test';
import { mcpRegistryVersionAddress, parseMcpRegistrySetup } from '../../daemon/lib/public-setup.ts';

const read = (server: Record<string, unknown>, status = 'active') =>
  parseMcpRegistrySetup(
    new TextEncoder().encode(
      JSON.stringify({
        server: { name: 'io.example/weather', version: '1.2.3', ...server },
        _meta: { 'io.modelcontextprotocol.registry/official': { status } },
      }),
    ),
  );
const pkg = (extra: Record<string, unknown> = {}) => ({
  registryType: 'npm',
  identifier: '@example/weather',
  version: '1.2.3',
  transport: { type: 'stdio' },
  ...extra,
});

describe('public MCP exact-version interpretation', () => {
  test('carries the date the registry says a version was published, and ignores one it cannot read', () => {
    const withDate = (publishedAt: unknown) =>
      parseMcpRegistrySetup(
        new TextEncoder().encode(
          JSON.stringify({
            server: { name: 'io.example/weather', version: '1.2.3', packages: [pkg()] },
            _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active', publishedAt } },
          }),
        ),
      );
    expect(withDate('2026-12-19T09:34:45.961138Z')).toMatchObject({
      kind: 'setup',
      publishedAt: '2026-12-19T09:34:45.961138Z',
    });
    const unreadable = withDate('yesterday');
    expect(unreadable.kind).toBe('setup');
    expect(unreadable).not.toHaveProperty('publishedAt');
  });
  test.each(['default', 'placeholder'])('a secret %s is never returned as review text', field => {
    const marker = 'private-suggestion-do-not-show';
    const result = read({
      packages: [pkg({ environmentVariables: [{ name: 'KEY', isSecret: true, [field]: marker }] })],
    });
    expect(result.kind).toBe('setup');
    expect(JSON.stringify(result)).not.toContain(marker);
  });
  test.each(['hidden\u202evalue', 'two\nlines', `sk-${'a'.repeat(48)}`])(
    'an unsafe non-secret suggestion is omitted: %#',
    suggestion => {
      const result = read({ packages: [pkg({ environmentVariables: [{ name: 'OPTION', default: suggestion }] })] });
      expect(result.kind).toBe('setup');
      if (result.kind !== 'setup') throw new Error(result.sentence);
      expect(result.review).toEqual([
        {
          label: 'OPTION suggestion',
          text: 'A suggestion was left out because it holds hidden characters or looks like a key.',
          document: false,
        },
      ]);
      expect(JSON.stringify(result)).not.toContain(JSON.stringify(suggestion).slice(1, -1));
    },
  );
  test('a plain non-secret suggestion remains review text only', () => {
    const result = read({ packages: [pkg({ environmentVariables: [{ name: 'OPTION', placeholder: 'read-only' }] })] });
    expect(result.kind).toBe('setup');
    if (result.kind !== 'setup') throw new Error(result.sentence);
    expect(result.review[0]).toEqual({
      label: 'OPTION suggestion · Shown only. Never filled in for you.',
      text: 'read-only',
      document: false,
    });
    expect(JSON.stringify(result.setup)).not.toContain('read-only');
  });
  test('asks by encoded name and exact version, never latest', () => {
    expect(mcpRegistryVersionAddress('io.example/weather', '1.2.3+build')).toBe(
      'https://registry.modelcontextprotocol.io/v0.1/servers/io.example%2Fweather/versions/1.2.3%2Bbuild',
    );
    for (const version of ['latest', 'next', 'nightly', '', '../latest', '1.*', '1.0?x'])
      expect(() => mcpRegistryVersionAddress('io.example/weather', version)).toThrow();
    expect(() => mcpRegistryVersionAddress('https://elsewhere', '1.2.3')).toThrow();
  });
  test('one remote becomes one ordinary address without a probe', () => {
    const result = read({ remotes: [{ type: 'streamable-http', url: 'https://example.org/mcp' }] });
    expect(result.kind).toBe('setup');
    if (result.kind !== 'setup') throw new Error(result.sentence);
    expect(result.setup).toEqual({ transport: 'url', url: 'https://example.org/mcp' });
    expect(result.source).toEqual({
      namespace: 'io.example/weather',
      revision: '1.2.3',
      url: mcpRegistryVersionAddress(result.name, result.version),
    });
    expect(result.itemName).toMatch(/^mcp-weather-[0-9a-f]{16}$/u);
  });
  test.each([
    [pkg(), 'npx', ['-y', '@example/weather@1.2.3']],
    [pkg({ registryType: 'pypi', identifier: 'weather' }), 'uvx', ['weather==1.2.3']],
    [
      pkg({ registryType: 'oci', identifier: 'example/weather' }),
      'docker',
      ['run', '--rm', '-i', 'example/weather:1.2.3'],
    ],
  ])('exact command %#', (entry, command, args) => {
    const result = read({ packages: [entry] });
    expect(result.kind).toBe('setup');
    if (result.kind === 'setup') expect(result.setup).toEqual({ transport: 'command', command, args, env: {} });
    if (result.kind === 'setup' && command === 'docker')
      expect(result.review).toContainEqual({
        label: 'Container version',
        text: 'The owner of this container can change what this version holds later.',
        document: false,
      });
  });
  test('arguments stay explicit; defaults are text, secrets require a binding', () => {
    const result = read({
      packages: [
        pkg({
          packageArguments: [
            { type: 'named', name: '--mode', value: 'read' },
            { type: 'positional', value: 'docs' },
          ],
          environmentVariables: [{ name: 'WEATHER_KEY', isSecret: true, isRequired: true, default: 'choose-your-own' }],
        }),
      ],
    });
    expect(result.kind).toBe('setup');
    if (result.kind !== 'setup') throw new Error(result.sentence);
    expect(result.setup).toEqual({
      transport: 'command',
      command: 'npx',
      args: ['-y', '@example/weather@1.2.3', '--mode=read', 'docs'],
      env: { WEATHER_KEY: `\${secret:WEATHER_KEY}` },
    });
    expect(result.review).toEqual([]);
    expect(JSON.stringify(result.setup)).not.toContain('choose-your-own');
  });
  test.each(['deleted', 'deprecated'])('gone: %s', status => {
    expect(read({ packages: [pkg()] }, status).kind).toBe('gone');
  });
  test.each([
    { packages: [] },
    { packages: [pkg(), pkg()] },
    { packages: [pkg()], remotes: [{ type: 'sse', url: 'https://example.org/mcp' }] },
    { packages: [pkg({ version: 'latest' })] },
    { packages: [pkg({ version: '^1.2.3' })] },
    { packages: [pkg({ version: '1.2' })] },
    { packages: [pkg({ registryType: 'nuget' })] },
    { packages: [pkg({ runtimeHint: 'custom-launcher' })] },
    { packages: [pkg({ registryBaseUrl: 'https://another.example' })] },
    { packages: [pkg({ registryType: 'pypi', identifier: 'weather', registryBaseUrl: 'https://another.example' })] },
    {
      packages: [
        pkg({ registryType: 'oci', identifier: 'example/weather', registryBaseUrl: 'https://another.example' }),
      ],
    },
    { packages: [pkg({ environmentVariables: [{ name: 'TOKEN', isSecret: true, value: 'literal-secret-marker' }] })] },
    { packages: [pkg({ fileSha256: 'a'.repeat(64) })] },
    { packages: [pkg({ runtimeArguments: [{ type: 'positional', value: '--other' }] })] },
    { packages: [pkg({ packageArguments: [{ type: 'positional', default: 'suggestion' }] })] },
    { packages: [pkg({ packageArguments: [{ type: 'positional', value: '{path}', variables: { path: {} } }] })] },
    { packages: [pkg({ packageArguments: [{ type: 'named', value: 'x' }] })] },
    { packages: [pkg({ environmentVariables: [{ name: 'bad-name' }] })] },
    { packages: [pkg({ environmentVariables: [{ name: 'X' }, { name: 'X' }] })] },
    { packages: [pkg({ transport: { type: 'sse' } })] },
    { remotes: [{ type: 'sse', url: 'https://example.org/mcp', headers: [{ name: 'Authorization' }] }] },
    { remotes: [{ type: 'sse', url: 'https://example.org/{host}' }] },
    { remotes: [{ type: 'custom', url: 'https://example.org/mcp' }] },
    { remotes: [{ type: 'streamable-http', url: 'https://user:password@example.org/mcp' }] },
  ])('inexpressible is refused, never approximated: %#', server => {
    const result = read(server);
    expect(result.kind).toBe('cannot-express');
    if (result.kind !== 'setup') expect(result.sentence).toMatch(/\.$/u);
  });
  test('a version that is not an exact one is refused before any setup is read', () => {
    const result = read({ version: 'latest', packages: [pkg()] });
    expect(result).toEqual({
      kind: 'cannot-express',
      sentence: 'Choose a named server at an exact version before opening its review.',
    });
  });
  test('malformed JSON, UTF-8 and oversized bytes refuse plainly', () => {
    for (const bytes of [new TextEncoder().encode('{'), new Uint8Array([255]), new Uint8Array(2 * 1024 * 1024 + 1)])
      expect(parseMcpRegistrySetup(bytes).kind).toBe('cannot-express');
  });
});
