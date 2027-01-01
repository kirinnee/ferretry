import { describe, expect, test } from 'bun:test';
import { config as kernelConfig, state as kernelState } from '@ferretry/kernel/host';
import {
  AdminTokenFile,
  AuditLogFile,
  cap,
  DEFAULT_GATE_CONFIG,
  GateConfigFile,
  FULL_DEVICE_GRANTS,
  GatePolicyChanged,
  LIMITED_DEVICE_GRANTS,
  STEP_UP_ACTS,
  WardenTokenFile,
} from '../../../contract/index.ts';
import { AuditKeptFile, GrantAuditFile } from '../../../manifest.ts';
import { FakeDeviceProvider, FakeStepUpWitness, holder } from '../../../contract/testing/index.ts';
import { ADMIN, carried, descriptor, request } from './support.ts';
import {
  aliasBomb,
  boot,
  bodyOf,
  CAP,
  call,
  dispatch,
  GATE_YAML,
  HOME,
  origins,
  realConfig,
  seeded,
  stamped,
} from '../../support/build-world.ts';

/** Turns of the event loop: queued work runs, nothing waits on a clock. */
const turns = async (count = 100): Promise<void> => {
  for (let at = 0; at < count; at += 1) await new Promise<void>(resolve => setImmediate(resolve));
};

describe('the daemon tokens in the built daemon', () => {
  test('F-0025 F-0041 the eager load and the start job share ONE load: one mint, and the persisted token is the accepted one', async () => {
    const built = boot({ slowReads: true });
    const job = built.jobs.get('gate.tokens');
    expect(job).toBeDefined();
    // The start job runs while the eager load is still waiting on the disk.
    const started = job?.();
    await built.settle();
    built.release();
    await built.settle();
    built.release();
    await started;
    await built.settle();
    expect(built.reads.filter(path => path === AdminTokenFile.path)).toHaveLength(1);
    expect(built.reads.filter(path => path === WardenTokenFile.path)).toHaveLength(1);
    expect(built.writes.filter(path => path === AdminTokenFile.path)).toHaveLength(1);
    const persisted = built.secrets.get(AdminTokenFile.path)?.trim() ?? '';
    expect(persisted).not.toBe('');
    const decision = built.half.provides.admission.admit({
      table: 'route',
      descriptor: descriptor(),
      request: call('GET', '/v1/test', { bearer: persisted }),
      params: new Map(),
    });
    expect(decision.outcome).toBe('admitted');
  });

  test('the daemon waits for the tokens before it listens, and nobody is let in before they are read', async () => {
    const built = boot({ slowReads: true, secrets: seeded });
    const admit = () =>
      built.half.provides.admission.admit({
        table: 'route',
        descriptor: descriptor(),
        request: call('GET', '/v1/test', { bearer: ADMIN }),
        params: new Map(),
      }).outcome;
    let ready = false;
    const waiting = built.half.beforeListen().then(() => {
      ready = true;
    });
    await built.settle();
    built.release(); // the admin token is read, the warden's is not
    await built.settle();
    expect(ready).toBe(false);
    expect(admit()).toBe('refused');

    built.release();
    await waiting;

    expect(admit()).toBe('admitted');
    expect(built.reads.filter(path => path === AdminTokenFile.path)).toHaveLength(1);
  });

  test('while the keys are read a caller on this machine is told to try again; keys that can not be read are named, until they are', async () => {
    const answer = (built: ReturnType<typeof boot>) => {
      const decision = built.half.provides.admission.admit({
        table: 'route',
        descriptor: descriptor(),
        request: call('GET', '/v1/test', { bearer: ADMIN }),
        params: new Map(),
      });
      return decision.outcome === 'admitted' ? 'admitted' : JSON.parse(String(decision.response.body));
    };
    const slow = boot({ slowReads: true, secrets: seeded });
    expect(answer(slow)).toMatchObject({ code: 'daemon_starting' });

    const unreadable = new Set([WardenTokenFile.path]);
    const broken = boot({ unreadable, secrets: seeded });
    await broken.half.beforeListen().catch(() => undefined);
    expect(answer(broken)).toMatchObject({
      code: 'admission_unavailable',
      error: expect.stringContaining('state/gate/warden-token'),
    });

    unreadable.clear();
    await broken.jobs.get('gate.tokens')?.();
    expect(answer(broken)).toBe('admitted');
  });
});

