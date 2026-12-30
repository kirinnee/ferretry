/**
 * "Tunnel only" is kept only after THIS device opened the tunnel. The machine's "started" is `cloudflared` registering from
 * the machine; a browser that cannot open the address is told 1006 with an empty reason whether the name is missing, the
 * connection is refused or a filter drops it, and says nothing at all for a filter that stays silent.
 */
import { expect, test } from 'bun:test';
import type { BrowserSocket } from '../../../app/adapters/browser-relay-dial.ts';
import { tunnelCheckCannotOpen } from '../../../app/lib/tunnel-blocked.ts';
import { checkTunnelFromHere, TUNNEL_CHECK_CAP_MS, TUNNEL_CHECK_NO_TUNNEL } from '../../../app/lib/tunnel-check.ts';

const DAEMON = `fy_daemon_${'A'.repeat(43)}`;
const TUNNEL = { kind: 'tunnel', tunnelUrl: 'https://abc.tunnel.example' } as const;

/** One scripted address: what it does the moment it is dialled, and every socket the check opened, with what was said to it. */
function world(script: (socket: ScriptedSocket) => void) {
  const dialled: ScriptedSocket[] = [];
  const timers: Array<{ at: number; run: () => void }> = [];
  const fired: number[] = [];
  const openSocket = (url: string): BrowserSocket => {
    const socket = new ScriptedSocket(url);
    dialled.push(socket);
    queueMicrotask(() => script(socket));
    return socket;
  };
  const after = (delayMs: number, run: () => void): void => {
    timers.push({ at: delayMs, run });
  };
  const elapse = (): void => {
    for (const timer of timers.splice(0)) {
      fired.push(timer.at);
      timer.run();
    }
  };
  return { deps: { openSocket, after }, dialled, elapse, fired };
}

class ScriptedSocket implements BrowserSocket {
  binaryType = 'arraybuffer';
  onopen: (() => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  closed: Array<{ code?: number; reason?: string }> = [];
  constructor(readonly url: string) {}
  send(): void {}
  close(code?: number, reason?: string): void {
    this.closed.push({ ...(code === undefined ? {} : { code }), ...(reason === undefined ? {} : { reason }) });
  }
}

test('an address that opens passes the check, and the check keeps no socket', async () => {
  const w = world(socket => socket.onopen?.());
  const result = await checkTunnelFromHere(w.deps, TUNNEL, DAEMON);
  expect(result).toEqual({ ok: true });
  expect(w.dialled.map(socket => socket.url)).toEqual([`wss://abc.tunnel.example/v1/rendezvous/${DAEMON}/client`]);
  expect(w.dialled[0]?.closed).toHaveLength(1);
});

test('an address that is refused or has no such name fails at once, in the words that name this device and the address', async () => {
  // A browser tells the two apart by nothing: 1006, no reason.
  const refused = world(socket => socket.onclose?.({ code: 1006, reason: '' }));
  const result = await checkTunnelFromHere(refused.deps, TUNNEL, DAEMON);
  expect(result).toEqual({
    ok: false,
    reason: 'this device cannot open abc.tunnel.example: something on this device’s network may block the tunnel',
  });
  const errored = world(socket => {
    socket.onerror?.();
    socket.onclose?.({ code: 1006, reason: '' });
  });
  expect((await checkTunnelFromHere(errored.deps, TUNNEL, DAEMON)).ok).toBe(false);
});

test('an address that says nothing is given the cap and no longer, and its socket is closed', async () => {
  const w = world(() => undefined);
  const pending = checkTunnelFromHere(w.deps, TUNNEL, DAEMON);
  await Promise.resolve();
  w.elapse();
  const result = await pending;
  expect(w.fired).toEqual([TUNNEL_CHECK_CAP_MS]);
  expect(result.ok).toBe(false);
  expect(w.dialled[0]?.closed).toHaveLength(1);
});

test('a socket that opens after the cap has been spent changes nothing', async () => {
  const w = world(() => undefined);
  const pending = checkTunnelFromHere(w.deps, TUNNEL, DAEMON);
  await Promise.resolve();
  w.elapse();
  expect((await pending).ok).toBe(false);
  w.dialled[0]?.onopen?.();
  expect(w.dialled[0]?.closed).toHaveLength(1);
});

test('a machine that published no tunnel is not asked, and nothing is dialled', async () => {
  const w = world(socket => socket.onopen?.());
  expect(await checkTunnelFromHere(w.deps, undefined, DAEMON)).toEqual({ ok: false, reason: TUNNEL_CHECK_NO_TUNNEL });
  expect(w.dialled).toEqual([]);
});

test('a browser that refuses to dial at all fails the check in the same words, with nothing to close', async () => {
  const deps = {
    openSocket: (): BrowserSocket => {
      throw new Error('blocked by the page');
    },
    after: () => undefined,
  };
  expect(await checkTunnelFromHere(deps, TUNNEL, DAEMON)).toEqual({
    ok: false,
    reason: 'this device cannot open abc.tunnel.example: something on this device’s network may block the tunnel',
  });
});

test('a socket that cannot be closed any more does not change the answer', async () => {
  const w = world(socket => {
    socket.close = () => {
      throw new Error('already gone');
    };
    socket.onopen?.();
  });
  expect(await checkTunnelFromHere(w.deps, TUNNEL, DAEMON)).toEqual({ ok: true });
});

test('words for an address that is not an address name the text itself', () => {
  expect(tunnelCheckCannotOpen('not an address')).toBe(
    'this device cannot open not an address: something on this device’s network may block the tunnel',
  );
});
