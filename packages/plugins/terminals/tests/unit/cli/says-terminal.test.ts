/** What opens a job or a terminal says in which terminal it was typed, and nothing else does (docs/pack-mode.md). */
import { expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { saysTerminal } from '../../../cli/lib/says-terminal.ts';

test('a job and a terminal say the terminal they were typed in, other calls and other shells say none', async () => {
  const sent: unknown[] = [];
  const client = {
    call: async (_route: string, init?: { query?: unknown }) => void sent.push(init?.query),
  } as unknown as PluginClient;
  const typed = saysTerminal(client, 'its/f1/t1');
  const at = { params: { ferretId: 'f1' } };
  await typed.call('POST /v1/ferrets/:ferretId/jobs', at);
  await typed.call('POST /v1/ferrets/:ferretId/surfaces/terminals/tools', at);
  await typed.call('GET /v1/ferrets/:ferretId/jobs', { ...at, query: { tail: '5' } });
  await typed.call('GET /v1/ferrets/:ferretId/jobs');
  await saysTerminal(client, undefined).call('POST /v1/ferrets/:ferretId/jobs', at);
  expect(sent).toEqual([{ terminal: 'its/f1/t1' }, { terminal: 'its/f1/t1' }, { tail: '5' }, undefined, undefined]);
});