describe('config writes in the built daemon', () => {
  test('R-0224 G111 PATCH /v1/security at the machine writes only the setting that changed through the kernel writer', async () => {
    const built = boot({ secrets: seeded, config: DEFAULT_GATE_CONFIG });
    await built.jobs.get('gate.tokens')?.();
    const response = await dispatch(built, 'PATCH /v1/security', { bearer: ADMIN, body: { unlockValidityHours: 4 } });
    expect(response.status).toBe(200);
    expect(built.configWrites).toHaveLength(1);
    const [write] = built.configWrites;
    expect(write?.target.plugin).toBe('gate');
    expect(write?.edit).toEqual({ patch: { security: { unlockValidityHours: 4 } }, within: ['security'] });
    // A smaller number loosens nothing, so the writer is given no yes to say.
    expect(write?.options).toEqual({ refuseIfHeld: true });
    // The change lines go to the grant journal; `security.changed` is the kernel's one record of the call, not the handler's.
    expect(built.folder.raw(GrantAuditFile)).toContain('security.unlockValidityHours=');
    expect(built.folder.raw(AuditLogFile)).toBeUndefined();
    expect(built.folder.raw(AuditKeptFile)).toBeUndefined();
  });

  test('R-0221 G123 PATCH /v1/grants writes only the axis that changed, then records the change in the grant history', async () => {
    const built = boot({ secrets: seeded, config: DEFAULT_GATE_CONFIG });
    await built.jobs.get('gate.tokens')?.();
    const response = await dispatch(built, 'PATCH /v1/grants', { bearer: ADMIN, body: { fleet: { use: false } } });
    expect(response.status).toBe(200);
    expect(built.configWrites[0]?.edit).toEqual({
      patch: { grants: { fleet: { use: false } } },
      within: ['grants'],
      deep: true,
    });
    expect(built.folder.raw(GrantAuditFile)).toContain('fleet.use=off');
  });

  test('R-0221 a save the kernel writer refuses answers 503 config_not_saved, and no history line claims a change', async () => {
    const built = boot({
      secrets: seeded,
      config: DEFAULT_GATE_CONFIG,
      writeOutcome: { kind: 'refused', reason: 'schema', issues: [{ path: 'grants', message: 'not a grant' }] },
    });
    await built.jobs.get('gate.tokens')?.();
    const response = await dispatch(built, 'PATCH /v1/grants', { bearer: ADMIN, body: { fleet: { use: false } } });
    expect(response.status).toBe(503);
    expect(bodyOf(response).code).toBe('config_not_saved');
    expect(built.folder.raw(GrantAuditFile)).toBeUndefined();
  });

  test('R-0224 a save the writer holds for the owner is not reported as made', async () => {
    const built = boot({
      secrets: seeded,
      config: DEFAULT_GATE_CONFIG,
      writeOutcome: {
        kind: 'held',
        etag: 'e3',
        id: 'h1',
        sentences: ['An unlock with a passkey lasts longer: 12 hours, not 8'],
      },
    });
    await built.jobs.get('gate.tokens')?.();
    const response = await dispatch(built, 'PATCH /v1/security', { bearer: ADMIN, body: { unlockValidityHours: 4 } });
    expect(response.status).toBe(503);
    expect(bodyOf(response).code).toBe('config_not_saved');
  });

  test('G74 G111 an on-host admin-token PATCH turning unlockOnOpen off is applied at once: a device that never unlocked is then served a non-exempt socket', async () => {
    const devices = new FakeDeviceProvider();
    devices.enrol(holder('d1'));
    // Access's witness reads the settings in force from Gate's policy at every question, as Access's runtime does.
    const witness = new FakeStepUpWitness({
      nowMs: () => Date.parse('2026-11-07T12:00:00.000Z'),
      settings: () => built.half.provides.gate.policy()?.security,
    });
    const built = boot({
      secrets: seeded,
      config: DEFAULT_GATE_CONFIG,
      credentials: { device: devices },
      stepUp: witness,
      applyWrites: true,
    });
    await built.jobs.get('gate.tokens')?.();
    // The kernel's bus socket: authenticated, any caller, no capability, and NOT unlock-exempt.
    const bus = descriptor({ method: 'GET', path: '/v1/bus', minimum: 'authenticated' });
    const openBus = () =>
      built.half.provides.admission.admit({
        table: 'socket',
        descriptor: bus,
        request: request({ device: 'd1', method: 'GET', path: '/v1/bus' }),
        params: new Map(),
      });
    const before = openBus();
    expect(before.outcome).toBe('refused');
    if (before.outcome === 'refused') expect(bodyOf(before.response).code).toBe('unlock_required');

    const response = await dispatch(built, 'PATCH /v1/security', { bearer: ADMIN, body: { unlockOnOpen: false } });
    expect(response.status).toBe(200);
    expect(built.configWrites).toHaveLength(1);
    // Applied, not held: the yes the writer is given covers that one setting and nothing else.
    const options = built.configWrites[0]?.options as {
      refuseIfHeld?: boolean;
      judge?: (s: readonly string[]) => boolean;
    };
    expect(options.refuseIfHeld).toBe(true);
    expect(options.judge?.(['Devices no longer need a passkey to open this computer'])).toBe(true);
    expect(options.judge?.(['A device nobody uses stays paired for longer: 20 days, not 10'])).toBe(false);
    expect(built.half.provides.gate.policy()?.security.unlockOnOpen).toBe(false);
    expect(openBus().outcome).toBe('admitted');
  });

  test("a raise from a device hands the kernel a yes that ends with the device's right to change security settings", async () => {
    const devices = new FakeDeviceProvider();
    devices.enrol(holder('phone'));
    const witness = new FakeStepUpWitness({
      nowMs: () => Date.parse('2026-11-07T12:00:00.000Z'),
      settings: () => built.half.provides.gate.policy()?.security,
      unlockedUntil: () => Date.parse('2026-11-07T12:00:00.000Z') + 3_600_000,
    });
    witness.grant({ deviceId: 'phone', appSession: 's-phone' }, true, STEP_UP_ACTS.loosenSecurity);
    const built = boot({
      secrets: seeded,
      config: DEFAULT_GATE_CONFIG,
      credentials: { device: devices },
      stepUp: witness,
      applyWrites: true,
    });
    await built.jobs.get('gate.tokens')?.();
    const response = await dispatch(built, 'PATCH /v1/security', {
      body: { unlockValidityHours: 12 },
      from: request({ device: 'phone', appSession: 's-phone', arrival: carried() }),
    });
    expect(response.status).toBe(200);
    const judge = (built.configWrites[0]!.options as { judge?: (s: readonly string[]) => boolean }).judge;
    const raised = ['An unlock with a passkey lasts longer: 12 hours, not 8'];
    // While the device still holds the right the kernel's turn is told yes for that one setting; once it is gone, no.
    expect(judge?.(raised)).toBe(true);
    devices.narrow(holder('phone'), { ...FULL_DEVICE_GRANTS, pairing: { use: true, configure: false } });
    expect(judge?.(raised)).toBe(false);
  });

  test('G131 a plugin’s own loosening config write with no call standing is held by the built admission', () => {
    const built = boot({ config: DEFAULT_GATE_CONFIG });
    for (const actor of ['ferret', 'warden', 'owner-viewer', 'owner-tools', 'owner-input'] as const)
      expect(
        built.half.provides.admission.judgeConfigWrite?.({
          plugin: 'warden',
          path: 'warden.yaml',
          removal: false,
          sentences: ['the budget rose'],
          actor,
        }),
      ).toBe('hold');
  });
});

