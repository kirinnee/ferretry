/** `fy topic split` raises an item, so it says where it was typed: in a ferret's terminal the item is that ferret's, and nobody's only where a person typed it. */
import { describe, expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import cli from '../../../cli/index.ts';

const split = async (env: Record<string, string> | undefined) => {
  const queries: unknown[] = [];
  const client = {
    call: async (_route: string, init?: { query?: unknown }) => {
      queries.push(init?.query);
      // Only the first look at the topic matters here: what it sent along.
      throw new Error('the daemon is not there');
    },
  } as unknown as PluginClient;
  const half = cli.build?.({
    manifest: cli.manifest,
    client,
    io: { out: () => undefined, err: () => undefined, isTty: false },
    ...(env === undefined ? {} : { env }),
  });
  await half?.verbs['topic split']?.({ args: ['T1', 'F1'], options: { title: 'Small', why: 'It grew.' } }).catch(
    () => undefined,
  );
  return queries;
};

describe('fy topic split, typed somewhere', () => {
  test('in a ferret’s terminal says which terminal, so the item is that ferret’s', async () => {
    const queries = await split({ FY_TERMINAL: 'its/f1/t1' });
    expect(queries.length).toBeGreaterThan(0);
    expect(queries.every(query => (query as { terminal?: string } | undefined)?.terminal === 'its/f1/t1')).toBe(true);
  });

  test('in a person’s own shell says nothing of a terminal', async () => {
    const queries = await split({});
    expect(queries.length).toBeGreaterThan(0);
    expect(queries.some(query => (query as { terminal?: string } | undefined)?.terminal !== undefined)).toBe(false);
  });
});
