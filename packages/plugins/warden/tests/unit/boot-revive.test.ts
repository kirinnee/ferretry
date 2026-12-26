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

test('a handoff arriving after the fleet snapshot is judged from Ferrets, including a snapshot that omitted it', async () => {
  for (const fleet of [[view('a', 'running')], []]) {
    const w = await world([]);
    w.current.set('a', view('a'));
    let once = false;
    (w.ports as { autoResume: WardenRevivePorts['autoResume'] }).autoResume = async () => {
      if (!once) {
        once = true;
        await w.seed('a');
      }
      return true;
    };
    const service = w.mount();
    await w.run(service, fleet);
    await w.run(service, fleet);
    expect(w.starts).toEqual(['a']);
    expect(await w.rows()).toEqual([]);
  }
});

for (const step of ['starting', 'telling', 'told', 'closed'] as const)
  test(`daemon death immediately after durable ${step} is reconciled by a remount, without a second launch`, async () => {
    const w = await world();
    let crashed = false;
    const state = {
      ...w.state,
      update: async (...args: Parameters<StatePort['update']>) => {
        const saved = await w.state.update(...args);
        const phase = (await w.rows())[0]?.phase;
        if (
          !crashed &&
          ((step === 'starting' && phase === 'starting') ||
            (step === 'telling' && phase === 'telling') ||
            (step === 'closed' && phase === undefined))
        ) {
          crashed = true;
          throw new Error('daemon lost after durable step');
        }
        return saved;
      },
    } as StatePort;
    const originalLead = w.ports.lead!;
    (w.ports as { lead: WardenRevivePorts['lead'] }).lead = async request => {
      const outcome = await originalLead(request);
      if (!crashed && step === 'told') {
        crashed = true;
        throw new Error('daemon lost after telling');
      }
      return outcome;
    };
    (w.ports as { resume: WardenRevivePorts['resume'] }).resume = async id => {
      w.starts.push(id);
      return { ok: false, reason: 'no login' };
    };
    await expect(w.run(w.remount(state))).rejects.toThrow('daemon lost');
    expect(crashed).toBe(true);
    expect(w.starts).toHaveLength(step === 'starting' ? 0 : 1);
    await w.run(w.remount());
    await w.run(w.remount());
    expect(w.starts).toHaveLength(step === 'starting' ? 0 : 1);
    expect(
      [...w.sends.values()].filter(row => row.cause.kind === 'died' && row.cause.outcome.status === 'left'),
    ).toHaveLength(1);
    if (step === 'starting') expect(JSON.stringify([...w.sends.values()])).toContain('cannot tell whether it did');
    expect(await w.rows()).toEqual([]);
  });

test('an accepted launch is settled before removal; remount never starts it again after a close crash', async () => {
  const w = await world();
  const state = {
    ...w.state,
    update: async (...args: Parameters<StatePort['update']>) => {
      const saved = await w.state.update(...args);
      if ((await w.rows()).length === 0) throw new Error('daemon lost after acceptance');
      return saved;
    },
  } as StatePort;
  await expect(w.run(w.remount(state))).rejects.toThrow('daemon lost');
  await w.run(w.remount());
  expect(w.starts).toEqual(['a']);
});

test('expiry has a distinct durable word after a hold at exactly the same askedAt and death time', async () => {
  const w = await world();
  const row = (await w.rows())[0]!;
  await w.state.write(WARDEN_BOOT_RECOVERY, { format: 1, owed: [{ ...row, askedAt: at(-60_000) }] });
  (w.ports as { spendHeld: WardenRevivePorts['spendHeld'] }).spendHeld = async () => 'budget held';
  await w.run();
  expect(w.sends.size).toBe(1);
  await w.run(w.remount(), [view('a')], NOW + 86_400_000);
  expect(w.sends.size).toBe(2);
  expect([...w.sends.keys()].some(key => key.endsWith('@expired'))).toBe(true);
  expect(w.starts).toEqual([]);
  expect(await w.rows()).toEqual([]);
});