describe('gate.yaml in the built daemon', () => {
  test('G152 G6 no gate.yaml is the product default', () => {
    const built = boot({ config: undefined, fileState: { state: 'absent', inEffect: false, sentences: [] } });
    expect(built.half.provides.gate.policy()).toEqual(DEFAULT_GATE_CONFIG);
    expect(boot({ config: undefined }).half.provides.gate.policy()).toEqual(DEFAULT_GATE_CONFIG);
  });

  test('G153 an invalid first gate.yaml is undetermined, never the permissive defaults (the kernel fileState)', () => {
    const built = boot({
      secrets: seeded,
      config: undefined,
      fileState: { state: 'invalid', inEffect: false, sentences: ['grants.fleet.use: expected a boolean'] },
    });
    expect(built.half.provides.gate.policy()).toBeUndefined();
    const decision = built.half.provides.admission.admit({
      table: 'route',
      descriptor: descriptor({ capability: cap('fleet', 'use') }),
      request: call('GET', '/v1/test', { bearer: ADMIN, arrival: carried() }),
      params: new Map(),
    });
    expect(decision.outcome).toBe('refused');
  });

  test('G153 an invalid edit keeps the last good gate.yaml in effect', () => {
    const narrowed = { ...DEFAULT_GATE_CONFIG, warden: { remote: true } };
    const built = boot({ config: narrowed, fileState: { state: 'invalid', inEffect: true, sentences: ['bad'] } });
    expect(built.half.provides.gate.policy()).toEqual(narrowed);
  });

  test('G154 a gate.yaml that cannot be read at runtime is undetermined', () => {
    expect(boot({ config: 'throws' }).half.provides.gate.policy()).toBeUndefined();
  });
});

