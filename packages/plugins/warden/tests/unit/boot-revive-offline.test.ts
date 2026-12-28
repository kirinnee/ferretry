import { expect, test } from 'bun:test';
import type { StatePort } from '@ferretry/kernel/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { StateBootRecovery } from '../../daemon/adapters/boot-recovery.ts';
import { WARDEN_BOOT_RECOVERY } from '../../contract/boot-recovery.ts';
import { WardenReviveService, type WardenRevivePorts } from '../../daemon/lib/revive-service.ts';
import {
  WardenLeadTeller,
  type LeadRequest,
  type LeadToldMemory,
  type WardenLeadTellerPorts,
} from '../../daemon/lib/lead-teller.ts';
import { diedNeedsDecision } from '../../daemon/lib/stop-acts.ts';
import { session } from './sweep-harness.ts';
import { DEFAULT_WARDEN_CONFIG } from '../../daemon/lib/protocol.ts';
import { EMPTY_REVIVE_STATE, type ReviveState } from '../../daemon/lib/revive.ts';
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
  expect(words[0]?.leadOnly).toBe(true);
  expect(diedNeedsDecision(words[0]!)).toBe(false);
  expect(rows.filter(row => row.includes('waits because'))).toHaveLength(1);
  expect(rows.join('\n')).toContain('Ended when the computer restarted at');
  expect(rows.join('\n')).not.toContain('Crashed');
  expect(w.starts).toEqual([]);
});

test('BOOT: a ferret that waits after a restart because the computer is busy is told once', async () => {
  const { words, rows } = await heldLooks({ startsHeld: () => true, startsHeldWhy: () => 'machine load holds starts' });
  expect(words).toHaveLength(1);
  expect(JSON.stringify(words[0]?.cause)).toContain('machine_busy');
  expect(words[0]?.leadOnly).toBe(true);
  expect(diedNeedsDecision(words[0]!)).toBe(false);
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
  expect(said[0]?.[1].leadOnly).toBe(true);
  expect(diedNeedsDecision(said[0]![1])).toBe(false);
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

/** The REAL lead teller behind the lead port: what reached a lead, and what reached the owner's list. */
function realTeller(w: Awaited<ReturnType<typeof world>>, fleet: () => readonly WardenSessionView[]) {
  const nudges: string[] = [];
  const notes: string[] = [];
  let stored: unknown;
  const ports: WardenLeadTellerPorts = {
    mask: async text => text,
    fleet: async () => fleet(),
    nudge: async lead => {
      nudges.push(lead);
    },
    noteOwner: async notice => {
      notes.push(notice.sessionId);
      return 'created';
    },
    memory: {
      read: async () => stored,
      write: async (memory: LeadToldMemory) => {
        stored = memory;
      },
    },
    journal: { record: () => {} },
    nowMs: () => NOW,
  };
  const teller = new WardenLeadTeller(ports);
  (w.ports as { lead: WardenRevivePorts['lead'] }).lead = async request => {
    const outcome = await teller.tell(request);
    if (outcome === 'pending') await teller.reconcile();
    return outcome;
  };
  return { nudges, notes };
}

/** What the teller sees: each ferret as a failed child, with or without a live lead. */
const tellerFleet = (ids: readonly string[], lead?: string): readonly WardenSessionView[] => [
  ...ids.map(id => {
    const base = session({ id, status: 'failed', mode: 'auto' });
    return { ...base, config: { ...base.config, agent: 'a', ...(lead === undefined ? {} : { parent: lead }) } };
  }),
  ...(lead === undefined ? [] : [session({ id: lead, status: 'running', mode: 'auto' })]),
];

const HOLDS: Record<string, Holds> = {
  'the internet is down': {
    startsHeld: () => true,
    startsOffline: () => true,
    startsHeldWhy: () => 'the internet is down',
  },
  'the computer is busy': { startsHeld: () => true, startsHeldWhy: () => 'machine load holds starts' },
};

for (const [name, holds] of Object.entries(HOLDS))
  test(`BOOT, real lead teller: two ferrets with no lead after a restart, held because ${name}, give the owner nothing`, async () => {
    const w = await world(['a', 'b']);
    Object.assign(w.ports, holds);
    const told = realTeller(w, () => tellerFleet(['a', 'b']));
    const service = w.mount();
    const rows: string[] = [];
    for (let i = 0; i < 4; i++) {
      const result = await w.run(service, [...w.current.values()], NOW + i * 60_000);
      rows.push(...result.actions.map(action => action.detail ?? ''));
    }
    expect(told.notes).toEqual([]);
    expect(told.nudges).toEqual([]);
    expect(rows.filter(row => row.includes('waits because'))).toHaveLength(2);
    expect(w.starts).toEqual([]);
  });

test('BOOT, real lead teller: a ferret with a live lead is told once while the computer is busy', async () => {
  const w = await world();
  Object.assign(w.ports, HOLDS['the computer is busy']);
  const told = realTeller(w, () => tellerFleet(['a'], 'boss'));
  const service = w.mount();
  for (let i = 0; i < 5; i++) await w.run(service, [...w.current.values()], NOW + i * 60_000);
  expect(told.nudges).toEqual(['boss']);
  expect(told.notes).toEqual([]);
});

test('BOOT, real lead teller: two ferrets with no lead and an unreadable switch give the owner nothing, and the rows say it', async () => {
  const w = await world(['a', 'b']);
  (w.ports as { autoResume: WardenRevivePorts['autoResume'] }).autoResume = async () => {
    throw new Error('the switch could not be read');
  };
  const told = realTeller(w, () => tellerFleet(['a', 'b']));
  const service = w.mount();
  const rows: string[] = [];
  for (let i = 0; i < 3; i++) {
    const result = await w.run(service, [...w.current.values()], NOW + i * 60_000);
    rows.push(...result.actions.map(action => action.detail ?? ''));
  }
  expect(told.notes).toEqual([]);
  expect(told.nudges).toEqual([]);
  expect(rows.filter(row => row.includes('switch could not be read'))).toHaveLength(2);
  expect(w.starts).toEqual([]);
});

test('BOOT, real lead teller: a ferret with a live lead hears an unreadable switch once', async () => {
  const w = await world();
  (w.ports as { autoResume: WardenRevivePorts['autoResume'] }).autoResume = async () => {
    throw new Error('the switch could not be read');
  };
  const told = realTeller(w, () => tellerFleet(['a'], 'boss'));
  const service = w.mount();
  for (let i = 0; i < 3; i++) await w.run(service, [...w.current.values()], NOW + i * 60_000);
  expect(told.nudges).toEqual(['boss']);
  expect(told.notes).toEqual([]);
});
