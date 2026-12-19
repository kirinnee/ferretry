/**
 * HOW LONG A TUNNEL LEG GETS TO BE ACCEPTED (`app/carriers/router.ts`). A tunnel is a REMOTE carrier, reached through
 * Cloudflare like the relay, so it is not given the direct address's 4 s LAN floor: on a poor phone link that floor ended
 * every first tunnel dial and the walk went to the relay. It gets the direct cap (15 s) with no history. The relay no
 * longer waits for that: it is raced against the tunnel, dialled after the head start (1 s with no history), so a
 * tunnel that stalls hands over to the relay then, not at 15 s. Real kernel session layer, scripted network, hand-fired timers.
 */
import { describe, expect, test } from 'bun:test';
import type { BrowserSocket } from '../../../app/adapters/browser-relay-dial.ts';
import { DIRECT_ACCEPT_CAP_MS } from '../../../app/lib/keepalive-timing.ts';
import { MachineRttLog } from '../../../app/lib/machine-rtt.ts';
import { carriedOver, rig } from '../../support/router-rig.ts';

const RELAY = 'wss://relay.example';
const TUNNEL_URL = 'https://abc.tunnel.example';
const RELAY_HOST = new URL(RELAY).host;
const TUNNEL_HOST = new URL(TUNNEL_URL).host;
const PUBLISHED = [
  { kind: 'tunnel', url: TUNNEL_URL },
  { kind: 'relay', url: RELAY },
] as const;
const RACE_HEAD_START_MS = 1_000;
const request = { method: 'GET', path: '/v1/carriers' } as const;
const pause = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 15));
const noHistory = () => ({ machineRtt: new MachineRttLog(null) });

/** The daemon behind `inner` answers only once `release()` is called: a handshake that takes several slow round trips. */
function slow(inner: BrowserSocket): { readonly socket: BrowserSocket; readonly release: () => void } {
  const held: (() => void)[] = [];
  let open = false;
  const gate = (run: () => void): void => (open ? run() : void held.push(run));
  const socket: BrowserSocket = {
    binaryType: inner.binaryType,
    onopen: null,
    onclose: null,
    onerror: null,
    onmessage: null,
    send: data => inner.send(data),
    close: (code, reason) => inner.close(code, reason),
  };
  inner.onopen = () => gate(() => socket.onopen?.());
  inner.onmessage = event => gate(() => socket.onmessage?.(event));
  inner.onclose = event => gate(() => socket.onclose?.(event));
  return {
    socket,
    release: () => {
      open = true;
      for (const run of held.splice(0)) run();
    },
  };
}

describe('a tunnel leg gets the direct cap, not the 4 s floor (Auto walks the tunnel, then the relay)', () => {
  test('a tunnel still handshaking after 4 s is waited for, and carries once it answers', async () => {
    let release = (): void => undefined;
    const r = await rig(
      { [TUNNEL_HOST]: { kind: 'carries', carrier: 'tunnel' }, [RELAY_HOST]: { kind: 'carries', carrier: 'relay' } },
      PUBLISHED,
      'auto',
      null,
      network => url => {
        const inner = network.openSocket(url);
        if (new URL(url).host !== TUNNEL_HOST) return inner;
        const gated = slow(inner);
        release = gated.release;
        return gated.socket;
      },
      noHistory,
    );
    const transport = await r.connect();
    if (transport === undefined) throw new Error('no transport');

    const pending = transport.request(request).then(
      answer => answer.status,
      () => 'failed' as const,
    );
    await pause();
    const armed = r.timers.pending.map(timer => timer.ms);
    r.timers.fireExactly(4_000);
    await pause();
    release();

    expect(armed).toContain(DIRECT_ACCEPT_CAP_MS);
    expect(armed).not.toContain(4_000);
    expect(await pending).toBe(200);
    expect(carriedOver(r.fx)).toEqual(['/v1/carriers tunnel']);
    expect(r.network.dialled.map(url => new URL(url).host)).toEqual([TUNNEL_HOST]);
    r.fx.layer.close();
  });

  test('a tunnel that stalls hands over to the relay at the head start, and the choice says the tunnel was slower', async () => {
    const r = await rig(
      { [TUNNEL_HOST]: { kind: 'silent' }, [RELAY_HOST]: { kind: 'carries', carrier: 'relay' } },
      PUBLISHED,
      'auto',
      null,
      undefined,
      noHistory,
    );
    const transport = await r.connect();
    if (transport === undefined) throw new Error('no transport');

    const pending = transport.request(request).then(answer => answer.status);
    await pause();
    r.timers.fireExactly(RACE_HEAD_START_MS);

    expect(await pending).toBe(200);
    expect(r.network.dialled.map(url => new URL(url).host)).toEqual([TUNNEL_HOST, RELAY_HOST]);
    expect(carriedOver(r.fx)).toEqual(['/v1/carriers relay']);
    const choice = r.router.choice(r.fx.daemonId);
    expect(choice).toMatchObject({ ok: true, method: { kind: 'relay' } });
    // Auto also names WebRTC, which this build never tried; the tunnel is the only carrier that was tried and passed over.
    const tried = choice?.ok === true ? choice.passedOver.filter(skip => skip.untried !== true) : [];
    expect(tried.map(skip => skip.method.kind)).toEqual(['tunnel']);
    expect(tried[0]).toMatchObject({ outraced: true });
    expect(tried[0]?.detail).toContain('answered first');
    r.fx.layer.close();
  });
});
