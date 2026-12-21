import { expect, it } from 'bun:test';
import { PublicRegistryController } from '../../../../cli/lib/registry-public/controller.ts';
import { registry, CapturingOutput } from './fixtures.ts';

it('turns public sharing off without asking, resolves names, and prints the link', async () => {
  const out = new CapturingOutput();
  const calls: unknown[] = [];
  const entry = registry();
  const controller = new PublicRegistryController(
    {
      list: async () => ({ registries: [entry] }),
      setVisibility: async (id, visibility) => {
        calls.push([id, visibility]);
        return { ...entry, visibility };
      },
      link: async () => ({ link: 'https://app.example/registry#v1', notice: 'The relay sees when someone connects.' }),
    },
    out,
  );
  await controller.public(entry.name, 'off', {});
  expect(out.text).toContain('Public sharing stopped');
  await controller.public(entry.id, 'off', { json: true });
  expect(calls).toEqual([
    [entry.id, 'members'],
    [entry.id, 'members'],
  ]);
  await controller.link(entry.id, {});
  expect(out.text).toContain('https://app.example/registry#v1');
  await expect(controller.public(entry.id, 'maybe', {})).rejects.toThrow('on or off');
});

it('never publishes from a terminal: "on" says plainly to use the app and sends nothing', async () => {
  const entry = registry();
  const out = new CapturingOutput();
  let writes = 0;
  const gateway = {
    list: async () => ({ registries: [entry] }),
    setVisibility: async () => {
      writes++;
      return entry;
    },
    link: async () => ({ link: 'https://app.example/registry', notice: 'Relay notice.' }),
  };
  const controller = new PublicRegistryController(gateway, out);
  const refused = controller.public(entry.id, 'on', {});
  await expect(refused).rejects.toThrow('fresh passkey');
  await expect(refused).rejects.toThrow('from the app');
  await expect(controller.public(entry.id, 'on', { json: true })).rejects.toThrow('Nothing was changed');
  expect(writes).toBe(0);
  await controller.link(entry.id, { json: true });
  expect(JSON.parse(out.lines.at(-1)!)).toEqual(await gateway.link());
});

it('uses the declared gateway routes and validates the response bodies', async () => {
  const { ClientPublicRegistryGateway } = await import('../../../../cli/lib/registry-public/gateway.ts');
  const { registryList } = await import('./fixtures.ts');
  const calls: { route: string; init: unknown }[] = [];
  let payload: unknown = registryList();
  const gateway = new ClientPublicRegistryGateway({
    call: async <T>(route: string, init?: unknown): Promise<T> => {
      calls.push({ route, init });
      return payload as T;
    },
  });
  expect((await gateway.list()).registries).toHaveLength(1);
  payload = registry({ visibility: 'public' });
  expect((await gateway.setVisibility(registry().id, 'public')).visibility).toBe('public');
  payload = { link: 'https://app.example/registry', notice: 'Relay notice.' };
  expect(await gateway.link(registry().id)).toEqual({ link: 'https://app.example/registry', notice: 'Relay notice.' });
  expect(calls.map(call => call.route)).toEqual([
    'GET /v1/registries',
    'PUT /v1/registries/:id/visibility',
    'GET /v1/registries/:id/public-link',
  ]);
  expect(calls[1]?.init).toEqual({ params: { id: registry().id }, body: { visibility: 'public' } });
});
