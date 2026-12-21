import { expect, test } from 'bun:test';
import { RegistryInstallRemovedSchema, type RegistryReviewItem } from '../../../contract/wire/index.ts';
import { RegistryInstallRefusalError } from '../../../daemon/lib/registry-installs/ports.ts';
import { GOVERNANCE, STEP_UP, rig } from './service-support.ts';

const note = 'The server was removed. Runtimes is off, so a profile may still name it.';
const target = { scope: 'machine' as const };
const item: RegistryReviewItem = {
  kind: 'mcp',
  name: 'example',
  summary: 'Example',
  mcp: { transport: 'command', command: 'npx', args: ['example@1.2.3'], env: {} },
};
const origin = {
  source: 'public' as const,
  url: 'https://example.org/example',
  namespace: 'example.org',
  revision: '1.2.3',
  signedByPerson: false as const,
  sourceKey: 'public-example',
  kind: 'mcp' as const,
  name: 'example',
  digest: `sha256:${'a'.repeat(64)}`,
};
async function installed() {
  const r = rig({ publicReader: { read: async () => ({ kind: 'public', item, provenance: origin }) } });
  const preview = await r.service.previewPublic('machine', {
    public: { type: 'list', list: 'example', key: 'example', version: '1.2.3' },
    target,
  });
  const result = await r.service.apply('machine', { previewId: preview.previewId, secretBindings: {} }, GOVERNANCE);
  return { r, install: result.install };
}
test('undo passes a provider profile warning to the person and removes the install record', async () => {
  const { r, install } = await installed();
  const apply = r.fleet.api.apply;
  r.fleet.api.apply = async (...args) => ({ ...((await apply(...args)) as object), notes: [note] });
  const removed = await r.service.remove('machine', install.installId, GOVERNANCE, STEP_UP);
  expect(removed.notes).toEqual([note]);
  expect(RegistryInstallRemovedSchema.parse(removed)).toEqual(removed);
  expect(r.store.state.installs).toEqual([]);
  expect(r.fleet.components.get('mcp')).toEqual([]);
});
test('a refused undo keeps both the stored setup and its install record', async () => {
  const { r, install } = await installed();
  const state = structuredClone(r.store.state);
  const component = structuredClone(r.fleet.components);
  r.fleet.failApply = new RegistryInstallRefusalError('registry_install_conflict', 'Confirm first.');
  await expect(r.service.remove('machine', install.installId, GOVERNANCE, STEP_UP)).rejects.toThrow('Confirm first.');
  expect(r.store.state).toEqual(state);
  expect(r.fleet.components).toEqual(component);
});

test.each([undefined, { outcome: 'executed' }, { notes: [null] }])(
  'a provider without readable notes still removes through its existing result: %#',
  async answer => {
    const { r, install } = await installed();
    const apply = r.fleet.api.apply;
    r.fleet.api.apply = async (...args) => {
      await apply(...args);
      return answer;
    };
    const removed = await r.service.remove('machine', install.installId, GOVERNANCE, STEP_UP);
    expect(removed.notes).toBeUndefined();
    expect(r.store.state.installs).toEqual([]);
    expect(r.fleet.components.get('mcp')).toEqual([]);
  },
);
