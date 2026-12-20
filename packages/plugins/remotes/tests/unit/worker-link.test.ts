import { describe, expect, test } from 'bun:test';
import { LINK_PATH, WELCOME_WAIT_MS, openLink, type LinkPorts, type LinkTransport } from '../../agent/link.ts';

type SocketListeners = Parameters<LinkTransport['socket']>[1];
type TransportSocket = ReturnType<LinkTransport['socket']>;
import { REMOTES_PROTOCOL } from '../../contract/index.ts';

function harness() {
  const sent: string[] = [];
  const closes: [number | undefined, string | undefined][] = [];
  const timers: { delay: number; run: () => void; live: boolean }[] = [];
  let listeners: SocketListeners | undefined;
  let path: string | undefined;
  const clock = { ms: 1_000 };
  const ports: LinkPorts = {
    transport: {
      socket: (opened: string, given: SocketListeners): TransportSocket => {
        path = opened;
        listeners = given;
        return {
          send: frame => void sent.push(String(frame)),
          close: (code, reason) => void closes.push([code, reason]),
        };
      },
    },
    name: 'build box',
    offers: ['browser', 'proxy'],
    now: () => clock.ms,
    after: (delay, run) => {
      const timer = { delay, run, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
  };
  return { ports, sent, closes, timers, clock, listeners: () => listeners as SocketListeners, path: () => path };
}

describe('one link', () => {
  test('says hello when the stream opens, and is welcomed', async () => {
    const h = harness();
    const link = openLink(h.ports);
    expect(h.path()).toBe(LINK_PATH);
    h.listeners().onOpen?.();
    expect(JSON.parse(h.sent[0] ?? '')).toEqual({
      t: 'hello',
      protocol: REMOTES_PROTOCOL,
      proxyGuard: 2,
      name: 'build box',
      capabilities: ['browser', 'proxy'],
    });
    h.listeners().onFrame(JSON.stringify({ t: 'welcome', protocol: REMOTES_PROTOCOL, worker: 'fy_device_id_x' }));
    h.listeners().onFrame(new Uint8Array([1, 2, 3]));
    h.clock.ms += 5_000;
    h.listeners().onClose('this worker linked again; the older link ended', 4409);
    expect(await link.ended).toEqual({
      welcomed: true,
      upMs: 5_000,
      code: 4409,
      reason: 'this worker linked again; the older link ended',
    });
  });

  test('says how many bytes the session still holds, and none when the socket cannot say', () => {
    const h = harness();
    const link = openLink(h.ports);
    expect(link.queued()).toBe(0);
    const counted = openLink({
      ...h.ports,
      transport: { socket: () => ({ send: () => undefined, close: () => undefined, queued: () => 4_096 }) },
    });
    expect(counted.queued()).toBe(4_096);
  });

  test('a daemon that never welcomes is left after the wait', async () => {
    const h = harness();
    const link = openLink(h.ports);
    h.listeners().onOpen?.();
    const timer = h.timers.find(candidate => candidate.live);
    expect(timer?.delay).toBe(WELCOME_WAIT_MS);
    timer?.run();
    const end = await link.ended;
    expect(end).toMatchObject({ welcomed: false, upMs: 0 });
    expect(h.closes[0]?.[0]).toBe(4408);
  });

  test('an end before any welcome reports no uptime, and leaving ends it', async () => {
    const h = harness();
    const refused = openLink(h.ports);
    h.listeners().onClose('the daemon refused this stream: 403', 4403);
    expect(await refused.ended).toMatchObject({ welcomed: false, upMs: 0, code: 4403 });

    const h2 = harness();
    const left = openLink(h2.ports);
    left.leave();
    expect(await left.ended).toMatchObject({ code: 1000 });
    expect(h2.closes[0]?.[0]).toBe(1000);
  });
});
