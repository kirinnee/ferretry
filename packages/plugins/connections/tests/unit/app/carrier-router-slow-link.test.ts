/**
 * How long the router gives a DIRECT leg to be accepted (`app/carriers/router.ts`, `app/lib/keepalive-timing.ts`): it
 * follows the last round trip measured to the machine, so a slow-but-alive link is not abandoned for the relay (or for
 * nothing, where the relay is off). The production path through the real kernel session layer, scripted network and
 * hand-fired timers, as in `carrier-router.test.ts`.
 */
import { describe, expect, test } from 'bun:test';
import type { BrowserSocket } from '../../../app/adapters/browser-relay-dial.ts';
import { RELAY_SESSION_DEADLINE_MS } from '../../../app/carriers/carrier-socket.ts';
import { DIRECT_ACCEPT_CAP_MS } from '../../../app/lib/keepalive-timing.ts';
import { MachineRttLog } from '../../../app/lib/machine-rtt.ts';
import { BrowserNetwork } from '../../support/browser-network.ts';
import { carriedOver, rig } from '../../support/router-rig.ts';

const DIRECT = 'https://laptop.example.test';
const RELAY = 'wss://relay.example';
const DIRECT_HOST = new URL(DIRECT).host;
const RELAY_HOST = new URL(RELAY).host;
const pause = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 15));
const DIRECT_ONLY = [{ kind: 'direct', url: DIRECT }] as const;
const DIRECT_AND_RELAY = [...DIRECT_ONLY, { kind: 'relay', url: RELAY }] as const;
const request = { method: 'GET', path: '/v1/carriers' } as const;

/** The daemon behind `inner` answers only once `release()` is called: a link whose handshake takes several slow round trips. */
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

const outcome = (pending: Promise<{ readonly status: number }>): Promise<number | 'failed'> =>
  pending.then(
    answer => answer.status,
    () => 'failed' as const,
  );

describe('a direct leg is given as long as the machine’s last round trip says it needs', () => {
  test('with a 1.6 s history the daemon still accepting at 8 s is accepted: the 4 s deadline is gone', async () => {
    let release = (): void => undefined;
    const r = await rig(
      { [DIRECT_HOST]: { kind: 'carries', carrier: 'direct' } },
      DIRECT_ONLY,
      'auto',
      null,
      network => url => {
        const gated = slow(network.openSocket(url));
        release = gated.release;
        return gated.socket;
      },
      fx => {
        const machineRtt = new MachineRttLog(null);
        machineRtt.record(fx.daemonId, 1_600);
        return { machineRtt };
      },
    );
    const transport = await r.connect();
    if (transport === undefined) throw new Error('no transport');

    const pending = outcome(transport.request(request));
    await pause();
    const armed = r.timers.pending.map(timer => timer.ms);
    // 4 s pass with the daemon still handshaking: nothing is armed for 4 s any more, so nothing ends the leg.
    r.timers.fireExactly(4_000);
    await pause();
    release();

    expect(armed).toContain(8_000);
    expect(armed).not.toContain(4_000);
    expect(await pending).toBe(200);
    expect(carriedOver(r.fx)).toEqual(['/v1/carriers direct']);
    r.fx.layer.close();
  });

  test('the deadline never passes 15 s, however slow the machine was measured', async () => {
    const r = await rig({ [DIRECT_HOST]: { kind: 'silent' } }, DIRECT_ONLY, 'auto', null, undefined, fx => {
      const machineRtt = new MachineRttLog(null);
      machineRtt.record(fx.daemonId, 40_000);
      return { machineRtt };
    });
    const transport = await r.connect();
    if (transport === undefined) throw new Error('no transport');
    const pending = outcome(transport.request(request));
    await pause();
    expect(r.timers.pending.map(timer => timer.ms)).toContain(DIRECT_ACCEPT_CAP_MS);
    r.timers.fireExactly(DIRECT_ACCEPT_CAP_MS);
    // The retry that a machine with no history gets is not given to one that has history.
    await pause();
    expect(await pending).toBe('failed');
    expect(r.network.dialled).toHaveLength(1);
    r.fx.layer.close();
  });
});

