import { expect, test } from 'bun:test';
import { inventoryEntry } from '../../../host/plugin-inventory.ts';
import { definePlugin } from '../../../manifest/index.ts';

const head = { id: 'reader', title: 'Reader', version: '5.0.0', api: 5, core: false, kinds: [] } as const;

test('inventory carries literal network declarations exactly, independently of running state', () => {
  const manifest = definePlugin({
    ...head,
    permissions: { network: ['EXAMPLE.com', '*.example.org', { resolver: 'configured' }, 'example.net'] },
  });
  for (const status of ['serving', 'stopped', undefined]) {
    const entry = inventoryEntry(manifest, status, {});
    expect(entry.networkHosts).toEqual(['EXAMPLE.com', '*.example.org', 'example.net']);
    expect(entry.networkHosts).not.toBe(manifest.permissions.network);
  }
});

test('an undeclared network and a resolver-only network expose no literal host authority', () => {
  expect(inventoryEntry(definePlugin(head), 'serving', {}).networkHosts).toEqual([]);
  expect(
    inventoryEntry(definePlugin({ ...head, permissions: { network: [{ resolver: 'configured' }] } }), 'serving', {})
      .networkHosts,
  ).toEqual([]);
});
