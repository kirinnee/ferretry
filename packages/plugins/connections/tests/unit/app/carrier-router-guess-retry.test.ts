/**
 * The one more chance a direct address gets at 15 s on a machine with no history and no relay
 * (`app/carriers/router.ts`), at its edges. The production path through the real kernel session layer, scripted network
 * and hand-fired timers:
 * - a leg whose hello completed and whose credential went out, but whose ACCEPTANCE missed the 4 s, ran out its own
 *   deadline: that is a guess, though the session keyed on it and so reports a lost connection, not a timeout;
 * - the busy-link budget (`4429`) of a leg is one budget across both of its deadlines.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { BrowserSocket } from '../../../app/adapters/browser-relay-dial.ts';
import { BUSY_RETRIES_MAX } from '../../../app/lib/keepalive-timing.ts';
import { MachineRttLog } from '../../../app/lib/machine-rtt.ts';
import { BrowserNetwork, driveNetworkByImmediates, type ScriptedHost } from '../../support/browser-network.ts';
import { carriedOver, rig } from '../../support/router-rig.ts';

const DIRECT = 'https://laptop.example.test';
const DIRECT_HOST = new URL(DIRECT).host;
const DIRECT_ONLY = [{ kind: 'direct', url: DIRECT }] as const;
const request = { method: 'GET', path: '/v1/carriers' } as const;
beforeAll(() => driveNetworkByImmediates(true));
afterAll(() => driveNetworkByImmediates(false));

/** Turns of the event loop (no clock) until `state()` has stayed the same for a while: whatever was in flight has landed. */
const QUIET_TURNS = 3_000;
const pause = async (state: () => string): Promise<void> => {
  let last = state();
  let still = 0;
  for (let turn = 0; turn < 200_000 && still < QUIET_TURNS; turn += 1) {
    await new Promise<void>(resolve => setImmediate(resolve));
    const now = state();
    still = now === last ? still + 1 : 0;
    last = now;
  }
};
const noHistory = () => ({ machineRtt: new MachineRttLog(null), random: () => 0 });

/** Frames the daemon sends before it accepts: the rendezvous `ready`, then the handshake's answer. */
const BEFORE_ACCEPTANCE = 2;

/** Every frame past the first `frames` is held back, so the daemon's acceptance of a credential already sent never lands. */
function holdAfter(inner: BrowserSocket, frames: number): BrowserSocket {
  let seen = 0;
  const socket: BrowserSocket = {
    binaryType: inner.binaryType,
    onopen: null,
    onclose: null,
    onerror: null,
    onmessage: null,
    send: data => inner.send(data),
    close: (code, reason) => inner.close(code, reason),
  };
  inner.onopen = () => socket.onopen?.();
  inner.onmessage = event => {
    seen += 1;
    if (seen <= frames) socket.onmessage?.(event);
  };
  inner.onclose = event => socket.onclose?.(event);
  return socket;
}

const outcome = (pending: Promise<{ readonly status: number }>): Promise<number | 'failed'> =>
  pending.then(
    answer => answer.status,
    () => 'failed' as const,
  );

describe('a leg whose credential was sent and whose acceptance missed 4 s ran out its own deadline', () => {
  test('no history, direct only: one more dial at 15 s, which is accepted', async () => {
    const hosts = { [DIRECT_HOST]: { kind: 'carries', carrier: 'direct' } } as const;
    const r = await rig(
      hosts,
      DIRECT_ONLY,
      'auto',
      null,
      network => {
        let dials = 0;
        return url => {
          dials += 1;
          const socket = network.openSocket(url);
          return dials === 1 ? holdAfter(socket, BEFORE_ACCEPTANCE) : socket;
        };
      },
      noHistory,
    );
    const transport = await r.connect();
    if (transport === undefined) throw new Error('no transport');

    const pending = outcome(transport.request(request));
    // Each step waits for the timer it is about to need, not for a time.
    const armed = async (ms: number): Promise<void> => {
      for (let turn = 0; turn < 200_000 && !r.timers.pending.some(timer => timer.ms === ms); turn += 1)
        await new Promise<void>(resolve => setImmediate(resolve));
    };
    await armed(4_000);
    expect(r.timers.pending.map(timer => timer.ms)).toContain(4_000);
    r.timers.fireExactly(4_000);
    await armed(15_000);
    expect(r.timers.pending.map(timer => timer.ms)).toContain(15_000);

    expect(await pending).toBe(200);
    expect(r.network.dialled).toHaveLength(2);
    expect(carriedOver(r.fx)).toEqual(['/v1/carriers direct']);
    r.fx.layer.close();
  });
});

describe('the busy-link budget of a leg is spent once across both of its deadlines', () => {
  /** Dial `n` (from 1) goes to the script `at(n)` names. */
  const sequence =
    (at: (dial: number) => ScriptedHost) =>
    (_network: BrowserNetwork, fx: ConstructorParameters<typeof BrowserNetwork>[0]) => {
      let dials = 0;
      return (url: string): BrowserSocket => {
        dials += 1;
        return new BrowserNetwork(fx, { [DIRECT_HOST]: at(dials) }).openSocket(url);
      };
    };

  test(`${String(BUSY_RETRIES_MAX)} full answers, a silent dial, then more full answers: 6 dials, not ${String(2 * BUSY_RETRIES_MAX + 2)}`, async () => {
    const full: ScriptedHost = { kind: 'absent', code: 4429, reason: 'full' };
    const dialled: number[] = [];
    const script = sequence(dial => {
      dialled.push(dial);
      return dial === BUSY_RETRIES_MAX + 1 ? { kind: 'silent' } : full;
    });
    const r = await rig({}, DIRECT_ONLY, 'auto', null, script, noHistory);
    const transport = await r.connect();
    if (transport === undefined) throw new Error('no transport');
    const pending = outcome(transport.request(request));
    const where = (): string => `${String(dialled.length)} ${r.timers.pending.map(timer => timer.ms).join()}`;
    let finished = false;
    void pending.then(() => {
      finished = true;
    });
    for (let step = 0; step < 40 && !finished; step += 1) {
      await pause(where);
      // A refusal's wait is a short timer; a leg's own deadline is fired only when the test says it passes.
      for (const wait of r.timers.pending.filter(timer => timer.ms < 4_000)) wait.run();
      r.timers.pending.splice(0, r.timers.pending.length, ...r.timers.pending.filter(timer => timer.ms >= 4_000));
      r.timers.fireExactly(4_000);
      r.timers.fireExactly(15_000);
    }
    expect(await pending).toBe('failed');
    // The first leg: 1 dial + 4 busy retries, the last of them silent; the one more chance is dialled, refused, and spent.
    expect(dialled).toEqual([1, 2, 3, 4, 5, 6]);
    r.fx.layer.close();
  });
});
