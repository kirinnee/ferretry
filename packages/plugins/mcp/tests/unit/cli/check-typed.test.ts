/** `fy mcp check` typed in a terminal of Ferretry says which one, so a start in the server's command is of whoever holds it (docs/pack-mode.md). */
import { expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { clientServersGateway } from '../../../cli/lib/servers.ts';

test('a check says the terminal it was typed in, and nothing outside one', async () => {
  const sent: { query?: unknown }[] = [];
  const client = {
    call: async (_route: string, init: { query?: unknown }) => {
      sent.push(init);
      throw new Error('no daemon here');
    },
  } as unknown as PluginClient;
  await clientServersGateway(client, 'its/f1/t1')
    .check('a')
    .catch(() => undefined);
  await clientServersGateway(client)
    .check('a')
    .catch(() => undefined);
  expect(sent.map(init => init.query)).toEqual([{ terminal: 'its/f1/t1' }, undefined]);
});
