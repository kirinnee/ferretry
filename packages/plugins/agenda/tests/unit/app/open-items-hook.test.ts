import { describe, expect, it } from 'bun:test';
import { isFerretsOpenItems } from '@ferretry/core-ferrets/contract';
import { createOpenItems, openItemsOf } from '../../../app/lib/open-items-hook.ts';

const clientWith = (answer: () => unknown) => {
  const calls: { route: string; body: unknown }[] = [];
  const client = {
    call: async (route: string, init?: { readonly body?: unknown }) => {
      calls.push({ route, body: init?.body });
      return answer();
    },
  };
  return { calls, client: client as never };
};

const ROUTE = 'POST /v1/agenda/clear-agents';

describe('ferrets.open-items', () => {
  it('counts with a dry run, closes for real, and has the lists read again only then', async () => {
    const { calls, client } = clientWith(() => ({ cleared: 3, ferrets: 1 }));
    let read = 0;
    const items = createOpenItems(client, () => (read += 1));
    expect(isFerretsOpenItems(items)).toBe(true);
    expect(await items.count('w1')).toBe(3);
    expect(read).toBe(0);
    expect(await items.closeAll('w1')).toBe(3);
    expect(read).toBe(1);
    expect(calls).toEqual([
      { route: ROUTE, body: { ferret: 'w1', dryRun: true } },
      { route: ROUTE, body: { ferret: 'w1' } },
    ]);
  });

  it('a closing that failed is an error, and nothing is read again for it', async () => {
    const { client } = clientWith(() => {
      throw new Error('it did not close');
    });
    let read = 0;
    await expect(createOpenItems(client, () => (read += 1)).closeAll('w1')).rejects.toThrow('it did not close');
    expect(read).toBe(0);
  });

  it('is one value per client, so the shell always hands out the same one', () => {
    const { client } = clientWith(() => ({ cleared: 0, ferrets: 0 }));
    expect(openItemsOf(client, () => undefined)).toBe(openItemsOf(client, () => undefined));
  });
});
