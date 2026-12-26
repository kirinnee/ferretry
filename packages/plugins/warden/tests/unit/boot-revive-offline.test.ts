import { expect, test } from 'bun:test';
import type { StatePort } from '@ferretry/kernel/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { StateBootRecovery } from '../../daemon/adapters/boot-recovery.ts';
import { WARDEN_BOOT_RECOVERY } from '../../contract/boot-recovery.ts';
import { WardenReviveService, type WardenRevivePorts } from '../../daemon/lib/revive-service.ts';
import { DEFAULT_WARDEN_CONFIG } from '../../daemon/lib/protocol.ts';
import { EMPTY_REVIVE_STATE, type ReviveState } from '../../daemon/lib/revive.ts';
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

type Holds = Pick<WardenRevivePorts, 'startsHeld' | 'startsOffline' | 'startsCpuOnly' | 'startsHeldWhy'>;

/** Looks every minute while the machine holds starts; returns what was said (one word per death) and what was written down. */
async function heldLooks(holds: Holds, looks = 4) {
  const w = await world();
  Object.assign(w.ports, holds);
  const service = w.mount();
  const rows: string[] = [];
  for (let i = 0; i < looks; i++) {
    const result = await w.run(service, [...w.current.values()], NOW + i * 60_000);
    rows.push(...result.actions.map(action => action.detail ?? ''));
  }
  const words = [...w.sends.entries()].filter(([key]) => key.endsWith('|busy')).map(([, request]) => request);
  return { w, words, rows };
}

test('BOOT: a ferret that waits after a restart because the internet is down is told once, in words that fit a restart', async () => {
  const { w, words, rows } = await heldLooks({
    startsHeld: () => true,
    startsOffline: () => true,
    startsHeldWhy: () => 'the internet is down',
  });
  expect(words).toHaveLength(1);
  expect(JSON.stringify(words[0]?.cause)).toContain('internet_down');
  expect(words[0]?.ownerFallback).toBe(false);
  expect(rows.filter(row => row.includes('waits because'))).toHaveLength(1);
  expect(rows.join('\n')).toContain('Ended when the computer restarted at');
  expect(rows.join('\n')).not.toContain('Crashed');
  expect(w.starts).toEqual([]);
});

test('BOOT: a ferret that waits after a restart because the computer is busy is told once', async () => {
  const { words, rows } = await heldLooks({ startsHeld: () => true, startsHeldWhy: () => 'machine load holds starts' });
  expect(words).toHaveLength(1);
  expect(JSON.stringify(words[0]?.cause)).toContain('machine_busy');
  expect(rows.join('\n')).toContain('waits because the computer is busy');
});

test('BOOT: a hold by the processor alone lets a restart revive through, so "busy" is never said', async () => {
  const { w, words } = await heldLooks({ startsHeld: () => true, startsCpuOnly: () => true });
  expect(words).toHaveLength(0);
  expect(w.starts).toEqual(['a']);
});

test('BOOT: when the Auto-resume switch cannot be read the owed ferret is told once, nothing starts, and it goes on when it can', async () => {
  const w = await world();
  let readable = false;
  (w.ports as { autoResume: WardenRevivePorts['autoResume'] }).autoResume = async () => {
    if (!readable) throw new Error('the switch could not be read');
    return true;
  };
  const service = w.mount();
  for (let i = 0; i < 3; i++) await w.run(service, [...w.current.values()], NOW + i * 60_000);
  const said = [...w.sends.entries()].filter(([key]) => key.endsWith('@switch-unreadable'));
  expect(said).toHaveLength(1);
  expect(JSON.stringify(said[0]?.[1].cause)).toContain('Auto-resume switch could not be read');
  expect(said[0]?.[1].ownerFallback).toBe(false);
  expect(w.starts).toEqual([]);
  expect((await w.rows()).map(row => row.phase)).toEqual(['owed']);
  readable = true;
  await w.run(service, [...w.current.values()], NOW + 4 * 60_000);
  expect(w.starts).toEqual(['a']);
});

test('BOOT: a switch that is read as off tells nobody that it could not be read', async () => {
  const w = await world();
  (w.ports as { autoResume: WardenRevivePorts['autoResume'] }).autoResume = async () => false;
  await w.run();
  expect([...w.sends.keys()].filter(key => key.endsWith('@switch-unreadable'))).toEqual([]);
  expect(await w.rows()).toEqual([]);
});
