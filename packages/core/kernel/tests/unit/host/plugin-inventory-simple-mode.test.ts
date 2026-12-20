/** `GET /v1/plugins` says a daemon booted in simple mode (the app hides a chat-set plugin's UI from it) and says nothing otherwise. */
import { describe, expect, test } from 'bun:test';
import { PluginInventorySchema } from '../../../contract/kernel.ts';
import { type KernelHalfSources, kernelRoutes } from '../../../host/kernel-half.ts';

async function inventory(extra: Partial<KernelHalfSources>): Promise<Record<string, unknown>> {
  const routes = kernelRoutes({
    version: '5.0.0',
    buildTime: 1796446496,
    daemonName: () => 'test-box',
    inventory: () => [{ id: 'kernel', on: true, contract: 'h' }],
    project: (_request: unknown, entries: unknown) => entries,
    ...extra,
  } as unknown as KernelHalfSources);
  const response = await routes['GET /v1/plugins']({ request: {} } as never);
  return JSON.parse(response.body) as Record<string, unknown>;
}

describe('the plugin list and simple mode', () => {
  test('a daemon that booted in simple mode says so', async () => {
    const answer = await inventory({ simpleMode: true });
    expect(answer.simpleMode).toBe(true);
    expect(PluginInventorySchema.safeParse(answer).success).toBe(true);
  });

  test('any other daemon has no simpleMode field at all', async () => {
    for (const extra of [{}, { simpleMode: false }]) {
      const answer = await inventory(extra);
      expect('simpleMode' in answer).toBe(false);
      expect(PluginInventorySchema.safeParse(answer).success).toBe(true);
    }
  });

  test('the field is `true` or absent, nothing else', () => {
    const base = { protocol: 1, plugins: [] };
    for (const bad of [false, 'on', 1])
      expect(PluginInventorySchema.safeParse({ ...base, simpleMode: bad }).success).toBe(false);
  });
});