test('the same two quick deaths open only one breaker, while their obligations remain eligible', async () => {
  const w = await world(['a', 'b']);
  w.setMemory({
    ...EMPTY_REVIVE_STATE,
    sessions: Object.fromEntries(['a', 'b'].map(id => [id, { revivedAt: at(-120_000), attempts: 1, crashRevives: 0 }])),
  });
  await w.run();
  const until = w.memory().breaker!.until;
  expect(w.starts).toEqual([]);
  expect(await w.rows()).toHaveLength(2);
  await w.run(w.remount(), [view('a'), view('b')], Date.parse(until) + 1);
  expect(w.starts).toEqual(['a', 'b']);
  expect(w.journal.filter(type => type === 'fleet.warden_revive_breaker_opened')).toHaveLength(1);
});

test('a ferret started after a computer restart leaves a trace in its own list, and not in the crash streak', async () => {
  const w = await world();
  await w.run(undefined, [view('a')], NOW);
  expect(w.starts).toEqual(['a']);
  expect(w.memory().sessions.a?.restarts).toEqual([at()]);
  expect(w.memory().sessions.a?.streak).toBeUndefined();
});

test('the seventh start in an hour after restarts is left down, with its own words to the owner', async () => {
  const w = await world();
  const told: unknown[] = [];
  (w.ports as { notifyOwner: WardenRevivePorts['notifyOwner'] }).notifyOwner = async notice => {
    told.push(notice);
  };
  const before = [55, 45, 35, 25, 15, 5].map(minutes => at(-minutes * 60_000));
  w.setMemory({
    ...EMPTY_REVIVE_STATE,
    sessions: { a: { revivedAt: before[5] as string, attempts: 6, crashRevives: 0, restarts: before } },
  });
  await w.run(undefined, [view('a')], NOW);
  expect(w.starts).toEqual([]);
  expect(w.memory().sessions.a?.restarts).toEqual(before);
  expect(told).toEqual([{ kind: 'cap', sessionId: 'a', times: 6, restart: true }]);
});

for (const during of ['focus', 'hold', 'accounting'] as const)
  for (const switched of [false, undefined])
    test(`last switch read ${String(switched)} after ${during} holds or settles without a launch or word`, async () => {
      const w = await world();
      let on: boolean | undefined = true;
      (w.ports as { autoResume: WardenRevivePorts['autoResume'] }).autoResume = async () => on;
      if (during === 'focus')
        (w.ports as { focusCard: WardenRevivePorts['focusCard'] }).focusCard = async () => {
          on = switched;
          return undefined;
        };
      if (during === 'hold') {
        let reads = 0;
        (w.ports as { ownerHold: WardenRevivePorts['ownerHold'] }).ownerHold = async () => {
          if (++reads === 2) on = switched;
          return undefined;
        };
      }
      await w.mount().run({ fleet: [view('a')], config, revive: undefined, nowMs: NOW }, async () => {
        if (during === 'accounting') on = switched;
      });
      expect(w.starts).toEqual([]);
      expect(w.sends.size).toBe(0);
      expect(await w.rows()).toHaveLength(switched === false ? 0 : 1);
    });

test('an unreadable ledger stops boot ownership only, says so once, and ordinary same-boot crash revival still runs', async () => {
  const w = await world([]);
  w.current.set('ordinary', view('ordinary'));
  const state = w.state as ReturnType<typeof fakeKernel>['kernel']['state'];
  await state.write(WARDEN_BOOT_RECOVERY, { format: 1, owed: [] });
  const damaged = {
    ...state,
    read: async (...args: Parameters<StatePort['read']>) => {
      if (args[0] === WARDEN_BOOT_RECOVERY) throw new Error('unreadable ledger');
      return await state.read(...args);
    },
  } as StatePort;
  (w.ports as { boot: WardenRevivePorts['boot'] }).boot = {
    bootId: async () => 'boot-2',
    causes: async () => ({ kind: 'read', causes: [{ act: 'start', bootId: 'boot-2' }] }),
  };
  const service = w.remount(damaged);
  await w.run(service);
  await w.run(service);
  expect(w.starts).toEqual(['ordinary']);
  expect(w.notices).toEqual(['ledger']);
  expect(w.journal.filter(type => type === 'fleet.warden_boot_recovery_unreadable')).toHaveLength(1);
});