describe('the grant history in the built daemon', () => {
  test('G160 F-0251 one damaged entry is counted; the valid entries around it are still served', async () => {
    const good = (n: number) => ({ at: `2026-11-07T12:00:0${n}.000Z`, actor: 'admin-cli', changes: ['fleet.use=off'] });
    const built = boot({
      secrets: seeded,
      config: DEFAULT_GATE_CONFIG,
      jsonl: {
        [GrantAuditFile.path]: [
          stamped(good(1)),
          stamped({ at: good(2).at, actor: 123, changes: [] }),
          stamped(good(3)),
          'not-a-record',
          '',
        ].join('\n'),
      },
    });
    await built.jobs.get('gate.tokens')?.();
    const response = await dispatch(built, 'GET /v1/grants/audit', { bearer: ADMIN });
    expect(response.status).toBe(200);
    const body = bodyOf(response) as { entries: { at: string }[]; unreadable: number; truncated: boolean };
    expect(body.entries.map(entry => entry.at)).toEqual([good(3).at, good(1).at]);
    expect(body.unreadable).toBe(2);
    expect(body.truncated).toBe(false);
  });

  test('G160 a read covers only the newest 64 KiB: older records are not read, and the history says so', async () => {
    const line = (n: number) =>
      stamped({
        at: `2026-11-07T12:00:00.${String(n % 1000).padStart(3, '0')}Z`,
        actor: 'admin-cli',
        changes: ['fleet.use=off'],
      });
    const lines = Array.from({ length: 1_000 }, (_, n) => line(n));
    const built = boot({
      secrets: seeded,
      config: DEFAULT_GATE_CONFIG,
      jsonl: { [GrantAuditFile.path]: `${lines.join('\n')}\n` },
    });
    await built.jobs.get('gate.tokens')?.();
    const body = bodyOf(await dispatch(built, 'GET /v1/grants/audit', { bearer: ADMIN })) as {
      entries: unknown[];
      unreadable: number;
      truncated: boolean;
    };
    expect(body.entries).toHaveLength(50);
    expect(body.unreadable).toBe(0);
    expect(body.truncated).toBe(true);
  });
});

