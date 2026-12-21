/** Who may hold the port that reads the host's own server tables: MCP alone, across everything this build ships. */
import { describe, expect, test } from 'bun:test';
import type { Manifest } from '@ferretry/kernel/manifest';
import { RuntimesHostMcpPort } from '@ferretry/plugin-runtimes/contract';
import { Glob } from 'bun';

const PACKAGES = new URL('../../../../../', import.meta.url).pathname;

async function manifests(): Promise<readonly Manifest[]> {
  const files = await Array.fromAsync(new Glob('{core,plugins}/*/manifest.ts').scan(PACKAGES));
  // scope-deps: manifests
  return await Promise.all(files.map(async file => (await import(`${PACKAGES}${file}`)).default as Manifest));
}

describe('the host server tables', () => {
  test('only Runtimes provides the port and only MCP asks for it', async () => {
    const shipped = await manifests();
    const holds = (manifest: Manifest, group: 'needs' | 'uses' | 'provides'): boolean =>
      Object.values(manifest[group] ?? {}).some(token => token.name === RuntimesHostMcpPort.name);

    expect(shipped.length).toBeGreaterThan(20);
    expect(shipped.filter(manifest => holds(manifest, 'provides')).map(manifest => manifest.id)).toEqual(['runtimes']);
    expect(
      shipped.filter(manifest => holds(manifest, 'needs') || holds(manifest, 'uses')).map(manifest => manifest.id),
    ).toEqual(['mcp']);
    expect(RuntimesHostMcpPort.takers).toEqual(['mcp']);
  });
});