test('old decisions cannot start or erase a newer handoff', async () => {
  const w = await world();
  const old = (await w.rows())[0]!;
  let once = false;
  (w.ports as { spendHeld: WardenRevivePorts['spendHeld'] }).spendHeld = async () => {
    if (!once) {
      once = true;
      // The newer row is another process's: a boot never changes under a running daemon.
      await new StateBootRecovery(w.state, w.clock).take(
        { ask: 'runtime', ferret: ferretId('a'), harness: 'claude-code', runtime: 'work' },
        true,
        at(),
        'boot-3',
      );
    }
    return undefined;
  };
  await w.run();
  expect(w.starts).toEqual([]);
  expect((await w.rows())[0]?.token).not.toBe(old.token);
  await w.run();
  expect(w.starts).toEqual(['a']);
});

for (const status of [undefined, 'running', 'stopped'])
  test(`a fresh ${status ?? 'missing'} ferret settles an owed or uncertain row silently`, async () => {
    for (const phase of ['owed', 'starting'] as const) {
      const w = await world();
      const row = (await w.rows())[0]!;
      await w.ports.recovery!.change(row, phase);
      if (status === undefined) w.current.delete('a');
      else w.current.set('a', view('a', status));
      await w.run(w.remount(), [view('a')]);
      expect(w.starts).toEqual([]);
      expect(w.sends.size).toBe(0);
      expect(await w.rows()).toEqual([]);
    }
  });

for (const excluded of ['warden', 'lineage', 'revoked'] as const)
  test(`a handoff cannot authorize a ${excluded} ferret`, async () => {
    const w = await world();
    const entry = view('a');
    w.current.set('a', {
      ...entry,
      config: {
        ...entry.config,
        ...(excluded === 'warden'
          ? { label: 'fleet-warden' }
          : excluded === 'lineage'
            ? { wardenLineage: true }
            : { credentialRevoked: true }),
      },
    });
    await w.run();
    expect(w.starts).toEqual([]);
    expect(await w.rows()).toEqual([]);
  });

test('telling remains durable until a teller can record it; a missing fixed word is never silently discarded', async () => {
  const w = await world();
  const row = (await w.rows())[0]!;
  const lead = w.ports.lead;
  Object.assign(w.ports, { lead: undefined });
  const boot = new BootRevive(w.ports);
  await boot.end(row, 'refusal', 'a fixed refusal');
  expect((await w.rows())[0]).toMatchObject({ phase: 'telling', word: { key: 'refusal', reason: 'a fixed refusal' } });
  Object.assign(w.ports, { lead: async () => 'unsent' });
  await w.run(w.remount());
  expect(await w.rows()).toHaveLength(1);
  Object.assign(w.ports, { lead });
  await w.run(w.remount());
  expect(await w.rows()).toEqual([]);
  expect(w.sends.size).toBe(1);
  // A malformed telling state cannot erase the obligation while returning a successful sweep.
  const invalid: BootRecoveryRow = { ...row, phase: 'telling' };
  expect(await new BootRevive(w.ports).settle([invalid], NOW)).toEqual([]);
  expect(await w.rows()).toEqual([]);
});

test('a stop cancels even a pending terminal word, uncertain attempt or expiry without a word', async () => {
  for (const phase of ['owed', 'starting', 'telling'] as const) {
    const w = await world();
    const row = (await w.rows())[0]!;
    await w.ports.recovery!.change(row, phase, { key: 'refused', reason: 'old outcome' });
    Object.assign(w.ports, {
      boot: {
        bootId: async () => 'boot-2',
        causes: async () => ({ kind: 'read', causes: [{ act: 'stop', bootId: 'boot-2' }] }),
      },
    });
    await w.run(w.remount(), [view('a')], NOW + 86_400_000);
    expect(await w.rows()).toEqual([]);
    expect(w.sends.size).toBe(0);
  }
});

