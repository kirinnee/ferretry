import { it, expect } from 'bun:test';
import { WardenAutoMoveService } from '../../daemon/lib/auto-move-service.ts';
import { WardenLeadTeller } from '../../daemon/lib/lead-teller.ts';
import { StateLeadTold, StateAutoMoveLedger } from '../../daemon/adapters/state-store.ts';
import { maskedRedactor } from '../../daemon/lib/masked-redactor.ts';
import { DEFAULT_WARDEN_CONFIG, type WardenConfig } from '../../daemon/lib/protocol.ts';
import { credential, facts, runtime, tool } from '../support/pack.ts';
import { fakeKernel } from '../support/kernel.ts';
import { session } from '../unit/sweep-harness.ts';

it('hands a sticky refused move to the next lead once without attempting the move again, across a teller restart', async () => {
  const k = fakeKernel({ start: '2026-12-18T18:00:00Z' });
  const child = {
    ...session({ id: 'child', status: 'rate_limited', mode: 'auto' }),
    config: {
      ...session({ id: 'child' }).config,
      parent: 'boss',
      mode: 'auto' as const,
      agent: 'claude-a-wrapper',
      harness: 'claude' as const,
      model: 'exact-model',
    },
  };
  let fleet = [
    child,
    {
      ...session({ id: 'boss', mode: 'auto' }),
      config: { ...session({ id: 'boss', mode: 'auto' }).config, parent: 'top' },
    },
    session({ id: 'top', mode: 'auto' }),
  ];
  const messages: { lead: string; text: string; sendId?: string }[] = [];
  const memory = new StateLeadTold(k.kernel.state);
  const ports = {
    fleet: async () => fleet,
    nudge: async (lead: string, text: string, sendId?: string) => {
      messages.push({ lead, text, sendId });
    },
    mask: async (text: string) => await maskedRedactor(k.kernel.redaction).batch(async scrub => await scrub.text(text)),
    noteOwner: async () => 'created' as const,
    memory,
    journal: { record: () => undefined },
    nowMs: () => k.clock.nowMs(),
  };
  const teller = new WardenLeadTeller(ports);
  let attempts = 0;
  const mover = new WardenAutoMoveService({
    facts: async () =>
      facts({
        now: '2026-12-18T18:00:00Z',
        runtimes: [runtime('claude-a'), runtime('claude-b')],
        credentials: ['claude-a-login', 'claude-b-login'].map(id =>
          credential(id, { allowAutoMove: true, usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
        ),
        tools: [tool('claude', true)],
      }),
    ownerHold: async () => undefined,
    blockingJobs: async () => [],
    stopJobs: async () => ({ stopped: [], survivors: [] }),
    move: async () => {
      attempts++;
      throw new Error('the move preflight refused');
    },
    resume: async () => undefined,
    launchOf: async () => ({ model: 'exact-model' }),
    agentOf: async () => 'claude-a-wrapper',
    propose: async () => 'raised',
    approvals: async () => ({ open: 0, rejected: false }),
    notifyOwner: async () => undefined,
    emit: async () => undefined,
    journal: { record: () => undefined },
    ledger: new StateAutoMoveLedger(k.kernel.state),
    lead: async request => await teller.tell(request),
  });
  const config: WardenConfig = {
    ...DEFAULT_WARDEN_CONFIG,
    autoMove: { ...DEFAULT_WARDEN_CONFIG.autoMove, enabled: true, when: ['rate_limited'] },
  };
  await mover.run({ config, fleet, nowMs: k.clock.nowMs() });
  await teller.reconcile();
  expect(messages.map(m => m.lead)).toEqual(['boss']);
  const boss = fleet[1];
  const top = fleet[2];
  if (boss === undefined || top === undefined) throw new Error('missing fixture leads');
  fleet = [child, { ...boss, state: { ...boss.state, status: 'completed' } }, top];
  const restarted = new WardenLeadTeller(ports);
  for (let n = 0; n < 2; n++) {
    await restarted.reconcile();
    await mover.run({ config, fleet, nowMs: k.clock.nowMs() });
  }
  expect(attempts).toBe(1);
  expect(messages.map(m => m.lead)).toEqual(['boss', 'top']);
  expect(messages[1]?.text).toContain('the move preflight refused');
});
