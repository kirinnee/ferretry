import { describe, it } from 'bun:test';
import should from 'should';
import { ClientRegistryGateway } from '../../../../cli/lib/registry/gateway';
import type { RegistryApiClient } from '../../../../cli/lib/registry/ports';
import {
  REGISTRY_ID,
  registry,
  registryFile,
  registryList,
  type DIGEST,
  NEW_DIGEST,
  preview,
  published,
  SKILL_ID,
  sharedItem,
  withdrawn,
} from './fixtures';

interface Call {
  route: string;
  init: { params?: unknown; query?: unknown; body?: unknown } | undefined;
}

function fakeClient(payload: unknown, calls: Call[]): RegistryApiClient {
  return {
    call: async <T>(route: string, init?: Call['init']): Promise<T> => {
      calls.push({ route, init });
      return payload as T;
    },
  };
}

const bodyOf = (call: Call | undefined): unknown => call?.init?.body;

describe('client registry gateway', () => {
  it('should call only routes this plugin declares', async () => {
    const { default: manifest } = await import('../../../../manifest.ts');
    const keys = new Set<string>(manifest.actions.routes.map(route => route.key));
    const source = await Bun.file(new URL('../../../../cli/lib/registry/gateway.ts', import.meta.url)).text();
    for (const [, key] of source.matchAll(/call\('([A-Z]+ [^']+)'/gu)) should(keys.has(key ?? '')).be.true();
  });

  it('should read the list with a plain GET', async () => {
    const calls: Call[] = [];
    const actual = await new ClientRegistryGateway(fakeClient(registryList(), calls)).list();
    should(calls[0]).match({ route: 'GET /v1/registries' });
    should(actual.registries).have.length(1);
  });

  it('should read every shared item with a plain GET', async () => {
    const calls: Call[] = [];
    const actual = await new ClientRegistryGateway(
      fakeClient({ publisher: registryList().publisher, items: [] }, calls),
    ).listItems();
    should(calls[0]).match({ route: 'GET /v1/registry-items' });
    should(actual.items).eql([]);
  });

  it('should ask for the source check only when told to', async () => {
    const calls: Call[] = [];
    await new ClientRegistryGateway(fakeClient(registryList(), calls)).list({ sourceState: true });
    should(calls[0]?.init?.query).eql({ sourceState: '1' });
  });

  it('should POST a new registry', async () => {
    const calls: Call[] = [];
    await new ClientRegistryGateway(fakeClient(registry(), calls)).create({ name: 'Team tools' });
    should(calls[0]?.route).equal('POST /v1/registries');
    should(bodyOf(calls[0])).eql({ name: 'Team tools' });
  });

  it('should PATCH a change to one registry', async () => {
    const calls: Call[] = [];
    await new ClientRegistryGateway(fakeClient(registry(), calls)).update(REGISTRY_ID, { description: 'x' });
    should(calls[0]).match({ route: 'PATCH /v1/registries/:id', init: { params: { id: REGISTRY_ID } } });
    should(bodyOf(calls[0])).eql({ description: 'x' });
  });

  it('should refuse a change that names nothing before sending it', async () => {
    const calls: Call[] = [];
    const gateway = new ClientRegistryGateway(fakeClient(registry(), calls));
    await gateway.update(REGISTRY_ID, {}).then(
      () => should.fail(undefined, undefined, 'expected a refusal'),
      () => undefined,
    );
    should(calls).have.length(0);
  });

  it('should DELETE a registry', async () => {
    const calls: Call[] = [];
    const actual = await new ClientRegistryGateway(fakeClient({ registryId: REGISTRY_ID }, calls)).remove(REGISTRY_ID);
    should(calls[0]).match({ route: 'DELETE /v1/registries/:id', init: { params: { id: REGISTRY_ID } } });
    should(actual.registryId).equal(REGISTRY_ID);
  });

  it('should POST a preview for a source, and for the next version of an item', async () => {
    const calls: Call[] = [];
    const gateway = new ClientRegistryGateway(fakeClient(preview(), calls));
    await gateway.preview(REGISTRY_ID, { source: { kind: 'mcp', mcp: 'github' } });
    await gateway.preview(REGISTRY_ID, { itemId: SKILL_ID });
    should(calls[0]).match({ route: 'POST /v1/registries/:id/items/preview', init: { params: { id: REGISTRY_ID } } });
    should(bodyOf(calls[0])).eql({ source: { kind: 'mcp', mcp: 'github' } });
    should(bodyOf(calls[1])).eql({ itemId: SKILL_ID });
  });

  it('should POST an add with the preview digest', async () => {
    const calls: Call[] = [];
    await new ClientRegistryGateway(fakeClient(published(), calls)).add(REGISTRY_ID, {
      source: { kind: 'skill', skill: 'pdf-tools' },
      digest: NEW_DIGEST,
      summary: 'mine',
    });
    should(calls[0]).match({ route: 'POST /v1/registries/:id/items', init: { params: { id: REGISTRY_ID } } });
    should(bodyOf(calls[0])).eql({
      source: { kind: 'skill', skill: 'pdf-tools' },
      digest: NEW_DIGEST,
      summary: 'mine',
    });
  });

  it('should refuse an add with a malformed digest before sending it', async () => {
    const calls: Call[] = [];
    const gateway = new ClientRegistryGateway(fakeClient(published(), calls));
    await gateway.add(REGISTRY_ID, { source: { kind: 'mcp', mcp: 'x' }, digest: 'nope' as typeof DIGEST }).then(
      () => should.fail(undefined, undefined, 'expected a refusal'),
      () => undefined,
    );
    should(calls).have.length(0);
  });

  it('should POST the next version of an item', async () => {
    const calls: Call[] = [];
    await new ClientRegistryGateway(fakeClient(published(), calls)).publishVersion(REGISTRY_ID, SKILL_ID, {
      digest: NEW_DIGEST,
    });
    should(calls[0]).match({
      route: 'POST /v1/registries/:id/items/:itemId/versions',
      init: { params: { id: REGISTRY_ID, itemId: SKILL_ID } },
    });
    should(bodyOf(calls[0])).eql({ digest: NEW_DIGEST });
  });

  it('should GET one kept item, by its encoded id', async () => {
    const calls: Call[] = [];
    const item = await new ClientRegistryGateway(fakeClient(sharedItem(), calls)).getItem(SKILL_ID);
    should(item.itemId).equal(SKILL_ID);
    should(calls[0]).match({ route: 'GET /v1/registry-items/:itemId', init: { params: { itemId: SKILL_ID } } });
  });

  it('should DELETE an item to withdraw it', async () => {
    const calls: Call[] = [];
    const actual = await new ClientRegistryGateway(fakeClient(withdrawn(), calls)).withdraw(REGISTRY_ID, SKILL_ID);
    should(calls[0]).match({
      route: 'DELETE /v1/registries/:id/items/:itemId',
      init: { params: { id: REGISTRY_ID, itemId: SKILL_ID } },
    });
    should(actual.revision).equal(5);
  });

  it('should POST an export and parse the signed file', async () => {
    const calls: Call[] = [];
    const actual = await new ClientRegistryGateway(fakeClient(registryFile(), calls)).export(REGISTRY_ID, {
      itemIds: [SKILL_ID],
    });
    should(calls[0]).match({ route: 'POST /v1/registries/:id/export', init: { params: { id: REGISTRY_ID } } });
    should(bodyOf(calls[0])).eql({ itemIds: [SKILL_ID] });
    should(actual.format).equal('ferretry-catalog-file');
  });
});