test('last fresh reads hold load, another death or a missing ferret before starting is saved', async () => {
  for (const changed of ['load', 'death', 'missing', 'cause'] as const) {
    const w = await world();
    let reads = 0,
      load = false;
    const original = w.ports.events.read;
    Object.assign(w.ports, {
      startsHeld: () => load,
      ownerHold: async () => {
        if (++reads === 2) load = changed === 'load';
        return undefined;
      },
    });
    Object.assign(w.ports, {
      focusCard: async () => {
        if (changed === 'missing') w.current.delete('a');
        if (changed === 'death')
          Object.assign(w.ports.events, { read: async () => [{ type: 'session.completed', time: at(), data: {} }] });
        if (changed === 'cause')
          Object.assign(w.ports, {
            boot: {
              bootId: async () => 'boot-2',
              causes: async () => ({ kind: 'read', causes: [{ act: 'stop', bootId: 'boot-2' }] }),
            },
          });
        return undefined;
      },
    });
    await w.run();
    expect(w.starts).toEqual([]);
    expect(await w.rows()).toHaveLength(changed === 'load' ? 1 : 0);
    if (changed !== 'load') expect(w.sends.size).toBe(0);
    Object.assign(w.ports.events, { read: original });
  }
});

test('a missing cause reader settles to a durable terminal word; an unreadable switch holds with one word, said once', async () => {
  const w = await world();
  Object.assign(w.ports, { boot: undefined });
  await w.run();
  expect(w.sends.size).toBe(1);
  expect(await w.rows()).toEqual([]);
  const held = await world();
  Object.assign(held.ports, {
    autoResume: async () => {
      throw new Error('unreadable switch');
    },
  });
  await held.run();
  await held.run();
  expect(held.sends.size).toBe(1);
  expect([...held.sends.keys()][0]).toEndWith('@switch-unreadable');
  expect(held.starts).toEqual([]);
  expect(await held.rows()).toHaveLength(1);
});

test('a recovery operation with no core handoff is rejected and cannot grant a launch', async () => {
  const w = await world();
  const subject: ReviveSubject = { id: 'a', mode: 'auto', cause: { kind: 'reboot' }, diedAt: at(-60_000) };
  const boot = new BootRevive(w.ports);
  await expect(boot.guard(subject, async () => undefined)).rejects.toThrow('has no handoff');
  await expect(boot.start(subject, async () => {})).rejects.toThrow('has no handoff');
  await expect(boot.finish(subject, { ok: true })).rejects.toThrow('has no handoff');
  expect(w.starts).toEqual([]);
});

test('a later failed launch cause cannot erase a starting uncertainty or an already fixed telling word', async () => {
  for (const phase of ['starting', 'telling'] as const) {
    const w = await world();
    const row = (await w.rows())[0]!;
    await w.ports.recovery!.change(row, phase, {
      key: 'launch-refused',
      reason: 'its start was refused: missing folder',
    });
    Object.assign(w.ports, {
      boot: {
        bootId: async () => 'boot-2',
        causes: async () => ({ kind: 'read', causes: [{ act: 'revive', bootId: 'boot-2', at: at(1000) }] }),
      },
    });
    await w.run(w.remount());
    expect(w.starts).toEqual([]);
    expect(w.sends.size).toBe(1);
    expect(JSON.stringify([...w.sends.values()])).toContain(
      phase === 'starting' ? 'cannot tell whether it did' : 'missing folder',
    );
    expect(JSON.stringify([...w.sends.values()])).toContain(
      phase === 'starting' ? '"doubt":"start_unknown"' : '"code":"refused"',
    );
    expect(await w.rows()).toEqual([]);
  }
});

test('a never-settling ledger is bounded, says the fault once and ordinary revival runs in that sweep', async () => {
  const w = await world([]);
  w.current.set('ordinary', view('ordinary'));
  Object.assign(w.ports, {
    boot: {
      bootId: async () => 'boot-2',
      causes: async () => ({ kind: 'read', causes: [{ act: 'start', bootId: 'boot-2' }] }),
    },
  });
  const service = w.remount({ ...w.state, read: async () => await new Promise<never>(() => {}) } as StatePort);
  const first = w.run(service);
  await w.clock.advance(2000);
  await first;
  const second = w.run(service);
  await w.clock.advance(2000);
  await second;
  expect(w.starts).toEqual(['ordinary']);
  expect(w.notices).toEqual(['ledger']);
});

