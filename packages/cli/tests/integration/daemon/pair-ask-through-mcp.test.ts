/**
 * A FERRET ASKS FOR A DEVICE THROUGH ITS OWN `fy mcp serve`, on the real daemon: the tool is in the list a ferret's model reads, a call
 * to it reaches the daemon as that ferret, and the person's window holds ONE request that says nothing in the ferret's words.
 * Without this row a tool declared by a plugin could stand in its manifest and daemon and still be "no tool" to every ferret.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { bootRealDaemon, FY_COMMAND, type RealDaemon } from '../support/real-daemon.ts';

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon([{ id: 'f1', mode: 'auto' }]);
}, 120_000);
afterAll(async () => {
  await daemon?.dispose();
}, 30_000);

const lines = (...messages: readonly unknown[]): string =>
  messages.map(message => `${JSON.stringify(message)}\n`).join('');
const INIT = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {} },
};

interface Reply {
  readonly id: number;
  readonly result?: {
    readonly tools?: readonly { readonly name: string; readonly inputSchema: { readonly properties?: object } }[];
    readonly isError?: boolean;
    readonly content?: readonly { readonly text: string }[];
  };
  readonly error?: { readonly message: string };
}
const talk = async (...messages: readonly unknown[]): Promise<readonly Reply[]> => {
  const ran = await daemon.run('f1', [...FY_COMMAND, 'mcp', 'serve'], daemon.home, {}, lines(INIT, ...messages));
  expect(ran.code, ran.err).toBe(0);
  return ran.out
    .split('\n')
    .filter(line => line.trim() !== '')
    .map(line => JSON.parse(line) as Reply);
};

describe('a ferret asks for a device through fy mcp serve', () => {
  test('the list holds pair_ask with name, rights and why, and a call raises ONE request that carries none of the ferret’s words', async () => {
    const listed = (await talk({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).find(reply => reply.id === 2);
    const tool = listed?.result?.tools?.find(row => row.name === 'pair_ask');
    expect(tool, 'pair_ask is not in the list a ferret reads').toBeDefined();
    expect(Object.keys(tool?.inputSchema.properties ?? {}).sort()).toEqual(['name', 'rights', 'why']);

    const call = {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'pair_ask',
        arguments: { name: 'anna’s phone', rights: 'limited', why: 'to see her ferrets on the bus' },
      },
    };
    const answered = (await talk(call)).find(reply => reply.id === 3);
    const text = answered?.result?.content?.map(part => part.text).join(' ') ?? answered?.error?.message ?? '';
    expect(answered?.result?.isError, text).not.toBe(true);
    expect(text).not.toContain('no tool');

    const inChat = (
      JSON.parse((await daemon.call('GET', '/v1/ferrets/f1/requests')).text) as {
        requests: { state: string }[];
      }
    ).requests;
    expect(inChat.map(each => each.state)).toEqual(['open']);
    // Nothing of the ferret's words in what the window holds, and no code anywhere in what the ferret was told.
    expect(JSON.stringify(inChat)).not.toContain('anna');
    expect(JSON.stringify(inChat)).not.toContain('her ferrets');
    expect(text).not.toMatch(/[0-9A-Z]{4}-[0-9A-Z]{4}/u);
    // The person sees the ask, as names and words, on the route made for it.
    const asks = JSON.parse((await daemon.call('GET', '/v1/pair/asks')).text) as { asks: { name: string }[] };
    expect(asks.asks.map(ask => ask.name)).toEqual(['anna’s phone']);
  }, 60_000);
});
