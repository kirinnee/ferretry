import { describe, expect, test } from 'bun:test';
import {
  BUS_HEARTBEAT_RANGE,
  BUS_LIMITS,
  BUS_PROTOCOL,
  type HelloFrame,
  type ProcessEpoch,
  type ProcessKind,
} from '../../../contract/bus/index.ts';
import { backoffMs, counts, exitSentence, HostedBudget, type RunEnd } from '../../../host/hosted/lib/budget.ts';
import { confineHostMethods, grantsFor, hostMethodsFor } from '../../../host/hosted/lib/grants.ts';
import { admitHello, type HelloContext } from '../../../host/hosted/lib/hello.ts';
import {
  HOSTED_KINDS,
  hostedKindFor,
  hostedKindForWord,
  kindHeartbeats,
  sizedKind,
  unsoundKind,
  type HostedKind,
} from '../../../host/hosted/lib/kinds.ts';
import {
  decodeLaunched,
  encodeLaunched,
  HOSTED_ENVIRONMENT,
  planLaunch,
  scopeCommand,
  sliceName,
  unconfinedSentence,
} from '../../../host/hosted/lib/launch.ts';
import { fixedClock } from '../../../testing/clock.ts';
import { BUILD, INSTANCE, OWNER, TAILS } from './rig.ts';

const launched = {
  identity: { kind: TAILS.kind, owner: OWNER, instance: INSTANCE, epoch: 7 as ProcessEpoch },
  build: BUILD,
};
const hello = (over: Partial<HelloFrame> = {}): HelloFrame => ({
  t: 'hello',
  protocol: BUS_PROTOCOL,
  build: BUILD,
  identity: launched.identity,
  ...over,
});
const context = (over: Partial<HelloContext> = {}): HelloContext => ({
  launched,
  kind: TAILS,
  grants: { roots: [], masks: false, state: [] },
  hostMethods: ['state.read'],
  budget: { crashes: 1, of: 3, windowMs: 600_000 },
  parked: false,
  ...over,
});
const refusal = (frame: HelloFrame, over: Partial<HelloContext> = {}): string | undefined => {
  const admission = admitHello(frame, context(over));
  return admission.ok ? undefined : admission.code;
};

describe('a helper on a small computer', () => {
  const GIB = 1024 ** 3;
  test('takes an eighth of the memory at most, its soft edge in the same proportion, and stays sound', () => {
    const small = sizedKind(TAILS, 12 * GIB);
    expect(small.memoryMaxBytes).toBe(1.5 * GIB);
    expect(small.memoryHighBytes).toBe(Math.floor(1.5 * GIB * (TAILS.memoryHighBytes / TAILS.memoryMaxBytes)));
    expect(unsoundKind(small)).toBeUndefined();
  });

  test('keeps the measured numbers on a large one, and is never squeezed below 1 GiB, more than it was measured to use', () => {
    expect(sizedKind(TAILS, 64 * GIB)).toBe(TAILS);
    for (const computer of [2, 4, 8]) expect(sizedKind(TAILS, computer * GIB).memoryMaxBytes).toBe(GIB);
  });
});

describe('the kinds the host registers', () => {
  test('every registered kind is sound: its beat is in the bus range and its lanes always leave stop a slot', () => {
    expect(HOSTED_KINDS.map(unsoundKind)).toEqual([undefined, undefined]);
    expect(TAILS.lanes.send).toBeLessThan(BUS_LIMITS.maxInFlightPerCaller);
  });

  test('each way a kind can be unsound names the kind and the reason', () => {
    const bad = (over: Partial<HostedKind>): string | undefined => unsoundKind({ ...TAILS, ...over });
    expect(bad({ heartbeat: { heartbeatMs: BUS_HEARTBEAT_RANGE.heartbeatMs.min - 1, missedBeats: 5 } })).toContain(
      'beat interval',
    );
    expect(bad({ heartbeat: { heartbeatMs: BUS_HEARTBEAT_RANGE.heartbeatMs.max + 1, missedBeats: 5 } })).toContain(
      'beat interval',
    );
    expect(bad({ heartbeat: { heartbeatMs: 1000, missedBeats: BUS_HEARTBEAT_RANGE.missedBeats.min - 1 } })).toContain(
      'missed-beat',
    );
    expect(bad({ heartbeat: { heartbeatMs: 1000, missedBeats: BUS_HEARTBEAT_RANGE.missedBeats.max + 1 } })).toContain(
      'missed-beat',
    );
    expect(bad({ lanes: { send: 8, translate: 8, stop: 4 } })).toContain('starve stop');
    expect(bad({ memoryHighBytes: TAILS.memoryMaxBytes })).toContain('MemoryHigh');
  });

  test('a word and a kind find their registration; an unknown one finds none', () => {
    expect(hostedKindForWord('tails')).toBe(TAILS);
    expect(hostedKindForWord('work')?.word).toBe('work');
    expect(hostedKindForWord('daemon')).toBeUndefined();
    expect(hostedKindForWord(undefined)).toBeUndefined();
    expect(hostedKindFor(TAILS.kind)).toBe(TAILS);
    expect(hostedKindFor('nothing' as ProcessKind)).toBeUndefined();
  });

  test('the bus asks the registry for a kind’s beat, and an unregistered kind gets the defaults', () => {
    expect(kindHeartbeats.heartbeatFor(TAILS.kind)).toEqual(TAILS.heartbeat);
    expect(kindHeartbeats.heartbeatFor('other' as ProcessKind)).toEqual({
      heartbeatMs: BUS_LIMITS.heartbeatMs,
      missedBeats: BUS_LIMITS.missedBeats,
    });
  });
});