test('a handoff on disk whose write hangs is left alone: ordinary revival runs, and core keeps the ferret', async () => {
  const w = await world([]);
  w.current.set('a', view('a'));
  w.current.set('ordinary', view('ordinary'));
  Object.assign(w.ports, {
    boot: {
      bootId: async () => 'boot-2',
      causes: async (id: string) => ({
        kind: 'read',
        causes: [{ act: 'start', bootId: id === 'a' ? 'boot-1' : 'boot-2', at: at(-120_000) }],
      }),
    },
  });
  // As the kernel: one queue per file, and the new content is in place before the write answers.
  let published!: () => void;
  const publication = new Promise<void>(resolve => {
    published = resolve;
  });
  let queued = false;
  const service = w.remount({
    ...w.state,
    update: async (...args: Parameters<StatePort['update']>) => {
      if (!queued) {
        queued = true;
        await w.state.update(...args);
        published();
      }
      return await new Promise<never>(() => {});
    },
  } as StatePort);
  const taking = (w.ports.recovery as StateBootRecovery).take(
    { ask: 'runtime', ferret: ferretId('a'), harness: 'claude-code', runtime: 'work' },
    true,
    at(),
    'boot-2',
  );
  await publication;
  expect(await w.rows()).toHaveLength(1);
  await w.run(service);
  expect(w.starts).toEqual(['ordinary']);
  await w.clock.advance(2000);
  expect(await taking).toEqual({ allow: true });
  await w.run(service);
  expect(w.starts).toEqual(['ordinary']);
});

for (const unavailable of ['unknown', 'throw', 'events-empty', 'events-throw'] as const)
  test(`a ${unavailable} ferret keeps its row and does not starve a healthy neighbour`, async () => {
    const w = await world(['a', 'b']);
    const originalCurrent = w.ports.current!;
    const originalEvents = w.ports.events.read;
    Object.assign(w.ports, {
      current: async (id: string) => {
        if (id === 'a' && unavailable === 'unknown') return undefined;
        if (id === 'a' && unavailable === 'throw') throw new Error('roster loading');
        return await originalCurrent(id);
      },
    });
    Object.assign(w.ports.events, {
      read: async (id: string) => {
        if (id === 'a' && unavailable === 'events-empty') return [];
        if (id === 'a' && unavailable === 'events-throw') throw new Error('events unreadable');
        return await originalEvents(id);
      },
    });
    const before = (await w.rows())[0];
    await w.run();
    expect(w.starts).toEqual(['b']);
    expect(await w.rows()).toEqual([before!]);
    expect(w.sends.size).toBe(1); // b's successful revival only
    Object.assign(w.ports, { current: originalCurrent });
    Object.assign(w.ports.events, { read: originalEvents });
    await w.run();
    expect(w.starts).toEqual(['b', 'a']);
    expect(await w.rows()).toEqual([]);
  });

for (const policy of ['switch-off', 'revive-off', 'resume-not-allowed'] as const)
  for (const phase of ['starting', 'telling'] as const)
    test(`${phase} is reconciled before ${policy}, including a repeated core ask`, async () => {
      const w = await world();
      const row = (await w.rows())[0]!;
      await w.ports.recovery!.change(row, phase, { key: 'refused', reason: 'fixed outcome' });
      await w.seed('a');
      expect((await w.rows())[0]?.phase).toBe(phase);
      if (policy === 'switch-off') Object.assign(w.ports, { autoResume: async () => false });
      const policyConfig = {
        ...config,
        revive: { ...config.revive, enabled: policy !== 'revive-off' },
        mayActAlone: { ...config.mayActAlone, resume: policy !== 'resume-not-allowed' },
      };
      await w.run(w.mount(), [view('a')], NOW, policyConfig);
      await w.run(w.mount(), [view('a')], NOW, policyConfig);
      expect(w.starts).toEqual([]);
      expect(w.sends.size).toBe(1);
      expect(JSON.stringify([...w.sends.values()])).toContain(
        phase === 'telling' ? 'fixed outcome' : 'cannot tell whether it did',
      );
      expect(await w.rows()).toEqual([]);
    });

