import { WardenLivenessMonitor } from '../../daemon/lib/liveness-monitor.ts';
import { describe, expect, test, spyOn } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { WARDEN_STATE } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { wardenAsks } from '../support/asks.ts';
import { waitForTurns as waitFor } from '../support/wait-for.ts';

/**
 * A harness hook's report (`ferret.signal`) brings the next sweep forward, the way a turn ending does: after the
 * debounce, never at once, and only for the triggers the owner left on (`events` in warden.yaml). The hook is taken
 * from the REAL built half and called as the host would.
 */

type Hook = (payload: { ferret: string; kind: string; at: string }) => void;

async function world(config?: unknown) {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1'), name: 'builder' });
  const { asks } = wardenAsks();
  const clock = fixedClock('2026-11-07T12:00:00.000Z');
  const built: { hook?: Hook } = {};
  const implementation = {
    ...daemon,
    build: (ctx: Parameters<NonNullable<typeof daemon.build>>[0]) => {
      const half = daemon.build?.(ctx);
      built.hook = half?.hooks?.['ferret.signal'] as Hook | undefined;
      return half as NonNullable<typeof half>;
    },
  } as typeof daemon;
  const host = await testHost({
    plugins: [implementation],
    fakes: { ferrets, asks, conversation: fakeConversation() },
    uses: { runtimes: fakeRuntimes() },
    clock,
  });
  if (config !== undefined) host.setConfig('warden.yaml', config);
  const swept = (): string | undefined => {
    const raw = host.state('warden').raw(WARDEN_STATE);
    return raw === undefined ? undefined : (JSON.parse(raw) as { lastSweepAt?: string }).lastSweepAt;
  };
  await host.runJob('warden-arm');
  await waitFor(() => swept() !== undefined, 'the boot sweep');
  const signal = (kind: string) => built.hook?.({ ferret: 'f1', kind, at: '2026-11-07T12:00:00.000Z' });
  /** Waits out the debounce and says whether a sweep followed the report. */
  const sweptAfter = async (kind: string): Promise<boolean> => {
    const before = swept();
    signal(kind);
    // The report reads the owner's settings before it schedules the debounce: let that finish, then wait the debounce out.
    await new Promise(resolve => setImmediate(resolve));
    await clock.advance(6_000);
    for (let look = 0; look < 4000 && swept() === before; look += 1)
      await new Promise(resolve => setImmediate(resolve));
    return swept() !== before;
  };
  return { signal, sweptAfter, hooked: () => built.hook !== undefined };
}

describe('a harness hook report brings a sweep forward', () => {
  test('the Warden takes the hook, and a turn-done report is followed by a sweep', async () => {
    const { hooked, sweptAfter } = await world();

    expect(hooked()).toBe(true);
    expect(await sweptAfter('turn-done')).toBe(true);
  });

  test.each(['waiting-permission', 'waiting-idle', 'compaction-start', 'compaction-done'])(
    'a %s report is followed by a sweep',
    async kind => {
      const { sweptAfter } = await world();

      expect(await sweptAfter(kind)).toBe(true);
    },
  );

  test('a report the owner turned off (events.turnEnd: false) starts nothing, and a kind of another trigger still does', async () => {
    const { sweptAfter } = await world({ events: { turnEnd: false } });

    expect(await sweptAfter('turn-done')).toBe(false);
    expect(await sweptAfter('compaction-done')).toBe(false);
    expect(await sweptAfter('waiting-permission')).toBe(true);
  });

  test('a Warden the owner turned off starts nothing', async () => {
    const { sweptAfter } = await world({ enabled: false });

    expect(await sweptAfter('turn-done')).toBe(false);
  });
});

test('the daemon hook distinguishes compaction-start from compaction-done', async () => {
  const { signal } = await world();
  const observed = spyOn(WardenLivenessMonitor.prototype, 'compacted');
  try {
    signal('compaction-start');
    signal('compaction-done');
    expect(observed.mock.calls).toEqual([
      ['f1', 'start'],
      ['f1', 'done'],
    ]);
  } finally {
    observed.mockRestore();
  }
});