describe('the crash budget of a hosted process', () => {
  const ends: readonly RunEnd[] = [
    { cause: 'asked' },
    { cause: 'exit', code: 3 },
    { cause: 'missed-beats' },
    { cause: 'unwell' },
    { cause: 'overflow' },
    { cause: 'refused' },
    { cause: 'broke-the-wire' },
  ];

  test('only an end the host asked for is free: overflow and a refused hello count on purpose', () => {
    expect(ends.map(counts)).toEqual([false, true, true, true, true, true, true]);
  });

  test('every end has a fixed host sentence, and the exit code is named in one', () => {
    const sentences = ends.map(exitSentence);
    expect(new Set(sentences).size).toBe(ends.length);
    expect(sentences[1]).toContain('(3)');
  });

  test('the third crash in ten minutes parks; an asked stop never moves it', async () => {
    const clock = fixedClock();
    const budget = new HostedBudget(() => clock.nowMs());
    expect(budget.record({ cause: 'asked' }).next).toBe('stopped');
    expect(budget.lastExit).toEqual({ code: 'asked', counted: false, sentence: exitSentence({ cause: 'asked' }) });
    expect(budget.record({ cause: 'exit', code: 1 }).next).toBe('restarting');
    expect(budget.lastExit?.code).toBe(1);
    await clock.advance(60_000);
    expect(budget.record({ cause: 'unwell' }).next).toBe('restarting');
    expect(budget.record({ cause: 'overflow' }).next).toBe('parked');
    expect(budget.parked).toBe(true);
    expect(budget.state.crashes).toBe(3);
    budget.reset();
    expect(budget.parked).toBe(false);
  });

  test('the wait before a restart is 1 s, doubles and stops at 30 s', () => {
    expect([0, 1, 2, 3, 5, 6, 40].map(backoffMs)).toEqual([1_000, 1_000, 2_000, 4_000, 16_000, 30_000, 30_000]);
  });
});

describe('what the owner’s manifest hands a hosted process', () => {
  test('only own method and handler registrations survive, and the result has no inherited names', () => {
    // Arrange
    const method = { effect: 'none' as const };
    const handler = async () => ({ ok: true as const, value: null });
    const declaration = { hostMethods: ['state.read'] };

    // Act
    const inheritedMethod = confineHostMethods(declaration, Object.create({ 'state.read': method }), {
      'state.read': handler,
    });
    const inheritedHandler = confineHostMethods(
      declaration,
      { 'state.read': method },
      Object.create({ 'state.read': handler }),
    );
    const own = confineHostMethods(declaration, { 'state.read': method }, { 'state.read': handler });

    // Assert
    expect(inheritedMethod.methods['state.read']).toBeUndefined();
    expect(inheritedHandler.handlers['state.read']).toBeUndefined();
    expect(own.methods['state.read']).toBe(method);
    expect(own.handlers['state.read']).toBe(handler);
    expect(Object.getPrototypeOf(own.methods)).toBeNull();
    expect(Object.getPrototypeOf(own.handlers)).toBeNull();
  });

  test('nothing by default: no host method, no root, no state, no masks', () => {
    expect(hostMethodsFor({})).toEqual([]);
    expect(grantsFor({})).toEqual({ roots: [], masks: false, state: [] });
  });

  test('a host method is named by the owner, exists, and is held to the permission it needs', () => {
    const named = ['fetch', 'spawn', 'secret.use', 'state.read', 'events.emit', 'nonsense'];
    expect(hostMethodsFor({ hostMethods: named })).toEqual(['events.emit', 'state.read']);
    expect(
      hostMethodsFor({
        hostMethods: named,
        permissions: { network: ['api.example.test'], spawn: ['git'], secrets: ['TOKEN'] },
      }),
    ).toEqual(['fetch', 'spawn', 'secret.use', 'events.emit', 'state.read']);
    expect(hostMethodsFor({ hostMethods: ['fetch'], permissions: { network: [] } })).toEqual([]);
  });

  test('roots, state and masks pass through as the host resolved them', () => {
    const roots = [{ name: 'fleet', path: '/x', access: 'read' }] as const;
    const state = [{ name: 'log', path: '/y' }];
    expect(grantsFor({ roots, state, masks: true })).toEqual({ roots, state, masks: true });
  });
});