for (const unknown of [false, true])
  for (const allowed of ['revive-off', 'resume-not-allowed'] as const)
    test(`owed rows expire with one word under ${allowed}, unknown=${unknown}`, async () => {
      const w = await world();
      if (unknown) Object.assign(w.ports, { current: async () => undefined });
      const before = await w.rows();
      const policyConfig = {
        ...config,
        revive: { ...config.revive, enabled: allowed !== 'revive-off' },
        mayActAlone: { ...config.mayActAlone, resume: allowed !== 'resume-not-allowed' },
      };
      await w.run(w.mount(), [view('a')], NOW, policyConfig);
      expect(await w.rows()).toEqual(before);
      expect(w.sends.size).toBe(0);
      const service = w.mount();
      await w.run(service, [view('a')], NOW + 86_400_000, policyConfig);
      await w.run(service, [view('a')], NOW + 86_400_001, policyConfig);
      expect(w.starts).toEqual([]);
      expect(w.sends.size).toBe(1);
      expect(JSON.stringify([...w.sends.values()])).toContain(
        unknown ? 'could not be read for 24 hours' : 'waited 24 hours',
      );
      expect(JSON.stringify([...w.sends.values()])).toContain('"doubt":"start_unknown"');
      expect(await w.rows()).toEqual([]);
    });

test('a stop in the cause record settles an owed row even when revive is disabled', async () => {
  const w = await world();
  Object.assign(w.ports, {
    boot: {
      bootId: async () => 'boot-2',
      causes: async () => ({ kind: 'read', causes: [{ act: 'stop', bootId: 'boot-2' }] }),
    },
  });
  await w.run(w.mount(), [view('a')], NOW, { ...config, revive: { ...config.revive, enabled: false } });
  expect(await w.rows()).toEqual([]);
  expect(w.starts).toEqual([]);
  expect(w.sends.size).toBe(0);
});

for (const changed of ['current', 'empty-events', 'throwing-events'] as const)
  test(`a final ${changed} read failure holds the original row for another sweep`, async () => {
    const w = await world();
    const before = await w.rows();
    Object.assign(w.ports, {
      focusCard: async () => {
        if (changed === 'current') Object.assign(w.ports, { current: async () => undefined });
        else
          Object.assign(w.ports.events, {
            read: async () => {
              if (changed === 'throwing-events') throw new Error('end unavailable');
              return [];
            },
          });
        return undefined;
      },
    });
    await w.run();
    expect(w.starts).toEqual([]);
    expect(w.sends.size).toBe(0);
    expect(await w.rows()).toEqual(before);
  });

test('an unknown expired telling row delivers its original durable word', async () => {
  const w = await world();
  await w.ports.recovery!.change((await w.rows())[0]!, 'telling', {
    key: 'refused',
    reason: 'fixed before the read failed',
  });
  Object.assign(w.ports, { current: async () => undefined });
  await w.run(w.mount(), [], NOW + 86_400_000);
  expect(w.sends.size).toBe(1);
  expect(JSON.stringify([...w.sends.values()])).toContain('fixed before the read failed');
  expect(await w.rows()).toEqual([]);
});

test('switch off cannot erase an owed row that settlement just made telling while its teller is unavailable', async () => {
  const w = await world();
  Object.assign(w.ports, { autoResume: async () => false, lead: async () => 'unsent' });
  await w.run(w.mount(), [view('a')], NOW + 86_400_000);
  expect((await w.rows())[0]).toMatchObject({ phase: 'telling', word: { key: 'expired' } });
  expect(w.starts).toEqual([]);
});

