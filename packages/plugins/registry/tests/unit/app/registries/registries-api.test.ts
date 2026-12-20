import { describe, it } from 'bun:test';
import should from 'should';
import {
  addRegistryItem,
  createRegistry,
  deleteRegistry,
  exportRegistry,
  listRegistry,
  previewRegistryItem,
  publishRegistryVersion,
  updateRegistry,
  withdrawRegistryItem,
  type RegistryClient,
} from '../../../../app/features/registries/registries-api.ts';
import {
  applyRegistryInstall,
  listRegistryInstalls,
  previewRegistryInstall,
  removeRegistryInstall,
  setRegistryInstallPrefs,
} from '../../../../app/features/registries/registry-installs-api.ts';
import { newIdentity, signedFile, skillItem } from '../support/registry-files.ts';
import {
  REGISTRY,
  DIGEST,
  INSTALL_ID,
  installPreview,
  installRecord,
  ITEM,
  ownedRegistry,
  PREVIEW_ID,
} from '../support/registry-views.ts';

interface Call {
  readonly path: string;
  readonly init: RequestInit | undefined;
}

/** A client that records the call and answers with `answer` after the schema has parsed it. */
function recorder(answer: unknown): { client: RegistryClient; calls: Call[] } {
  const calls: Call[] = [];
  const client: RegistryClient = {
    request: async (path, schema, init) => {
      calls.push({ path, init });
      return schema.parse(answer);
    },
  } as RegistryClient;
  return { client, calls };
}

const body = (call: Call | undefined): unknown => JSON.parse(String(call?.init?.body));

describe('owner routes', () => {
  it('lists, asking for source state only when told', async () => {
    const { client, calls } = recorder({ publisher: `fy_daemon_${'a'.repeat(43)}`, registries: [] });
    await listRegistry(client);
    await listRegistry(client, { sourceState: true });
    await listRegistry(client, { sourceState: false });
    should(calls.map(call => call.path)).eql(['/v1/registries', '/v1/registries?sourceState=1', '/v1/registries']);
  });
  it('creates, renames and deletes', async () => {
    const created = recorder(ownedRegistry());
    await createRegistry(created.client, 'Team');
    should(created.calls[0]?.init?.method).equal('POST');
    should(body(created.calls[0])).eql({ name: 'Team' });
    const renamed = recorder(ownedRegistry());
    await updateRegistry(renamed.client, REGISTRY, { description: 'x' });
    should(renamed.calls[0]).containEql({ path: `/v1/registries/${REGISTRY}` });
    should(renamed.calls[0]?.init?.method).equal('PATCH');
    const deleted = recorder({ registryId: REGISTRY });
    await deleteRegistry(deleted.client, REGISTRY);
    should(deleted.calls[0]?.init?.method).equal('DELETE');
    should(deleted.calls[0]?.init?.body).be.undefined();
  });
  it('previews, adds, publishes and withdraws', async () => {
    const preview = recorder({
      registryId: REGISTRY,
      kind: 'skill',
      name: 'pdf-tools',
      summary: 's',
      location: '/x',
      version: 1,
      digest: DIGEST,
      size: 1,
      review: [],
      warnings: [],
      problems: [],
    });
    await previewRegistryItem(preview.client, REGISTRY, { source: { kind: 'skill', skill: '/x' } });
    should(preview.calls[0]?.path).equal(`/v1/registries/${REGISTRY}/items/preview`);
    const published = recorder({
      registryId: REGISTRY,
      itemId: ITEM,
      itemVersion: 1,
      digest: DIGEST,
      revision: 2,
      item: ownedRegistry().items[0],
    });
    await addRegistryItem(published.client, REGISTRY, { source: { kind: 'skill', skill: '/x' }, digest: DIGEST });
    await publishRegistryVersion(published.client, REGISTRY, ITEM, DIGEST);
    should(published.calls.map(call => call.path)).eql([
      `/v1/registries/${REGISTRY}/items`,
      `/v1/registries/${REGISTRY}/items/${ITEM}/versions`,
    ]);
    should(body(published.calls[1])).eql({ digest: DIGEST });
    const withdrawn = recorder({
      registryId: REGISTRY,
      itemId: ITEM,
      revision: 3,
      withdrawnAt: '2026-10-31T09:00:00.000Z',
    });
    await withdrawRegistryItem(withdrawn.client, REGISTRY, ITEM);
    should(withdrawn.calls[0]?.init?.method).equal('DELETE');
  });
  it('exports the signed file', async () => {
    const identity = await newIdentity();
    const file = await signedFile(identity, [skillItem(identity.daemonId)]);
    const { client, calls } = recorder(file);
    const exported = await exportRegistry(client, REGISTRY);
    should(exported.format).equal('ferretry-catalog-file');
    should(calls[0]?.path).equal(`/v1/registries/${REGISTRY}/export`);
  });
});

describe('install routes', () => {
  it('previews and applies on the scope’s own route', async () => {
    const identity = await newIdentity();
    const file = await signedFile(identity, [skillItem(identity.daemonId)]);
    const preview = recorder(installPreview());
    await previewRegistryInstall(preview.client, 'runtime', {
      signedManifest: file.signedManifest,
      // biome-ignore lint/style/noNonNullAssertion: the fixture file always carries one item
      item: file.items[0]!,
      target: { scope: 'runtime', runtime: 'box', profile: 'default' },
    });
    should(preview.calls[0]?.path).equal('/v1/registry-installs/runtime/preview');
    const applied = recorder({ install: installRecord(), notes: ['n'] });
    await applyRegistryInstall(applied.client, 'project', { previewId: PREVIEW_ID, secretBindings: {} });
    should(applied.calls[0]?.path).equal('/v1/registry-installs/project');
    should(body(applied.calls[0])).eql({ previewId: PREVIEW_ID, secretBindings: {} });
  });
  it('lists and removes', async () => {
    const list = recorder({ installs: [installRecord()] });
    should((await listRegistryInstalls(list.client)).installs).have.length(1);
    should(list.calls[0]?.path).equal('/v1/registry-installs');
    const removed = recorder({ installId: INSTALL_ID, provenance: installRecord().provenance, destination: 'd' });
    await removeRegistryInstall(removed.client, 'project', INSTALL_ID);
    should(removed.calls[0]?.path).equal(`/v1/registry-installs/project/${INSTALL_ID}`);
    should(removed.calls[0]?.init?.method).equal('DELETE');
  });

  it('should patch the stay and skip choices of one install, and nothing else', async () => {
    const patched = recorder(installRecord());
    await setRegistryInstallPrefs(patched.client, 'runtime', INSTALL_ID, { hold: true });
    should(patched.calls[0]?.path).equal(`/v1/registry-installs/runtime/${INSTALL_ID}`);
    should(patched.calls[0]?.init?.method).equal('PATCH');
    should(JSON.parse(String(patched.calls[0]?.init?.body))).deepEqual({ hold: true });
  });
});