describe('the hello', () => {
  test('a matching hello is welcomed with the kind’s limits, the grants, the methods and the budget', () => {
    const admission = admitHello(hello(), context());
    expect(admission.ok).toBe(true);
    if (!admission.ok) return;
    expect(admission.welcome.protocol).toBe(BUS_PROTOCOL);
    expect(admission.welcome.hostMethods).toEqual(['state.read']);
    expect(admission.welcome.budget.crashes).toBe(1);
    expect(admission.welcome.limits).toEqual({ ...BUS_LIMITS, ...TAILS.heartbeat });
  });

  test('every refusal, in the order that names the most basic mismatch first', () => {
    const identity = launched.identity;
    expect(refusal(hello(), { parked: true })).toBe('parked');
    expect(refusal(hello({ protocol: 2 as typeof BUS_PROTOCOL }))).toBe('protocol-mismatch');
    expect(refusal(hello({ identity: { ...identity, kind: 'work' as ProcessKind } }))).toBe('unknown-process');
    expect(refusal(hello({ identity: { ...identity, owner: 'codex' as typeof OWNER } }))).toBe('unknown-process');
    expect(refusal(hello({ identity: { ...identity, instance: 'blue' as typeof INSTANCE } }))).toBe('unknown-process');
    expect(refusal(hello({ identity: { ...identity, epoch: 6 as ProcessEpoch } }))).toBe('stale-epoch');
    expect(refusal(hello({ identity: { ...identity, epoch: 8 as ProcessEpoch } }))).toBe('unknown-process');
    expect(refusal(hello({ build: 'c'.repeat(64) as typeof BUILD }))).toBe('build-mismatch');
    expect(refusal(hello({ protocol: 2 as typeof BUS_PROTOCOL, build: 'c'.repeat(64) as typeof BUILD }))).toBe(
      'protocol-mismatch',
    );
  });
});

describe('how a hosted process is launched', () => {
  const base = {
    kind: TAILS,
    launched,
    executable: ['/opt/fyd'],
    product: 'ferretry',
    platform: 'linux' as const,
    userManager: true,
    environment: { PATH: '/usr/bin', XDG_RUNTIME_DIR: '/run/user/1000' },
  };

  test('on Linux with a proven manager it runs in a scope in its own slice, with S4’s four limits', () => {
    const plan = planLaunch(base);
    expect(plan.executable).toEqual(['/opt/fyd']);
    expect(plan.confinement).toEqual({ kind: 'scope', slice: 'ferretry_tails.slice' });
    expect(plan.argv).toEqual([
      'systemd-run',
      '--user',
      '--scope',
      '--quiet',
      '--collect',
      '--slice=ferretry_tails.slice',
      `--property=MemoryHigh=${TAILS.memoryHighBytes}`,
      `--property=MemoryMax=${TAILS.memoryMaxBytes}`,
      '--property=TasksMax=512',
      '--property=CPUWeight=100',
      '--',
      '/opt/fyd',
      'tails',
    ]);
    expect(scopeCommand(base).at(-1)).toBe('--');
  });

  test('the environment is the base plus one identity variable that decodes back to what was launched', () => {
    const plan = planLaunch(base);
    expect(Object.keys(plan.env).sort()).toEqual(['PATH', HOSTED_ENVIRONMENT, 'XDG_RUNTIME_DIR'].sort());
    const decoded = decodeLaunched(plan.env[HOSTED_ENVIRONMENT]);
    expect(decoded).toEqual({ ok: true, launched });
  });

  test('without a manager it runs unconfined and says why; macOS is a stub with its own sentence', () => {
    const linux = planLaunch({ ...base, userManager: false });
    expect(linux.executable).toEqual(['/opt/fyd']);
    expect(linux.argv).toEqual(['/opt/fyd', 'tails']);
    expect(linux.confinement).toEqual({ kind: 'none', sentence: unconfinedSentence('linux') });
    expect(unconfinedSentence('linux')).toContain('systemd');
    const mac = planLaunch({ ...base, platform: 'darwin', userManager: true });
    expect(mac.argv).toEqual(['/opt/fyd', 'tails']);
    expect(mac.confinement).toEqual({ kind: 'none', sentence: unconfinedSentence('darwin') });
    expect(unconfinedSentence('darwin')).toContain('launchd');
    expect(unconfinedSentence('win32')).toContain('win32');
  });

  test('a product name is made to fit a unit name', () => {
    expect(sliceName('fy-5.0 x', 'tails')).toBe('fy_5_0_x_tails.slice');
  });

  test('an identity the daemon did not write is refused with a sentence, never a throw', () => {
    const wrong = (text: string | undefined): string | undefined => {
      const decoded = decodeLaunched(text);
      return decoded.ok ? undefined : decoded.sentence;
    };
    expect(wrong(undefined)).toContain('started by the daemon');
    expect(wrong('{not json')).toContain('could not be read');
    expect(wrong(JSON.stringify({ kind: 'tails' }))).toContain('could not be read');
    expect(wrong(encodeLaunched(launched).replace(BUILD, 'zz'))).toContain('could not be read');
  });
});
