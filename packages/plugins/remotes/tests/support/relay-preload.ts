/**
 * TEST-ONLY `bun --preload` for the REAL `agent/main.ts` PROCESS. `main.ts` reads the hosted relay's advertisement with the global
 * `fetch` and dials with the global `WebSocket`; nothing in the product is switched. This file answers the one directory fetch with a
 * relay address and sends every WebSocket to the rendezvous the test is serving on 127.0.0.1 (`FYW_TEST_RELAY_PORT`). It lives only
 * in the test tree and is named only by the integration tests that start `main.ts`.
 */
const port = process.env.FYW_TEST_RELAY_PORT;
if (port === undefined || port === '') throw new Error('FYW_TEST_RELAY_PORT is not set');

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (new URL(url).pathname === '/v1/default-relay' && process.env.FYW_TEST_RELAY_HANGS === 'yes') {
    console.log('asked where the relay is, and nobody answers');
    return await new Promise<Response>(() => undefined);
  }
  if (new URL(url).pathname === '/v1/default-relay')
    return Response.json({ version: 1, relayUrl: 'https://relay.example' });
  return await realFetch(input, init);
}) as typeof fetch;

const RealSocket = globalThis.WebSocket;
globalThis.WebSocket = class extends RealSocket {
  constructor(url: string | URL, protocols?: string | string[]) {
    const target = new URL(url);
    super(`ws://127.0.0.1:${port}${target.pathname}${target.search}`, protocols);
  }
} as typeof WebSocket;
