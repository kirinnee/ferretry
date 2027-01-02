/** Every call about a terminal or a job says in which terminal it was typed, and beside what it says already (docs/agent-tools.md). */
import { expect, test } from 'bun:test';
import type { PluginClient } from '../../../manifest/index.ts';
import { saysTerminal } from '../../../manifest/says-terminal.ts';

test('a call says the terminal it was typed in, and none from any other shell', async () => {
  const sent: unknown[] = [];
  const client = {
    call: async (_route: string, init?: { query?: unknown }) => void sent.push(init?.query),
  } as unknown as PluginClient;
  const at = { params: { ferretId: 'f1' } };
  await saysTerminal(client, 'its/f1/t1').call('POST /v1/ferrets/:ferretId/jobs', at);
  await saysTerminal(client, 'its/f1/t1').call('GET /v1/ferrets/:ferretId/jobs', { ...at, query: { tail: '5' } });
  await saysTerminal(client, 'its/f1/t1').call('GET /v1/terminals');
  await saysTerminal(client, undefined).call('POST /v1/ferrets/:ferretId/jobs', at);
  expect(sent).toEqual([
    { terminal: 'its/f1/t1' },
    { tail: '5', terminal: 'its/f1/t1' },
    { terminal: 'its/f1/t1' },
    undefined,
  ]);
});