describe('a machine with no history, and no relay to fall back on, is tried a second time at 15 s', () => {
  /** The first dial hears nothing; every later one reaches the daemon. */
  const firstSilent = (network: BrowserNetwork, fx: ConstructorParameters<typeof BrowserNetwork>[0]) => {
    let dials = 0;
    const dead = new BrowserNetwork(fx, { [DIRECT_HOST]: { kind: 'silent' } });
    return (url: string): BrowserSocket => {
      dials += 1;
      return dials === 1 ? dead.openSocket(url) : network.openSocket(url);
    };
  };
  const noHistory = () => ({ machineRtt: new MachineRttLog(null) });

  test('4 s, then once more at 15 s, which succeeds', async () => {
    const hosts = { [DIRECT_HOST]: { kind: 'carries', carrier: 'direct' } } as const;
    const r = await rig(hosts, DIRECT_ONLY, 'auto', null, firstSilent, noHistory);
    const transport = await r.connect();
    if (transport === undefined) throw new Error('no transport');

    const pending = outcome(transport.request(request));
    await pause();
    expect(r.timers.pending.map(timer => timer.ms)).toContain(4_000);
    r.timers.fireExactly(4_000);
    await pause();
    expect(r.timers.pending.map(timer => timer.ms)).toContain(15_000);

    expect(await pending).toBe(200);
    expect(carriedOver(r.fx)).toEqual(['/v1/carriers direct']);
    r.fx.layer.close();
  });

  test('a relay that follows is never kept waiting for it: 4 s, then the relay', async () => {
    const hosts = { [DIRECT_HOST]: { kind: 'silent' }, [RELAY_HOST]: { kind: 'carries', carrier: 'relay' } } as const;
    const r = await rig(hosts, DIRECT_AND_RELAY, 'auto', null, undefined, noHistory);
    const transport = await r.connect();
    if (transport === undefined) throw new Error('no transport');

    const pending = outcome(transport.request(request));
    await pause();
    r.timers.fireExactly(4_000);

    expect(await pending).toBe(200);
    expect(r.network.dialled.map(url => new URL(url).host)).toEqual([DIRECT_HOST, RELAY_HOST]);
    expect(r.timers.pending.map(timer => timer.ms)).not.toContain(DIRECT_ACCEPT_CAP_MS);
    expect(r.timers.pending.map(timer => timer.ms)).toContain(RELAY_SESSION_DEADLINE_MS);
    r.fx.layer.close();
  });
});

