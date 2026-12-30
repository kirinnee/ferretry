import { describe, expect, it } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { putJevKey, readJevStored } from '../../../app/lib/jev-key.ts';

/** The machine's secret store as the page reads it: the names it holds, or a failure. Every call is kept, with its options. */
const asked: { route: string; options: unknown }[] = [];
const store = (answer: unknown | 'broken') =>
  ({
    call: async (route: string, options?: unknown) => {
      asked.push({ route, options });
      if (route !== 'GET /v1/secrets') throw new Error(`unexpected ${route}`);
      if (answer === 'broken') throw new Error('could not read');
      return answer;
    },
  }) as unknown as PluginClient;

describe('whether the Jev key is stored and named (names only, never a value)', () => {
  it('is set when the store holds it and the settings name it', async () => {
    const client = store({ health: 'ready', secrets: [{ name: 'JEV_API_KEY' }] });
    expect(await readJevStored(client, 'named')).toBe('set');
  });

  it('asks the secret list quietly, so a step-up the machine wants is never a prompt nobody asked for', async () => {
    asked.length = 0;
    await readJevStored(store({ health: 'ready', secrets: [] }), 'named');
    expect(asked).toEqual([{ route: 'GET /v1/secrets', options: { quiet: true } }]);
  });

  it('is not named when the store holds it and the settings do not name it', async () => {
    const client = store({ health: 'ready', secrets: [{ name: 'JEV_API_KEY' }] });
    expect(await readJevStored(client, 'not_named')).toBe('not_named');
  });

  it('is missing when the store holds other names only', async () => {
    const client = store({ health: 'ready', secrets: [{ name: 'SOMETHING_ELSE' }] });
    expect(await readJevStored(client, 'named')).toBe('missing');
  });

  it('is unknown for a damaged store, and when the store cannot be read, never "missing"', async () => {
    expect(await readJevStored(store({ health: 'damaged', secrets: [] }), 'named')).toBe('unknown');
    expect(await readJevStored(store('broken'), 'named')).toBe('unknown');
    expect(await readJevStored(store({ nothing: 'useful' }), 'named')).toBe('unknown');
  });
});

describe('filing the Jev key', () => {
  it('posts the name and the value to the secret store, and answers nothing', async () => {
    const calls: { route: string; body: unknown }[] = [];
    const client = {
      call: async (route: string, options?: { body?: unknown }) => {
        calls.push({ route, body: options?.body });
        return undefined;
      },
    } as unknown as PluginClient;

    await expect(putJevKey(client, 'a-made-up-value')).resolves.toBeUndefined();

    expect(calls).toEqual([{ route: 'POST /v1/secrets', body: { name: 'JEV_API_KEY', value: 'a-made-up-value' } }]);
  });
});
