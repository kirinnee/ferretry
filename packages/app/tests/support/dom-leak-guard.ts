import { relative } from 'node:path';
import { afterEach, beforeEach } from 'bun:test';
import { DaemonClient } from '../../src/client/daemon-client.ts';
import { resetInputModalityStore } from '../../src/ui/hooks/use-input-modality.ts';

/**
 * A TEST LEAVES NOTHING BEHIND. Preloaded by `bunfig.unit.toml` and `bunfig.perf.toml`.
 *
 * `scripts/ci/test.sh` runs every unit file in ONE `bun test` process, and happy-dom registers once per
 * process: its `document` and its replacement globals outlive the file that asked for them. Two things
 * then reach files that never wanted a DOM, far from their cause:
 *
 * 1. NODES. A root one test mounts and never unmounts stays in `document.body`, and a later file's
 *    whole-page query reads it (a left-over command bar answered picker-combobox's
 *    `input[role="combobox"]`; a left-over inbox hint line failed answer-quickly's "closes on Esc").
 *    After every test, each root `mount` (dom.ts) or `render` (react.ts) made and nobody unmounted is
 *    unmounted inside `act`, so the effects, intervals and portals it started stop with it, and the body
 *    is emptied of whatever a test appended by hand.
 * 2. GLOBALS. happy-dom replaces `WebSocket`, `fetch`, `Request`, `Response`, `Headers`, `AbortController`,
 *    `AbortSignal` and `DOMException` with classes that cannot talk to a real server, be returned from
 *    `Bun.serve` or be handed to a native `Request`. The carrier-listener, tunnel and socket-transport files,
 *    which dial or serve a real socket, read "The subprotocol '[object Object]' is invalid" and "Expected a
 *    Response object"; the MCP launch-renewal files, which build native requests, silently lose their second
 *    token request; and once the native `AbortController` is back, its abort reason is a native
 *    `DOMException`, which is no `instanceof` happy-dom's (passkey-retry's G95 aborted read).
 *    It also replaces `TransformStream` and `WritableStream`: a native `ReadableStream` piped through the DOM's
 *    transform throws "The transform's 'readable' property must be a ReadableStream", which failed the Vault's
 *    reply masking (echo-mask, minted-exchange) for no reason of its own.
 *    The input-capability store (`useInputModality`) is the same kind of leak: it keeps the `matchMedia` lists it
 *    first obtained, so a file that stubbed `matchMedia` while a component read it left a touch device behind, and
 *    the composer's menu footer (hidden on touch) vanished from the next file's `/` menu.
 *    The native ones are captured here, before any DOM registers, and put back after every test. No unit
 *    DOM file reaches a network (each hands its component a fake).
 *
 * 3. CLIENTS. A `DaemonClient` that is never stopped dials its event feed again and again, with a jittered wait of a few
 *    hundred milliseconds each time, for as long as the process lives, so its timer fires inside whichever later file is
 *    running (the no-real-waits guard then blamed phone-serve's "one hiccup" test for a wait it never armed). Every
 *    shell test mounts a runtime that makes one, and not every test stops it. When a NEW file's first test begins, every
 *    client an EARLIER file used and left running is stopped, so a leak ends where the file does and can never reach a
 *    later one. A client is met through its methods (wrapped below), not through a registry the product keeps.
 *
 * It is an `afterEach`, not an `afterAll`: Bun runs a preload's `afterAll` once for the whole run, not once
 * per file. So a root is mounted INSIDE the test that uses it, never in a `beforeAll`.
 */
const network = [
  'fetch',
  'Request',
  'Response',
  'Headers',
  'WebSocket',
  'AbortController',
  'AbortSignal',
  'DOMException',
  'ReadableStream',
  'TransformStream',
  'WritableStream',
] as const;
const natives = network.map(name => [name, Reflect.get(globalThis, name)] as const);

afterEach(async () => {
  const live = (globalThis as { __ferretryLiveMounts?: Set<() => Promise<void>> }).__ferretryLiveMounts;
  for (const unmount of [...(live ?? [])]) await unmount();
  // A file may stand in its own `document` (Connections' page-signal fakes have no body): only a real body is emptied.
  if (typeof document !== 'undefined') document?.body?.replaceChildren?.();
  for (const [name, native] of natives) Reflect.set(globalThis, name, native);
  // The shared input-capability store keeps the first `matchMedia` answers it got: forget them (after the unmounts
  // above, so no mounted reader is left subscribed to a store that restarts).
  resetInputModalityStore();
  // The agenda's half-filled forms are kept on the device across a reload (hooks/use-kept.ts): one test's draft is never the next one's.
  try {
    // The page being hidden writes what waits (as a phone dropping it would), and then it is forgotten.
    globalThis.dispatchEvent?.(new Event('pagehide'));
    globalThis.localStorage?.removeItem?.('fy:agenda:kept');
  } catch {
    // A file that stands in its own storage may refuse: nothing to forget there.
  }
});

/** The test file that is running now (Bun points `main` at each file in turn). */
const running = (): string => relative(process.cwd(), Bun.main);
const clientFile = new Map<DaemonClient, string>();
const stoppedClients = new WeakSet<DaemonClient>();
const clientProto = DaemonClient.prototype as unknown as Record<string, unknown>;
for (const name of Object.getOwnPropertyNames(clientProto)) {
  const real = Object.getOwnPropertyDescriptor(clientProto, name)?.value;
  if (name === 'constructor' || typeof real !== 'function') continue;
  Reflect.set(clientProto, name, function (this: DaemonClient, ...args: unknown[]) {
    if (name === 'stop') stoppedClients.add(this);
    else if (!stoppedClients.has(this) && !clientFile.has(this)) clientFile.set(this, running());
    return (real as (...given: unknown[]) => unknown).apply(this, args);
  });
}
let lastFile = '';
beforeEach(() => {
  const file = running();
  if (file === lastFile) return;
  lastFile = file;
  const left = new Map<string, number>();
  for (const [client, born] of [...clientFile]) {
    if (born === file) continue;
    clientFile.delete(client);
    if (stoppedClients.has(client)) continue;
    left.set(born, (left.get(born) ?? 0) + 1);
    try {
      client.stop();
    } catch {
      // Best effort: a fake transport an earlier file tore down may refuse its close; the client is dropped either way.
    }
  }
  // One line per file that left clients running, so a leak stays visible; it is not a failure.
  for (const [born, count] of left)
    console.warn(`dom-leak-guard: ${born} left ${String(count)} DaemonClient(s) running; stopped them before ${file}`);
});
