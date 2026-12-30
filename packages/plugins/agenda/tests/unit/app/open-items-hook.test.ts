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
  it('counts with a dry run, closes for real, and hands out how they are put aside meanwhile', async () => {
    const { calls, client } = clientWith(() => ({ cleared: 3, ferrets: 1 }));
    const aside: unknown[] = [];
    const items = createOpenItems(client, ferret => {
      aside.push(ferret);
      return closed => void aside.push(closed);
    });
    expect(isFerretsOpenItems(items)).toBe(true);
    expect(await items.count('w1')).toBe(3);
    expect(await items.closeAll('w1')).toBe(3);
    expect(aside).toEqual([]);
    items.putAside?.('w1')(true);
    expect(aside).toEqual(['w1', true]);
    expect(calls).toEqual([
      { route: ROUTE, body: { ferret: 'w1', dryRun: true } },
      { route: ROUTE, body: { ferret: 'w1' } },
    ]);
  });

  it('a closing that failed is an error', async () => {
    const { client } = clientWith(() => {
      throw new Error('it did not close');
    });
    await expect(createOpenItems(client, undefined).closeAll('w1')).rejects.toThrow('it did not close');
  });

  it('is one value per client, so the shell always hands out the same one', () => {
    const { client } = clientWith(() => ({ cleared: 0, ferrets: 0 }));
    expect(openItemsOf(client, undefined)).toBe(openItemsOf(client, undefined));
  });
});