describe('grant provenance in the built daemon', () => {
  test('G155 a gate.yaml with no grants key reports every capability as a default', async () => {
    const built = boot({
      secrets: seeded,
      config: DEFAULT_GATE_CONFIG,
      rawConfig: 'security:\n  unlockOnOpen: true\n',
    });
    await built.jobs.get('gate.tokens')?.();
    await built.settle();
    const response = await dispatch(built, 'GET /v1/grants', { bearer: ADMIN });
    const body = bodyOf(response) as { capabilities: { origin: string }[] };
    expect(body.capabilities.every(capability => capability.origin === 'default')).toBe(true);
  });

  test('G155 a capability the file names reads as the config file, per capability, from the raw text', async () => {
    const built = boot({
      secrets: seeded,
      config: DEFAULT_GATE_CONFIG,
      rawConfig: 'grants:\n  fleet:\n    use: true\n',
    });
    await built.jobs.get('gate.tokens')?.();
    await built.settle();
    const body = bodyOf(await dispatch(built, 'GET /v1/grants', { bearer: ADMIN })) as {
      capabilities: { capability: string; origin: string }[];
    };
    expect(body.capabilities.find(entry => entry.capability === 'fleet')?.origin).toBe('config file');
    expect(body.capabilities.find(entry => entry.capability === 'terminal')?.origin).toBe('default');
  });
});

// ─── provenance through the kernel's REAL config service: Gate never parses the disk text itself ─────────────────

describe('grant provenance is read by the kernel, never by a parse of its own', () => {
  test('G155 the alias-bomb shape (one long string aliased to the cap): boot refuses it and keeps last good', async () => {
    const bomb = aliasBomb();
    expect(bomb.length).toBeLessThanOrEqual(CAP);
    const files = await realConfig(bomb);
    // The kernel refused the file: the version in effect is the last good one.
    expect(files.status().files.find(file => file.path === 'gate.yaml')?.state).toBe('invalid');
    const built = boot({ secrets: seeded, config: DEFAULT_GATE_CONFIG, writer: files.writer() });
    await built.jobs.get('gate.tokens')?.();
    const found = await origins(built, map => map.get('fleet') === 'config file');
    // `Bun.YAML.parse` of that text took 2.3 s and 5.4 GB; the kernel's read refuses it in one linear pass.
    expect(found.get('fleet')).toBe('config file');
    // The refused disk text names `terminal`; what is in effect does not, so nothing was read from the disk text.
    expect(found.get('terminal')).toBe('default');
  });

  test('G155 a gate.yaml over 256 KiB is never read: boot keeps the last good version and its provenance', async () => {
    const over = `grants:\n  terminal:\n    use: true\nnote: ${'y'.repeat(CAP)}\n`;
    const files = await realConfig(over);
    const built = boot({ secrets: seeded, config: DEFAULT_GATE_CONFIG, writer: files.writer() });
    await built.jobs.get('gate.tokens')?.();
    const found = await origins(built, map => map.get('fleet') === 'config file');
    expect(found.get('fleet')).toBe('config file');
    expect(found.get('terminal')).toBe('default');
  });

  test('G155 with nothing ever in effect, a refused file names nothing: every capability is the default', async () => {
    const fs = kernelState.createMemoryHostFs();
    const cancel = () => undefined;
    const files = kernelConfig.createConfigFiles({
      home: HOME,
      fs,
      clock: { nowMs: () => 0, after: () => cancel, every: () => cancel },
      log: { debug() {}, info() {}, warn() {}, error() {}, child: () => undefined } as never,
      binary: 'fy',
      defs: [{ plugin: 'gate', def: GateConfigFile }],
    });
    fs.seed(GATE_YAML, aliasBomb());
    await files.reload();
    const built = boot({ secrets: seeded, writer: files.writer() });
    await built.jobs.get('gate.tokens')?.();
    // Asked after the background read has had time to land: still nothing named.
    await turns(200);
    const found = await origins(built, () => true);
    expect([...found.values()].every(origin => origin === 'default')).toBe(true);
  });

  test('G155 a valid file read through the real service names what it writes', async () => {
    const files = await realConfig('grants:\n  fleet:\n    use: true\n  pairing:\n    configure: true\n');
    const built = boot({ secrets: seeded, config: DEFAULT_GATE_CONFIG, writer: files.writer() });
    await built.jobs.get('gate.tokens')?.();
    const found = await origins(built, map => map.get('pairing') === 'config file');
    expect(found.get('fleet')).toBe('config file');
    expect(found.get('pairing')).toBe('config file');
    expect(found.get('terminal')).toBe('default');
  });
});

