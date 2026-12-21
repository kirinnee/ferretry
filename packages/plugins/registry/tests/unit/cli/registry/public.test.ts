import { expect, it } from 'bun:test';
import { PublicRegistryController } from '../../../../cli/lib/registry-public/controller.ts';
import { registry, CapturingOutput, ScriptedPrompt } from './fixtures.ts';

it('explains public access before confirming, resolves names, and turns off without asking', async () => {
  const out = new CapturingOutput();
  const prompt = new ScriptedPrompt(['y']);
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
    prompt,
    true,
  );
  await controller.public(entry.name, 'on', {});
  expect(prompt.asked[0]).toContain('Anyone');
  expect(out.text).toContain('Anyone');
  await controller.public(entry.id, 'off', {});
  expect(prompt.asked).toHaveLength(1);
  expect(calls).toEqual([
    [entry.id, 'public'],
    [entry.id, 'members'],
  ]);
  await controller.link(entry.id, {});
  expect(out.text).toContain('https://app.example/registry#v1');
  await expect(controller.public(entry.id, 'maybe', { yes: true })).rejects.toThrow('on or off');
});

it('refuses unattended publishing or cancellation, and supports explicit yes and JSON', async () => {
  const entry = registry();
  const out = new CapturingOutput();
  const prompt = new ScriptedPrompt(['n']);
  let writes = 0;
  const gateway = {
    list: async () => ({ registries: [entry] }),
    setVisibility: async () => {
      writes++;
      return entry;
    },
    link: async () => ({ link: 'https://app.example/registry', notice: 'Relay notice.' }),
  };
  await expect(new PublicRegistryController(gateway, out, prompt, false).public(entry.id, 'on', {})).rejects.toThrow(
    '--yes',
  );
  await expect(new PublicRegistryController(gateway, out, prompt, true).public(entry.id, 'on', {})).rejects.toThrow(
    'Cancelled',
  );
  expect(writes).toBe(0);
  const controller = new PublicRegistryController(gateway, out, prompt, false);
  await controller.public(entry.id, 'on', { yes: true, json: true });
  expect(JSON.parse(out.lines.at(-1)!)).toEqual(entry);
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
