import { afterEach } from 'bun:test';

/**
 * A FILE THAT REGISTERS HAPPY-DOM CANNOT HAND ITS FAKE NETWORK TO THE NEXT FILE. Preloaded by `bunfig.int.toml`.
 *
 * `scripts/ci/test.sh` runs a whole group of integration files in ONE `bun test` process. happy-dom replaces `fetch`,
 * `Request`, `Response`, `Headers` and `WebSocket` with classes that cannot talk to a real server, and a file that
 * registers it and never unregisters (a support import that registers at load, no `unregisterDom()` in an `afterAll`)
 * left them for EVERY later file: scene servers that "never answer", "Expected a Response object", "Mixed Content"
 * (the connector's passkey-approval leaked 74 failures into shard 3).
 *
 * The natives are captured here, before any DOM registers, and put back after every test. Only these five: they are
 * the ones a real socket cannot live without, and an integration file that registers its own DOM in `beforeAll` for
 * the whole file (real-registry, two-release) reaches the daemon through the NATIVE ones already. The unit tier's
 * `dom-leak-guard.ts` also restores the abort and stream classes and empties `document.body`; that cannot run here,
 * because those files keep one DOM-built `AbortSignal` across tests and break when it is swapped.
 */
const network = ['fetch', 'Request', 'Response', 'Headers', 'WebSocket'] as const;
const natives = network.map(name => [name, Reflect.get(globalThis, name)] as const);

afterEach(() => {
  for (const [name, native] of natives) Reflect.set(globalThis, name, native);
});