describe('a policy change in the built daemon', () => {
  test('G149 a gate.yaml change publishes GatePolicyChanged with a new generation, so every open stream is re-asked', () => {
    const built = boot({ config: DEFAULT_GATE_CONFIG });
    expect(built.watchers).toHaveLength(1);
    built.watchers[0]?.();
    built.watchers[0]?.();
    expect(built.published).toEqual([
      { event: GatePolicyChanged.name, payload: { generation: 1 } },
      { event: GatePolicyChanged.name, payload: { generation: 2 } },
    ]);
  });

  test('G149 a gate.yaml change tells the admission’s watchers, so the kernel re-asks every open stream', () => {
    const built = boot({ config: DEFAULT_GATE_CONFIG });
    let told = 0;
    built.half.provides.admission.watch?.(() => {
      told += 1;
    });
    expect(told).toBe(0);
    built.watchers[0]?.();
    expect(told).toBe(1);
    built.watchers[0]?.();
    expect(told).toBe(2);
  });
});

describe('a device-grant change in the built daemon', () => {
  /** One admitted-or-refused ask for a device, which is when Gate binds the provider. */
  const ask = (built: ReturnType<typeof boot>, device: string): void => {
    built.half.provides.admission.admit({
      table: 'route',
      descriptor: descriptor(),
      request: request({ device }),
      params: new Map(),
    });
  };

  test('G149 a device’s grant change tells the admission’s watchers, with no gate.yaml change', () => {
    const devices = new FakeDeviceProvider();
    devices.enrol(holder('d1'));
    const built = boot({ config: DEFAULT_GATE_CONFIG, credentials: { device: devices } });
    let told = 0;
    built.half.provides.admission.watch?.(() => {
      told += 1;
    });
    ask(built, 'd1');
    expect(told).toBe(0);
    devices.narrow(holder('d1'), LIMITED_DEVICE_GRANTS);
    expect(told).toBe(1);
    devices.revoke(holder('d1'));
    expect(told).toBe(2);
    expect(built.published).toEqual([]);
  });

  test('G149 a provider is followed once, however many calls ask for it', () => {
    const devices = new FakeDeviceProvider();
    devices.enrol(holder('d1'));
    const built = boot({ config: DEFAULT_GATE_CONFIG, credentials: { device: devices } });
    let told = 0;
    built.half.provides.admission.watch?.(() => {
      told += 1;
    });
    for (let i = 0; i < 3; i += 1) ask(built, 'd1');
    devices.revoke(holder('d1'));
    expect(told).toBe(1);
  });

  test('G149 a replaced provider’s notices stop and the new one’s start', () => {
    const first = new FakeDeviceProvider();
    const second = new FakeDeviceProvider();
    first.enrol(holder('d1'));
    second.enrol(holder('d1'));
    const built = boot({ config: DEFAULT_GATE_CONFIG, credentials: { device: first } });
    let told = 0;
    built.half.provides.admission.watch?.(() => {
      told += 1;
    });
    ask(built, 'd1');
    built.credentials.device = second;
    ask(built, 'd1');
    first.revoke(holder('d1'));
    expect(told).toBe(0);
    second.revoke(holder('d1'));
    expect(told).toBe(1);
  });

  test('G149 a stopped provider and a daemon stop both drop the subscription', async () => {
    const devices = new FakeDeviceProvider();
    devices.enrol(holder('d1'));
    const built = boot({ config: DEFAULT_GATE_CONFIG, credentials: { device: devices } });
    let told = 0;
    built.half.provides.admission.watch?.(() => {
      told += 1;
    });
    ask(built, 'd1');
    delete built.credentials.device;
    ask(built, 'd1');
    devices.narrow(holder('d1'), LIMITED_DEVICE_GRANTS);
    expect(told).toBe(0);

    built.credentials.device = devices;
    ask(built, 'd1');
    for (const stop of built.stops) await stop();
    devices.revoke(holder('d1'));
    expect(told).toBe(0);
  });
});
