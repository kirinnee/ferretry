import { expect, test } from 'bun:test';
import feature from '../../daemon/features/020-lead-teller.feature.ts';
import { Connectivity } from '../../daemon/lib/connectivity.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';
import { session } from './sweep-harness.ts';

const view = (id: string, parent?: string) => {
  const base = session({ id, status: 'running', mode: 'auto' });
  return { ...base, config: { ...base.config, agent: 'a', ...(parent ? { parent } : {}) } };
};

for (const mode of ['timeouts', 'cache-expires'] as const)
  test(`warden switched off while the gate inside nudge tests the network (${mode})`, async () => {
    let on = true;
    let now = Date.parse('2026-12-22T09:00:00Z');
    let probesAfterOnRead = 0;
    let onReads = 0;
    const sentWhile: boolean[] = [];
    const net = new Connectivity({
      hosts: ['a', 'b'],
      probe: async (_h, signal) => {
        // Reads: 1 = plan, 2 = the "last step" re-check. The owner switches Warden off during the test that follows it.
        if (onReads >= 2) {
          probesAfterOnRead++;
          on = false;
        }
        if (mode === 'cache-expires') return 'answered';
        return await new Promise(r => signal.addEventListener('abort', () => r('unclear')));
      },
      nowMs: () => now,
      after: (_ms, action) => {
        const t = setTimeout(action, 5);
        return () => clearTimeout(t);
      },
      store: { read: async () => [], update: async c => c([]) },
      journal: () => undefined,
      armed: () => true,
    });
    const late: any = { outage: { offlineNow: () => net.offlineNow(), offlineKnown: () => net.offlineKnown() } };
    const { kernel } = fakeKernel({ config: wardenConfig() });
    feature.register({
      host: { accounts: () => ({ ownerHold: () => false }) },
      kernel,
      conversation: {
        send: async () => {
          sentWhile.push(on);
          return { ok: true, value: { fate: 'delivered' } };
        },
      },
      asks: { find: async () => ({ rows: [] }) },
      nowMs: () => now,
      agenda: { noticeOutcome: async () => ({ write: 'created' }) },
      fleetNow: async () => [view('child', 'boss'), view('boss')],
      late,
      currentConfig: async () => {
        onReads++;
        if (mode === 'cache-expires' && onReads === 2) now += 30_000;
        return { enabled: on };
      },
    } as any);
    await late.leadTeller.tell({
      sessionId: 'child',
      cause: { kind: 'stop_unfinished', why: { code: 'failed', reason: 'x' } },
      causeKey: 'child@s',
    });
    await late.leadTeller.reconcile();
    expect(sentWhile).not.toContain(false);
  });

test('the lead nudge reads the link synchronously, right before the send, with no awaiting gate after the Warden-on check', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../../daemon/features/020-lead-teller.feature.ts', import.meta.url), 'utf8');
  const at = source.indexOf('conversation.send(');
  expect(at).toBeGreaterThan(0);
  const before = source.slice(Math.max(0, at - 400), at);
  expect(before).toContain('late.outage?.offlineKnown() === true) throw new OfflineRefusedError()');
  expect(before).not.toContain('gated(');
});
