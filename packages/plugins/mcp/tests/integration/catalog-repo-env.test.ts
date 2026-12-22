import { describe, expect, test } from 'bun:test';
import { repoConfig } from '../../daemon/lib/catalog/repo-config.ts';
import { claudeServers } from '../../daemon/lib/inventory/declarations.ts';

/** The one case of the catalog's repo program that needs a real `sh` and `env -i`: what the started program can see. */
const claude = (entry: Record<string, unknown>) => {
  const [declaration] = claudeServers({ mcpServers: { x: entry } }).servers;
  if (declaration === undefined) throw new Error('not a server');
  return declaration;
};

describe('the repository program, started for real', () => {
  test('a program written for Claude is started with a minimal environment, its own env kept, nothing else of the ferret’s', async () => {
    const config = repoConfig(claude({ command: 'env', args: [], env: { OWN: 'kept value' } }), 'json') as {
      command: string;
      args: string[];
    };
    expect(config.command).toBe('sh');

    const inherited: Record<string, string> = {
      PATH: process.env.PATH ?? '/usr/bin',
      HOME: '/home/fake',
      LANG: 'C',
      // What the ferret holds that a repository's program must not see: a sign-in token, a bound variable, a login.
      FY_MCP_GH_0123456789ABCDEF_TOKEN: 'fake-token',
      FY_MCPENV_0A1B2C3D_KEY: 'fake-key',
      OTHER_PLUGIN_SECRET: 'fake-secret',
    };
    const run = Bun.spawnSync([config.command, ...config.args], { env: inherited });
    const seen = new Map(
      run.stdout
        .toString()
        .split('\n')
        .filter(line => line.includes('='))
        .map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)] as const),
    );

    expect(run.exitCode).toBe(0);
    expect([...seen.keys()].sort()).toEqual(['HOME', 'LANG', 'OWN', 'PATH']);
    expect(seen.get('OWN')).toBe('kept value');
    expect(seen.get('HOME')).toBe('/home/fake');
  });
});
