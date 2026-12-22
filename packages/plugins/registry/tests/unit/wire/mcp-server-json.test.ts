import { describe, expect, test } from 'bun:test';
import { ServerJsonSchema, serverJsonSetup } from '../../../contract/mcp-server-json.ts';

const read = (server: Record<string, unknown>) =>
  serverJsonSetup(ServerJsonSchema.parse({ name: 'io.example/weather', version: '1.2.3', ...server }));
const pkg = (extra: Record<string, unknown> = {}) => ({
  registryType: 'npm',
  identifier: '@example/weather',
  version: '1.2.3',
  transport: { type: 'stdio' },
  ...extra,
});

describe('one official server.json, read as one exact setup', () => {
  test.each(['default', 'placeholder'])('a secret %s is never returned as review text', field => {
    const marker = 'private-suggestion-do-not-show';
    const result = read({
      packages: [pkg({ environmentVariables: [{ name: 'KEY', isSecret: true, [field]: marker }] })],
    });
    expect(result.kind).toBe('setup');
    expect(JSON.stringify(result)).not.toContain(marker);
  });
  test.each(['hidden\u202evalue', 'two\nlines', `sk-${'a'.repeat(48)}`])(
    'an unsafe suggestion is omitted: %#',
    text => {
      const result = read({ packages: [pkg({ environmentVariables: [{ name: 'OPTION', default: text }] })] });
      if (result.kind !== 'setup') throw new Error('expected a setup');
      expect(result.review).toEqual([
        {
          label: 'OPTION suggestion',
          text: 'A suggestion was left out because it holds hidden characters or looks like a key.',
          document: false,
        },
      ]);
    },
  );
  test('a plain non-secret suggestion remains review text only', () => {
    const result = read({ packages: [pkg({ environmentVariables: [{ name: 'OPTION', placeholder: 'read-only' }] })] });
    if (result.kind !== 'setup') throw new Error('expected a setup');
    expect(result.review[0]?.text).toBe('read-only');
    expect(JSON.stringify(result.setup)).not.toContain('read-only');
  });
  test('one remote becomes one ordinary address', () => {
    const result = read({ remotes: [{ type: 'streamable-http', url: 'https://example.org/mcp' }] });
    expect(result).toEqual({ kind: 'setup', setup: { transport: 'url', url: 'https://example.org/mcp' }, review: [] });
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
    if (result.kind !== 'setup') throw new Error('expected a setup');
    expect(result.setup).toEqual({ transport: 'command', command, args, env: {} });
  });
  test('arguments stay explicit and a secret is a placeholder', () => {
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
    if (result.kind !== 'setup') throw new Error('expected a setup');
    expect(result.setup).toEqual({
      transport: 'command',
      command: 'npx',
      args: ['-y', '@example/weather@1.2.3', '--mode=read', 'docs'],
      env: { WEATHER_KEY: `\${secret:WEATHER_KEY}` },
    });
    expect(JSON.stringify(result.setup)).not.toContain('choose-your-own');
  });
  test.each([
    { packages: [] },
    { packages: [pkg(), pkg()] },
    { packages: [pkg()], remotes: [{ type: 'sse', url: 'https://example.org/mcp' }] },
    { packages: [pkg({ version: 'latest' })] },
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
    if (result.kind === 'cannot-express') expect(result.sentence).toMatch(/\.$/u);
  });
  test('an unexpected failure is one plain sentence, never a thrown error', () => {
    const broken = {
      name: 'io.example/weather',
      version: '1.0.0',
      packages: [],
      get remotes(): never {
        throw new Error('unexpected');
      },
    };
    expect(serverJsonSetup(broken as never)).toEqual({
      kind: 'cannot-express',
      sentence: 'This entry cannot be read as one ordinary MCP setup.',
    });
  });
  test('a name that is not namespace/name is not a server', () => {
    expect(ServerJsonSchema.safeParse({ name: 'weather', version: '1.0.0' }).success).toBe(false);
  });
});
