import { expect, test } from 'bun:test';
import { runtimeInstallChange } from '../../../daemon/lib/registry-installs/runtime-change.ts';
import { RegistryInstallRefusalError } from '../../../daemon/lib/registry-installs/ports.ts';
import { installRecord } from '../app/support/registry-views.ts';

const base = {
  kind: 'registry.install' as const,
  name: 'example',
  files: [],
  installedFrom: installRecord('mcp', 'example').provenance,
  replace: false,
};
test('storage without a profile refuses a skill before any provider can receive a write', () => {
  expect(() => runtimeInstallChange(base, { kind: 'skills', items: ['example'] }, { scope: 'machine' })).toThrow(
    RegistryInstallRefusalError,
  );
  expect(() => runtimeInstallChange(base, { kind: 'skills', items: ['example'] }, { scope: 'machine' })).toThrow(
    'Only an MCP setup may be stored without a profile.',
  );
});
test('an MCP store change has no profile, and both component kinds retain a chosen runtime profile', () => {
  const mcp = { kind: 'mcp' as const, command: 'example' };
  expect(runtimeInstallChange(base, mcp, { scope: 'machine' })).toEqual({ ...base, component: mcp, storeOnly: true });
  for (const component of [mcp, { kind: 'skills' as const, items: ['example'] }]) {
    const change = runtimeInstallChange(base, component, { scope: 'runtime', runtime: 'work', profile: 'chosen' });
    expect(change).toEqual({ ...base, component, profile: 'chosen' });
    expect(change).not.toHaveProperty('storeOnly');
  }
});
