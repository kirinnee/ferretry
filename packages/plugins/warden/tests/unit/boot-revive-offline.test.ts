import { expect, test } from 'bun:test';
import type { StatePort } from '@ferretry/kernel/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { StateBootRecovery } from '../../daemon/adapters/boot-recovery.ts';
import { BootRevive } from '../../daemon/lib/boot-revive.ts';
import { WARDEN_BOOT_RECOVERY, type BootRecoveryRow } from '../../contract/boot-recovery.ts';
import { WardenReviveService, type WardenRevivePorts } from '../../daemon/lib/revive-service.ts';
import { DEFAULT_WARDEN_CONFIG } from '../../daemon/lib/protocol.ts';
import { EMPTY_REVIVE_STATE, type ReviveState, type ReviveSubject } from '../../daemon/lib/revive.ts';
import type { LeadRequest } from '../../daemon/lib/lead-teller.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { fakeKernel } from '../support/kernel.ts';

const NOW = Date.parse('2026-12-20T01:00:00.000Z');
const at = (delta = 0) => new Date(NOW + delta).toISOString();
const config = { ...DEFAULT_WARDEN_CONFIG, enabled: true };
const view = (id: string, status = 'failed'): WardenSessionView =>
  ({
    config: { id, mode: 'auto', agent: 'work' },
    state: { status, finishedAt: at(-60_000) },
    hasLiveMonitor: false,
  }) as WardenSessionView;

async function world(ids = ['a']) {
  const fake = fakeKernel({ start: at() });
  const state = fake.kernel.state;
  const current = new Map(ids.map(id => [id, view(id)]));
  const notices: string[] = [];
  const sends = new Map<string, LeadRequest>();
  const starts: string[] = [];
  const journal: string[] = [];
  let memory: ReviveState = EMPTY_REVIVE_STATE;
  const ports: WardenRevivePorts = {
    recovery: new StateBootRecovery(state, fake.clock),
    current: async id => current.get(id) ?? 'gone',
    events: {
      read: async () => [{ type: 'session.exited', time: at(-60_000), data: { status: 'failed', pane: 'gone' } }],
      emit: async () => {},
    },
    boot: {
      bootId: async () => 'boot-2',
      causes: async () => ({ kind: 'read', causes: [{ act: 'start', bootId: 'boot-1', at: at(-120_000) }] }),
    },
    autoResume: async () => true,
    spendHeld: async () => undefined,
    ownerHold: async () => undefined,
    tmuxReady: async () => true,
    sleep: async () => {},
    notifyOwner: async () => {},
    recoveryFault: async () => {
      notices.push('ledger');
    },
    journal: {
      record: type => {
        journal.push(type);
      },
    },
    lead: async request => {
      sends.set(request.causeKey, request);
      return 'pending';
    },
    resume: async id => {
      starts.push(id);
      current.set(id, view(id, 'running'));
      return { ok: true };
    },
  };
  const seed = async (id: string) => {
    const ledger = ports.recovery as StateBootRecovery;
    expect(
      (
        await ledger.take(
          { ask: 'runtime', ferret: ferretId(id), harness: 'claude-code', runtime: 'work' },
          true,
          at(),
          'boot-2',
        )
      ).allow,
    ).toBe(false);
  };
  for (const id of ids) await seed(id);
  const mount = () => new WardenReviveService(ports);
  const run = async (service = mount(), fleet = [...current.values()], nowMs = NOW, policy = config) =>
    await service.run({ fleet, config: policy, revive: memory, nowMs }, async next => {
      memory = next;
    });
  const remount = (port: StatePort = state) => {
    Object.assign(ports, { recovery: new StateBootRecovery(port, fake.clock) });
    return mount();
  };
  return {
    ...fake,
    state,
    ports,
    current,
    sends,
    starts,
    notices,
    journal,
    seed,
    run,
    remount,
    mount,
    memory: () => memory,
    setMemory: (next: ReviveState) => {
      memory = next;
    },
    rows: async () => {
      const read = await state.read(WARDEN_BOOT_RECOVERY);
      if (!read.ok) throw new Error('test ledger is damaged');
      return read.value?.owed ?? [];
    },
  };
}

test('BOOT: a revive refused at the call because the link went is tried again online', async () => {
  const w = await world();
  const real = w.ports.resume;
  let down = true;
  let asked = 0;
  (w.ports as { resume: WardenRevivePorts['resume'] }).resume = async (...a) => {
    asked += 1;
    return down ? { ok: false, reason: 'the internet is down', offline: true } : await real(...a);
  };
  await w.run();
  down = false;
  for (let i = 1; i <= 3; i++) await w.run(w.mount(), [...w.current.values()], NOW + i * 60_000);
  expect(w.starts).toEqual(['a']);
});