test('settlement persists one death mark before removal; a crash there leaves the row, and a new death stays eligible', async () => {
  const w = await world();
  const ledger = w.ports.recovery!;
  const close = ledger.close.bind(ledger);
  let crashed = false;
  ledger.close = async row => {
    if (!crashed) {
      crashed = true;
      expect(w.memory().refused[`a@${at(-60_000)}`]).toBe(at());
      throw new Error('daemon lost between marking and removal');
    }
    await close(row);
  };
  Object.assign(w.ports, {
    boot: {
      bootId: async () => 'boot-2',
      causes: async () => ({ kind: 'read', causes: [{ act: 'stop', bootId: 'boot-2' }] }),
    },
  });
  await w.run();
  expect(crashed).toBe(true);
  expect(await w.rows()).toHaveLength(1);
  await w.run(w.remount());
  expect(await w.rows()).toEqual([]);
  await w.run();
  expect(w.starts).toEqual([]);
  expect(w.sends.size).toBe(0);
  w.current.set('a', { ...view('a'), state: { ...view('a').state, finishedAt: at(1000) } });
  Object.assign(w.ports.events, {
    read: async () => [{ type: 'session.exited', time: at(1000), data: { status: 'failed', pane: 'gone' } }],
  });
  Object.assign(w.ports, {
    boot: {
      bootId: async () => 'boot-2',
      causes: async () => ({ kind: 'read', causes: [{ act: 'start', bootId: 'boot-2' }] }),
    },
  });
  await w.run(w.mount(), [...w.current.values()], NOW + 61_000);
  expect(w.starts).toEqual(['a']);
});

test('failed mark persistence keeps an expired row durable instead of treating the failure as an unknown read', async () => {
  const w = await world();
  await w.mount().run(
    {
      fleet: [view('a')],
      config: { ...config, revive: { ...config.revive, enabled: false } },
      revive: EMPTY_REVIVE_STATE,
      nowMs: NOW + 86_400_000,
    },
    async () => {
      throw new Error('mark could not be saved');
    },
  );
  expect((await w.rows())[0]).toMatchObject({ phase: 'telling', word: { key: 'expired' } });
  await w.run(w.remount(), [view('a')], NOW + 86_400_001);
  expect(await w.rows()).toEqual([]);
  expect(w.starts).toEqual([]);
  expect(w.sends.size).toBe(1);
});

test('settling an older handoff never marks a newer death as already judged', async () => {
  const w = await world();
  w.current.set('a', { ...view('a'), state: { ...view('a').state, finishedAt: at(1000) } });
  Object.assign(w.ports.events, {
    read: async () => [{ type: 'session.exited', time: at(1000), data: { status: 'failed', pane: 'gone' } }],
  });
  Object.assign(w.ports, {
    boot: {
      bootId: async () => 'boot-2',
      causes: async () => ({ kind: 'read', causes: [{ act: 'start', bootId: 'boot-2' }] }),
    },
  });
  await w.run(w.mount(), [...w.current.values()], NOW + 61_000);
  expect(await w.rows()).toEqual([]);
  expect(w.memory().refused[`a@${at(1000)}`]).toBeUndefined();
  expect(w.starts).toEqual([]);
  await w.run(w.mount(), [...w.current.values()], NOW + 61_000);
  expect(w.starts).toEqual(['a']);
});

test('a computer restart is not held by a busy CPU alone: every ferret it took comes back, one after the other', async () => {
  const w = await world(['a', 'b', 'c']);
  Object.assign(w.ports, { startsHeld: () => true, startsCpuOnly: () => true });
  await w.run(w.mount(), [...w.current.values()], NOW + 61_000);
  expect([...w.starts].sort()).toEqual(['a', 'b', 'c']);
});

test('a computer restart is still held when memory, the disk or the internet holds', async () => {
  const w = await world(['a', 'b']);
  Object.assign(w.ports, { startsHeld: () => true, startsCpuOnly: () => false });
  await w.run(w.mount(), [...w.current.values()], NOW + 61_000);
  expect(w.starts).toEqual([]);
});

test('a revive after a computer restart is not added to the ferret’s streak of crashes', async () => {
  const w = await world();
  const streak = { times: [at(-300_000), at(-200_000)] };
  w.setMemory({
    ...EMPTY_REVIVE_STATE,
    sessions: { a: { revivedAt: at(-200_000), attempts: 2, crashRevives: 2, streak } },
  });

  await w.run();

  expect(w.starts).toEqual(['a']);
  expect(w.memory().sessions.a?.streak).toEqual(streak);
  expect(w.memory().sessions.a?.attempts).toBe(3);
});

test('a first revive after a computer restart starts no streak at all', async () => {
  const w = await world();

  await w.run();

  expect(w.starts).toEqual(['a']);
  expect(w.memory().sessions.a?.streak).toBeUndefined();
});
