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