describe('a round trip measured on another link is a guess too: profile B after a clean-link visit', () => {
  /** The first dial is still handshaking when its deadline runs out (B: 2 s RTT, 10% loss); every later one reaches the daemon. */
  const firstSilent = (network: BrowserNetwork, fx: ConstructorParameters<typeof BrowserNetwork>[0]) => {
    let dials = 0;
    const dead = new BrowserNetwork(fx, { [DIRECT_HOST]: { kind: 'silent' } });
    return (url: string): BrowserSocket => {
      dials += 1;
      return dials === 1 ? dead.openSocket(url) : network.openSocket(url);
    };
  };
  /** The page last measured this machine over a clean LAN: 5 ms, so the first dial is given the 4 s floor. */
  const cleanHistory = (fx: { readonly daemonId: string }) => {
    const machineRtt = new MachineRttLog(null);
    machineRtt.record(fx.daemonId, 5);
    return { machineRtt };
  };

  test('5 ms history, direct only: 4 s, then once more at 15 s, which succeeds', async () => {
    const hosts = { [DIRECT_HOST]: { kind: 'carries', carrier: 'direct' } } as const;
    const r = await rig(hosts, DIRECT_ONLY, 'auto', null, firstSilent, cleanHistory);
    const transport = await r.connect();
    if (transport === undefined) throw new Error('no transport');

    const pending = outcome(transport.request(request));
    await pause();
    expect(r.timers.pending.map(timer => timer.ms)).toContain(4_000);
    r.timers.fireExactly(4_000);
    await pause();
    expect(r.timers.pending.map(timer => timer.ms)).toContain(DIRECT_ACCEPT_CAP_MS);

    expect(await pending).toBe(200);
    expect(carriedOver(r.fx)).toEqual(['/v1/carriers direct']);
    r.fx.layer.close();
  });

  test('5 ms history with a relay after it: 4 s, then the relay, never a second direct dial', async () => {
    const hosts = { [DIRECT_HOST]: { kind: 'silent' }, [RELAY_HOST]: { kind: 'carries', carrier: 'relay' } } as const;
    const r = await rig(hosts, DIRECT_AND_RELAY, 'auto', null, undefined, cleanHistory);
    const transport = await r.connect();
    if (transport === undefined) throw new Error('no transport');

    const pending = outcome(transport.request(request));
    await pause();
    r.timers.fireExactly(4_000);

    expect(await pending).toBe(200);
    expect(r.network.dialled.map(url => new URL(url).host)).toEqual([DIRECT_HOST, RELAY_HOST]);
    expect(r.timers.pending.map(timer => timer.ms)).not.toContain(DIRECT_ACCEPT_CAP_MS);
    r.fx.layer.close();
  });
});

describe('a session that had to handshake slowly tells the machine, so the next session is not given the 4 s floor', () => {
  /** A clock the test moves by hand: the router reads it as both clocks. */
  const handClock = () => {
    let at = 0;
    return {
      now: () => at,
      set: (ms: number): void => {
        at = ms;
      },
    };
  };

  test('5 ms remembered, accepted 6 s after its dial: the machine now remembers 6 s, so the next direct dial gets 15 s', async () => {
    const clock = handClock();
    let release = (): void => undefined;
    let machineRtt: MachineRttLog | undefined;
    const r = await rig(
      { [DIRECT_HOST]: { kind: 'carries', carrier: 'direct' } },
      DIRECT_ONLY,
      'auto',
      null,
      network => url => {
        const gated = slow(network.openSocket(url));
        release = gated.release;
        return gated.socket;
      },
      fx => {
        machineRtt = new MachineRttLog(null);
        machineRtt.record(fx.daemonId, 5);
        // The hand timers fire nothing by themselves, so the 4 s floor never closes this leg: only the handshake is measured.
        return { machineRtt, now: clock.now, monotonic: clock.now };
      },
    );
    const transport = await r.connect();
    if (transport === undefined) throw new Error('no transport');

    const pending = outcome(transport.request(request));
    await pause();
    clock.set(6_000);
    release();

    expect(await pending).toBe(200);
    expect(machineRtt?.last(r.fx.daemonId)).toBe(6_000);
    r.fx.layer.close();
  });

  test('a handshake quicker than the remembered round trip leaves it alone: only a pong lowers it', async () => {
    const clock = handClock();
    let machineRtt: MachineRttLog | undefined;
    const r = await rig(
      { [DIRECT_HOST]: { kind: 'carries', carrier: 'direct' } },
      DIRECT_ONLY,
      'auto',
      null,
      undefined,
      fx => {
        machineRtt = new MachineRttLog(null);
        machineRtt.record(fx.daemonId, 2_000);
        return { machineRtt, now: clock.now, monotonic: clock.now };
      },
    );
    const transport = await r.connect();
    if (transport === undefined) throw new Error('no transport');
    expect(await outcome(transport.request(request))).toBe(200);
    expect(machineRtt?.last(r.fx.daemonId)).toBe(2_000);
    r.fx.layer.close();
  });
});
