/**
 * The one more chance a direct address gets on a machine with no history and no relay (`app/carriers/router.ts`): it is
 * for a leg that RAN OUT ITS OWN DEADLINE, a guess. A leg the daemon or its link refused with a code (`4429` full,
 * `4403` unpaired) was answered; dialling it again with a fresh budget only multiplies what the refusal bounded.
 * The production path through the real kernel session layer, scripted network and hand-fired timers.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { BUSY_RETRIES_MAX } from '../../../app/lib/keepalive-timing.ts';
import { MachineRttLog } from '../../../app/lib/machine-rtt.ts';
import { rig } from '../../support/router-rig.ts';
import { driveNetworkByImmediates, type ScriptedHost } from '../../support/browser-network.ts';

const DIRECT = 'https://laptop.example.test';
const DIRECT_HOST = new URL(DIRECT).host;
const DIRECT_ONLY = [{ kind: 'direct', url: DIRECT }] as const;
beforeAll(() => driveNetworkByImmediates(true));
afterAll(() => driveNetworkByImmediates(false));

const request = { method: 'GET', path: '/v1/carriers' } as const;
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
/** A machine with no history, and a jitter of 0 so no busy wait is ever as long as a leg's own deadline. */
const noHistory = () => ({ machineRtt: new MachineRttLog(null), random: () => 0 });

/** Dials the one direct address under `script` until the walk gives up, running every wait a refusal arms; the dial count. */
async function dialsUnder(script: ScriptedHost, deadlines: readonly number[] = []): Promise<number> {
  const r = await rig({ [DIRECT_HOST]: script }, DIRECT_ONLY, 'auto', null, undefined, noHistory);
  const transport = await r.connect();
  if (transport === undefined) throw new Error('no transport');
  const outcome = transport.request(request).then(
    () => 'answered' as const,
    () => 'failed' as const,
  );
  const where = (): string => `${String(r.network.dialled.length)} ${r.timers.pending.map(timer => timer.ms).join()}`;
  let finished = false;
  void outcome.then(() => {
    finished = true;
  });
  for (let step = 0; step < 40 && !finished; step += 1) {
    await pause(where);
    // A refusal's wait is a short timer; a leg's own deadline is fired only when the test says it passes.
    for (const wait of r.timers.pending.filter(timer => timer.ms < 4_000)) wait.run();
    r.timers.pending.splice(0, r.timers.pending.length, ...r.timers.pending.filter(timer => timer.ms >= 4_000));
    for (const ms of deadlines) r.timers.fireExactly(ms);
  }
  expect(await outcome).toBe('failed');
  const dialled = r.network.dialled.length;
  r.fx.layer.close();
  return dialled;
}

describe('a refusal is answered once, not asked again with a fresh budget', () => {
  test('a link that stays full is dialled 1 + BUSY_RETRIES_MAX times, never replayed at 15 s', async () => {
    expect(await dialsUnder({ kind: 'absent', code: 4429, reason: 'full' })).toBe(1 + BUSY_RETRIES_MAX);
  });

  test('a refusal of 4403 is dialled once', async () => {
    expect(await dialsUnder({ kind: 'absent', code: 4403, reason: 'not paired' })).toBe(1);
  });

  test('a leg that ran out its own 4 s deadline still gets its one 15 s retry, and no more', async () => {
    expect(await dialsUnder({ kind: 'silent' }, [4_000, 15_000])).toBe(2);
  });
});
