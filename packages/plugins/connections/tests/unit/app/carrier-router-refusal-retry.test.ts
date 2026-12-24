/**
 * The one more chance a direct address gets on a machine with no history and no relay (`app/carriers/router.ts`): it is
 * for a leg that RAN OUT ITS OWN DEADLINE, a guess. A leg the daemon or its link refused with a code (`4429` full,
 * `4403` unpaired) was answered; dialling it again with a fresh budget only multiplies what the refusal bounded.
 * The production path through the real kernel session layer, scripted network and hand-fired timers.
 */
import { describe, expect, test } from 'bun:test';
import { BUSY_RETRIES_MAX } from '../../../app/lib/keepalive-timing.ts';
import { MachineRttLog } from '../../../app/lib/machine-rtt.ts';
import { rig } from '../../support/router-rig.ts';
import type { ScriptedHost } from '../../support/browser-network.ts';

const DIRECT = 'https://laptop.example.test';
const DIRECT_HOST = new URL(DIRECT).host;
const DIRECT_ONLY = [{ kind: 'direct', url: DIRECT }] as const;
const request = { method: 'GET', path: '/v1/carriers' } as const;
/** Lets every promise chain in flight run on (15 ms: the real handshake crypto needs it on a busy machine). */
const pause = async (): Promise<void> => {
  await new Promise<void>(resolve => setTimeout(resolve, 15));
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
  for (let step = 0; step < 40; step += 1) {
    await pause();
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

const NO_MACHINE = { code: 4404, reason: 'no daemon holds this rendezvous' };

/** What a request is told when the relay refuses it with `reason` and the leg after it ends with `then`. */
async function toldUnder(
  reason: string,
  then = NO_MACHINE,
): Promise<{ readonly code?: number; readonly message: string }> {
  const [full, empty] = ['wss://full.example.test', 'wss://empty.example.test'] as const;
  const r = await rig(
    {
      [new URL(full).host]: { kind: 'absent', code: 4429, reason },
      [new URL(empty).host]: { kind: 'absent', ...then },
    },
    [
      { kind: 'relay', url: full },
      { kind: 'relay', url: empty },
    ],
    'relay',
    null,
    undefined,
    noHistory,
  );
  const transport = await r.connect();
  if (transport === undefined) throw new Error('no transport');
  let told: { code?: number; message: string } | undefined;
  transport.request(request).catch((error: { code?: number; message: string }) => (told = error));
  for (let step = 0; step < 40 && told === undefined; step += 1) {
    await pause();
    for (const wait of r.timers.pending.splice(0).filter(timer => timer.ms < 4_000)) wait.run();
  }
  r.fx.layer.close();
  if (told === undefined) throw new Error('the request was never answered');
  return { code: told.code, message: told.message };
}

describe('a request that found every place taken', () => {
  test('says so, though a later carrier failed with its own code', async () => {
    const told = await toldUnder('session limit reached');
    expect(told.message).toContain('session limit reached (4429)');
    expect(told.code).toBe(4429);
  });

  test('a later leg that answered keeps its own word: this app is too old', async () => {
    const told = await toldUnder('session limit reached', { code: 4426, reason: 'update this app' });
    expect(told.code).toBe(4426);
  });

  test('a relay that only counted too many dials is one failure among the others', async () => {
    expect((await toldUnder('too many connections')).code).toBe(4404);
  });
});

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
