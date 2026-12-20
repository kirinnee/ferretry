import { describe, expect, test } from 'bun:test';
import { HOSTED_RELAY_DIRECTORY_ORIGIN } from '../../../contract/hosted-directory.ts';
import { linkRelayDirectory } from '../../../tail/link-relay.ts';

/** The directory's answer, played; what was asked for is kept. */
const answering = (response: () => Response) => {
  const asked: string[] = [];
  const read = linkRelayDirectory(async url => {
    asked.push(url);
    return response();
  });
  return { asked, read };
};

describe('the relay directory a linked host reads', () => {
  test('asks the one hosted directory, fresh each time', async () => {
    const { asked, read } = answering(() => Response.json({ version: 1, relayUrl: 'wss://relay.example' }));
    expect(await read()).toEqual({ kind: 'available', relayUrl: 'wss://relay.example' });
    await read();
    expect(asked).toEqual([
      `${HOSTED_RELAY_DIRECTORY_ORIGIN}/v1/default-relay`,
      `${HOSTED_RELAY_DIRECTORY_ORIGIN}/v1/default-relay`,
    ]);
  });

  test('never follows a redirect: a directory that sends this machine elsewhere is not obeyed', async () => {
    const inits: (RequestInit | undefined)[] = [];
    const read = linkRelayDirectory(async (_url, init) => {
      inits.push(init);
      return Response.json({ version: 1, relayUrl: null });
    });
    await read();
    expect(inits.map(init => init?.redirect)).toEqual(['error']);
  });

  test('says the relay is switched off', async () => {
    const { read } = answering(() => Response.json({ version: 1, relayUrl: null }));
    expect(await read()).toEqual({ kind: 'none', sentence: 'Ferretry’s relay is switched off right now' });
  });

  test('says why it could not find out', async () => {
    const { read } = answering(() => new Response('down', { status: 503 }));
    expect(await read()).toEqual({
      kind: 'none',
      sentence: 'no relay could be discovered: the relay directory answered 503',
    });
  });
});
