/** S-2: real Logins + production Gate admission + Access's real proof registry. No provider calls. */
import { afterEach, expect, test } from 'bun:test';
import { device, fixedClock, type TestHost, testHost } from '@ferretry/kernel/testing';
import { FakeFerrets } from '../../../../ferrets/contract/testing/index.ts';
import { instantFromEpochMs } from '@ferretry/std';
import type { ConfigDef, RouteHandler } from '@ferretry/kernel/contract';
import {
  config as kernelConfig,
  currentActor,
  currentStanding,
  runInCall,
  state as kernelState,
} from '@ferretry/kernel/host';
import type { DaemonImplementation } from '@ferretry/kernel/manifest';
import { ENDPOINTS_CONFIG, LOGINS_CONFIG } from '../../../../../plugins/logins/contract/index.ts';
import { daemonImplementations } from '../../../../kernel/src/generated/plugins.ts';
import { FakeVault } from '../../../../vault/contract/testing/index.ts';
import { stepUpProvider } from '../../../../../plugins/access/daemon/step-up-provider.ts';
import { fixture, passkeyStepUp, phone } from '../../../../../plugins/access/tests/support/daemon/step-up-fixture.ts';
import {
  DEFAULT_GATE_CONFIG,
  DEFAULT_GATE_SECURITY,
  FULL_DEVICE_GRANTS,
  STEP_UP_ACTS,
} from '../../../contract/index.ts';
import { FakeDeviceProvider, FakeFerretBearers, FakeGate, holder } from '../../../contract/testing/index.ts';
import { GateAdmission } from '../../../daemon/lib/api/admission.ts';
import { FailClosedStepUps } from '../../../daemon/lib/step-up/witness.ts';

const NOW = Date.parse('2026-11-01T12:00:00Z');
const loginCollection = LOGINS_CONFIG;
if (loginCollection.shape !== 'collection') throw new Error('Logins must declare a collection');
const endpointCollection = ENDPOINTS_CONFIG;
if (endpointCollection.shape !== 'collection') throw new Error('Endpoints must declare a collection');
const hosts: TestHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
});

async function machine(perAct = false, withRuntimes = false, locks = false) {
  let beforeLoginWrite: (() => Promise<void>) | undefined;
  const access = fixture({
    nowMs: NOW,
    // Gate asks ACCESS whether this device must unlock (`unlockRequired`), so the machine that locks is set up there:
    // the machine asks devices to unlock on opening, and this phone unlocked a moment ago (a restored ledger entry).
    settings: {
      stepUpOnActions: perAct,
      stepUpWindowMinutes: perAct ? 0 : 15,
      unlockOnOpen: locks,
      unlockValidityHours: 1,
    },
    window: { minutes: perAct ? 0 : 15 },
    ...(locks
      ? { unlocks: { read: async () => new Map([[phone.deviceId, NOW - 1_000]]), write: async () => undefined } }
      : {}),
  });
  await access.service.restore();
  const subject = { deviceId: phone.deviceId, appSession: `session-${phone.deviceId}` };
  access.registry.open(subject);
  const devices = new FakeDeviceProvider();
  devices.enrol(holder(phone.deviceId), FULL_DEVICE_GRANTS, instantFromEpochMs(NOW + 3_600_000));
  const gate = new GateAdmission({
    tokens: () => ({
      admin: 'admin-token-for-tests-0000000000000000000000',
      warden: 'warden-token-for-tests-000000000000000000000',
    }),
    ferrets: () => new FakeFerretBearers(),
    devices: () => devices,
    members: () => undefined,
    policy: () => ({
      ...DEFAULT_GATE_CONFIG,
      security: {
        ...DEFAULT_GATE_SECURITY,
        unlockOnOpen: locks,
        stepUpOnActions: perAct,
        stepUpWindowMinutes: perAct ? 0 : 15,
      },
    }),
    remedies: () => undefined,
    stepUps: new FailClosedStepUps(() => stepUpProvider(() => access.service)),
    now: () => instantFromEpochMs(NOW),
    refused: () => undefined,
    recorded: () => undefined,
    clientName: 'fy',
  });
  const logins = daemonImplementations.find(half => half.manifest.id === 'logins');
  if (logins === undefined) throw new Error('missing Logins daemon');
  const runtimes = daemonImplementations.find(half => half.manifest.id === 'runtimes');
  if (runtimes === undefined) throw new Error('missing Runtimes daemon');
  const plugins = withRuntimes ? [logins, runtimes] : [logins];
  const lines: string[] = [];
  const log = {
    debug: () => undefined,
    info: (line: string) => void lines.push(line),
    warn: (line: string) => void lines.push(line),
    error: () => undefined,
    child: () => log,
  };
  // The actual kernel writer and its ambient-call judge, over synthetic storage. No config-port stand-in.
  const fs = kernelState.createMemoryHostFs();
  const files = kernelConfig.createConfigFiles({
    home: '/fixture/fy',
    fs,
    clock: fixedClock(instantFromEpochMs(NOW)),
    log,
    binary: 'fy',
    defs: plugins.flatMap(plugin =>
      (plugin.manifest.data?.config ?? []).map((def: ConfigDef) => ({ plugin: plugin.manifest.id, def })),
    ),
    judge: input => gate.judgeConfigWrite({ ...input, actor: currentActor(), standing: currentStanding() }) === 'apply',
  });
  await files.reload();
  const realConfig = plugins.map((plugin): DaemonImplementation<any> => {
    const build = plugin.build;
    if (build === undefined) throw new Error('missing daemon build');
    return {
      ...plugin,
      build: ctx => {
        const port = files.port(plugin.manifest.id);
        const half = build({
          ...ctx,
          kernel: {
            ...ctx.kernel,
            config: {
              ...port,
              writeAsCaller: async (...args: Parameters<typeof port.writeAsCaller>) => {
                if (plugin.manifest.id === 'logins') {
                  const interleave = beforeLoginWrite;
                  beforeLoginWrite = undefined;
                  await interleave?.();
                }
                return await port.writeAsCaller(...args);
              },
            },
          },
        });
        return {
          ...half,
          routes: Object.fromEntries(
            (Object.entries(half.routes ?? {}) as [string, RouteHandler][]).map(([key, handler]) => [
              key,
              (call: Parameters<typeof handler>[0]) =>
                runInCall({ actor: 'owner-viewer', standing: call }, () => handler(call)),
            ]),
          ),
        };
      },
    };
  });
  const host = await testHost({
    plugins: realConfig,
    fakes: { gate: new FakeGate(), vault: new FakeVault(), ferrets: new FakeFerrets() },
    gate,
    config: {},
    clock: fixedClock(instantFromEpochMs(NOW)),
    ownerHome: '/fixture/person',
    executables: [],
    spawn: () => ({ code: 0, stdout: '', stderr: '' }) as never,
  });
  hosts.push(host);
  const confirm = () => access.registry.grant(subject, NOW - 1_000, false);
  const prove = (id?: string, act: Parameters<typeof access.registry.grant>[3] = STEP_UP_ACTS.loosenConfig) =>
    access.registry.grant(subject, NOW - 1_000, true, act, id);
  return {
    host,
    confirm,
    prove,
    files,
    lines,
    gate,
    devices,
    access,
    subject,
    diskSnapshot: () => new Map(fs.snapshot()),
    interleaveBeforeLoginWrite: (action: () => Promise<void>) => {
      beforeLoginWrite = action;
    },
  };
}

const as = { as: device(phone.deviceId) } as const;
const change = {
  kind: 'login.add',
  id: 'claude-anthropic-api-key',
  harness: 'claude-code',
  store: 'environment',
  preset: 'anthropic-api-key',
  env: { ANTHROPIC_API_KEY: '${secret:ANTHROPIC_API_KEY}' },
};
async function stage(m: Awaited<ReturnType<typeof machine>>, body: unknown = change) {
  m.confirm();
  const response = await m.host.request('POST', '/v1/logins/changes', { ...as, body });
  expect([response.status, response.status === 200 ? '' : response.body]).toEqual([200, '']);
  return response.json<{ id: string }>().id;
}
const apply = (host: TestHost, id: string) =>
  host.request('POST', `/v1/logins/changes/${id}/apply`, { ...as, body: {} });

for (const via of ['logins', 'runtimes'] as const) {
  test(`S-2b ${via} refuses a carried reference removed after the stage check, before the writer queue`, async () => {
    const m = await machine(false, via === 'runtimes');
    const seed = await stage(m);
    m.prove(seed);
    expect((await apply(m.host, seed)).status).toBe(200);
    const edit = { kind: 'login.env', id: change.id, env: { ...change.env, EXTRA: 'plain' } };
    m.confirm();
    const staged = await m.host.request('POST', via === 'logins' ? '/v1/logins/changes' : '/v1/runtimes/proposals', {
      ...as,
      body: via === 'logins' ? edit : { change: { ...edit, kind: 'credential.env' } },
    });
    expect(staged.status).toBe(200);
    const id = staged.json<{ id: string }>().id;
    m.interleaveBeforeLoginWrite(async () => {
      expect(
        (await m.files.port('logins').writeAsCaller(loginCollection, change.id, { patch: { env: {} } })).kind,
      ).toBe('written');
    });
    m.confirm();
    const result = await m.host.request(
      'POST',
      `/v1/${via}/${via === 'logins' ? 'changes' : 'proposals'}/${id}/apply`,
      {
        ...as,
        body: {},
      },
    );
    expect(result.status).toBe(409);
    expect(m.files.port('logins').collection(loginCollection).get(change.id)).toHaveProperty('env', {});
    expect(m.files.writer().held()).toHaveLength(0);
  });
}

for (const via of ['logins', 'runtimes'] as const) {
  for (const halved of [false, true]) {
    for (const perAct of [false, true]) {
      test(`S-2b ${via} derived preset metadata requires its exact ES256 proof (per-act ${perAct}, halves ${halved})`, async () => {
        const m = await machine(perAct, via === 'runtimes');
        const provider = { id: 'ollama', model: '${secret:SYNTHETIC_PROVIDER}' };
        const endpoint = {
          label: 'Synthetic endpoint',
          ...(halved
            ? { claude: {}, codex: { codexProvider: provider } }
            : { harness: 'codex', codexProvider: provider }),
          summary: 'Synthetic local endpoint',
          group: 'self-hosted',
          docs: 'https://example.invalid/synthetic',
          verified: '2026-11-01',
          test: { kind: 'none', reason: 'No provider calls in this test' },
          quota: { source: 'none', note: 'Synthetic quota' },
        };
        const seeded = await m.files.port('logins').writeAsOwner(endpointCollection, 'synthetic', { patch: endpoint });
        expect(seeded.kind).toBe('held');
        if (seeded.kind === 'held') expect(await m.files.writer().confirm(seeded.id)).toBe(true);
        const prove = await passkeyStepUp(m.access, m.subject);
        m.confirm();
        const body = { kind: 'login.add', id: 'derived', harness: 'codex', store: 'environment', preset: 'synthetic' };
        const staged = await m.host.request(
          'POST',
          via === 'logins' ? '/v1/logins/changes' : '/v1/runtimes/proposals',
          {
            ...as,
            body: via === 'logins' ? body : { change: { ...body, kind: 'credential.add' } },
          },
        );
        expect([staged.status, staged.status === 200 ? '' : staged.body]).toEqual([200, '']);
        const id = staged.json<{ id: string }>().id;
        const land = () =>
          m.host.request('POST', `/v1/${via}/${via === 'logins' ? 'changes' : 'proposals'}/${id}/apply`, {
            ...as,
            body: {},
          });
        const before = [...m.files.port('logins').collection(loginCollection)];
        m.confirm();
        expect((await land()).status).toBe(403);
        for (const [act, subject] of [
          [STEP_UP_ACTS.addDevice, undefined],
          [STEP_UP_ACTS.loosenConfig, undefined],
          [STEP_UP_ACTS.loosenConfig, 'another-staged-change'],
        ] as const) {
          await prove(act, subject);
          const refused = await land();
          expect(refused.status).toBe(403);
          expect(refused.json()).toMatchObject({ demand: { act: 'loosen-config', subject: id } });
          expect([...m.files.port('logins').collection(loginCollection)]).toEqual(before);
          expect(m.files.writer().held()).toHaveLength(0);
        }
        // A catalogue edit after staging cannot change either the check or the held provider that lands.
        expect(
          (
            await m.files.port('logins').writeAsOwner(endpointCollection, 'synthetic', {
              patch: {
                ...(halved
                  ? { codex: { codexProvider: { id: 'ollama', model: 'plain-model' } } }
                  : { codexProvider: { id: 'ollama', model: 'plain-model' } }),
              },
            })
          ).kind,
        ).toBe('written');
        await prove(STEP_UP_ACTS.loosenConfig, id);
        expect((await land()).status).toBe(200);
        expect(m.files.port('logins').collection(loginCollection).get('derived')).toMatchObject({
          ...(halved ? { codex: { codexProvider: provider } } : { codexProvider: provider }),
        });
        expect(m.files.writer().held()).toHaveLength(0);
        const propose = async (kind: 'add' | 'env', fields: Record<string, unknown>) => {
          m.confirm();
          const change = { kind: `login.${kind}`, ...fields };
          const response = await m.host.request(
            'POST',
            via === 'logins' ? '/v1/logins/changes' : '/v1/runtimes/proposals',
            {
              ...as,
              body: via === 'logins' ? change : { change: { ...change, kind: `credential.${kind}` } },
            },
          );
          expect([response.status, response.status === 200 ? '' : response.body]).toEqual([200, '']);
          const stagedId = response.json<{ id: string }>().id;
          return {
            id: stagedId,
            land: () =>
              m.host.request('POST', `/v1/${via}/${via === 'logins' ? 'changes' : 'proposals'}/${stagedId}/apply`, {
                ...as,
                body: {},
              }),
          };
        };
        // Editing a preset login with an already-stored provider reference needs only the ordinary unlock.
        const edit = await propose('env', { id: 'derived', env: { MODEL: 'plain-model' } });
        m.confirm();
        expect((await edit.land()).status).toBe(200);
        expect(m.files.writer().held()).toHaveLength(0);
        // An edit that adds a new name still needs the exact proof, while preserving its derived provider metadata.
        const keyed = await propose('env', { id: 'derived', env: { MODEL: '${secret:SYNTHETIC_EDIT}' } });
        const beforeEdit = [...m.files.port('logins').collection(loginCollection)];
        m.confirm();
        expect((await keyed.land()).status).toBe(403);
        for (const [act, subject] of [
          [STEP_UP_ACTS.addDevice, undefined],
          [STEP_UP_ACTS.loosenConfig, undefined],
          [STEP_UP_ACTS.loosenConfig, 'another-staged-change'],
        ] as const) {
          await prove(act, subject);
          expect((await keyed.land()).status).toBe(403);
          expect([...m.files.port('logins').collection(loginCollection)]).toEqual(beforeEdit);
          expect(m.files.writer().held()).toHaveLength(0);
        }
        await prove(STEP_UP_ACTS.loosenConfig, keyed.id);
        expect((await keyed.land()).status).toBe(200);
        // The now reference-free preset's add and subsequent edit do not acquire an extra named-act requirement.
        const plain = await propose('add', { ...body, id: 'plain' });
        m.confirm();
        expect((await plain.land()).status).toBe(200);
        const plainEdit = await propose('env', { id: 'plain', env: { MODEL: 'plain-model' } });
        m.confirm();
        expect((await plainEdit.land()).status).toBe(200);
        expect(m.files.writer().held()).toHaveLength(0);
      });
    }
  }
}

for (const via of ['logins', 'runtimes'] as const) {
  for (const perAct of [false, true]) {
    for (const edit of [
      { kind: 'login.label', id: change.id, label: 'Team ${secret:SYNTHETIC_LABEL}' },
      { kind: 'login.disable', id: change.id, reason: 'Paused ${secret:SYNTHETIC_REASON}' },
      { kind: 'login.add', id: 'label-only', harness: 'claude-code', label: '${secret:SYNTHETIC_LABEL}' },
      { kind: 'login.env', id: change.id, env: { ...change.env, EXTRA: '${secret?:SYNTHETIC_OTHER}' } },
      { kind: 'login.label', id: change.id, label: '${secret?:SYNTHETIC_OTHER}' },
    ]) {
      test(`S-2b ${via} ${edit.kind} ${JSON.stringify(edit).includes('secret?') ? 'optional' : 'required'} reference requires its exact ES256 proof (per-act ${perAct})`, async () => {
        const m = await machine(perAct, via === 'runtimes');
        const seed = await stage(m);
        m.prove(seed);
        expect((await apply(m.host, seed)).status).toBe(200);
        const prove = await passkeyStepUp(m.access, m.subject);
        m.confirm();
        const staged = await m.host.request(
          'POST',
          via === 'logins' ? '/v1/logins/changes' : '/v1/runtimes/proposals',
          {
            ...as,
            body: via === 'logins' ? edit : { change: { ...edit, kind: edit.kind.replace('login.', 'credential.') } },
          },
        );
        expect([staged.status, staged.status === 200 ? '' : staged.body]).toEqual([200, '']);
        const id = staged.json<{ id: string }>().id;
        const land = () =>
          m.host.request('POST', `/v1/${via}/${via === 'logins' ? 'changes' : 'proposals'}/${id}/apply`, {
            ...as,
            body: {},
          });
        const before = [...m.files.port('logins').collection(loginCollection)];
        const beforeDisk = m.diskSnapshot();
        m.confirm();
        expect((await land()).status).toBe(403);
        expect([...m.files.port('logins').collection(loginCollection)]).toEqual(before);
        expect(m.diskSnapshot()).toEqual(beforeDisk);
        expect(m.files.writer().held()).toHaveLength(0);
        for (const [act, subject] of [
          [STEP_UP_ACTS.addDevice, undefined],
          [STEP_UP_ACTS.loosenConfig, undefined],
          [STEP_UP_ACTS.loosenConfig, 'another-staged-change'],
        ] as const) {
          await prove(act, subject);
          const refused = await land();
          expect(refused.status).toBe(403);
          expect(refused.json()).toMatchObject({
            code: 'grant_step_up_required',
            demand: { act: 'loosen-config', subject: id },
          });
          expect([...m.files.port('logins').collection(loginCollection)]).toEqual(before);
          expect(m.diskSnapshot()).toEqual(beforeDisk);
          expect(m.files.writer().held()).toHaveLength(0);
        }
        await prove(STEP_UP_ACTS.loosenConfig, id);
        const landed = await land();
        expect(landed.status).toBe(200);
        expect(landed.json()).toMatchObject(
          via === 'logins' ? { outcome: 'applied' } : { outcome: 'login-changed', result: 'applied' },
        );
        expect([...m.files.port('logins').collection(loginCollection)]).not.toEqual(before);
        expect(m.files.writer().held()).toHaveLength(0);
        // A zero-minute window first refuses at admission; an ordinary step-up then reaches the consumed stage.
        if (perAct) {
          expect((await land()).status).toBe(403);
          m.confirm();
        }
        expect((await land()).status).toBe(409);
      });
    }
  }
}

test('S-2 an unlocked device asks loosen-config before writing; declining leaves the staged login retryable', async () => {
  const m = await machine();
  const id = await stage(m);
  const response = await apply(m.host, id);
  expect(response.status).toBe(403);
  expect(response.json()).toMatchObject({
    code: 'grant_step_up_required',
    demand: { capability: 'fleet', axis: 'configure', act: 'loosen-config' },
  });
  expect(m.files.writer().held()).toHaveLength(0);
  expect(m.files.port('logins').collection(loginCollection).size).toBe(0);
  expect((await m.host.request('GET', `/v1/logins/changes/${id}`, as)).json()).toMatchObject({ state: 'pending' });
  m.prove(id);
  const added = await apply(m.host, id);
  expect([added.status, added.json()]).toEqual([200, { outcome: 'applied' }]);
  expect(m.files.writer().held()).toHaveLength(0);
  expect(m.files.port('logins').collection(loginCollection).has(change.id)).toBe(true);
  expect(m.lines).toContain(
    'config logins/claude-anthropic-api-key.yaml: the owner put a secret reference into effect (ANTHROPIC_API_KEY)',
  );
  expect((await m.host.request('GET', '/v1/logins', as)).json()).toMatchObject({ logins: [{ id: change.id }] });
});

test('S-2 a proof for another act cannot add the key reference; the right proof works once', async () => {
  const m = await machine();
  const id = await stage(m);
  m.prove(undefined, STEP_UP_ACTS.addDevice);
  expect((await apply(m.host, id)).status).toBe(403);
  expect(m.files.port('logins').collection(loginCollection).size).toBe(0);
  m.prove(id);
  expect((await apply(m.host, id)).json()).toEqual({ outcome: 'applied' });
  const next = await m.host.request('POST', '/v1/logins/changes', { ...as, body: { ...change, id: 'second' } });
  expect(next.status).toBe(200);
  expect((await apply(m.host, next.json<{ id: string }>().id)).status).toBe(403);
});

test('S-2 per-act confirmation with a zero-minute window asks for the named act first and lands on one proof', async () => {
  const m = await machine(true);
  const id = await stage(m);
  const response = await apply(m.host, id);
  expect(response.status).toBe(403);
  expect(response.json()).toMatchObject({ demand: { act: 'loosen-config' } });
  m.prove(id);
  expect((await apply(m.host, id)).json()).toEqual({ outcome: 'applied' });
});

for (const mutation of ['revoke', 'narrow', 'lock'] as const) {
  test(`S-2 an open confirmed act still holds a secret reference after device ${mutation} before the write`, async () => {
    const m = await machine(true, false, true);
    const id = await stage(m);
    m.prove(id);
    const judge = m.gate.judgeConfigWrite.bind(m.gate);
    m.gate.judgeConfigWrite = input => {
      if (mutation === 'revoke') m.devices.revoke(holder(phone.deviceId));
      else if (mutation === 'lock')
        m.access.clock.now = NOW - 1_000 + 3_600_000; // the unlock's validity lapses IN ACCESS
      else m.devices.narrow(holder(phone.deviceId), { ...FULL_DEVICE_GRANTS, fleet: { use: true, configure: false } });
      return judge(input);
    };
    expect((await apply(m.host, id)).json()).toMatchObject({ outcome: 'held' });
    // The lock is Access's own verdict: the device must unlock again, which is what Gate asks it.
    if (mutation === 'lock') expect(m.access.service.unlockRequired(m.subject)).toBe(true);
    expect(m.files.port('logins').collection(loginCollection).has(change.id)).toBe(false);
    expect(m.files.writer().held()).toHaveLength(1);
  });
}

test('S-2 a proof for staged A never applies staged B in the same app session', async () => {
  const m = await machine();
  const a = await stage(m);
  const b = await stage(m, { ...change, id: 'second' });
  m.prove(a);
  const refused = await apply(m.host, b);
  expect(refused.status).toBe(403);
  expect(refused.json()).toMatchObject({ demand: { act: 'loosen-config', subject: b } });
  expect(m.files.port('logins').collection(loginCollection).size).toBe(0);
  expect(m.files.writer().held()).toHaveLength(0);
  expect((await apply(m.host, a)).json()).toEqual({ outcome: 'applied' });
  expect((await apply(m.host, a)).status).toBe(409);
});

test('S-2 a named but unbound proof cannot apply a staged login', async () => {
  const m = await machine();
  const id = await stage(m);
  m.prove();
  expect((await apply(m.host, id)).status).toBe(403);
  expect(m.files.port('logins').collection(loginCollection).size).toBe(0);
  m.prove(id);
  expect((await apply(m.host, id)).json()).toEqual({ outcome: 'applied' });
});

test('S-2 login.env secret additions require the named proof bound to that edit', async () => {
  const m = await machine();
  const id = await stage(m);
  m.prove(id);
  expect((await apply(m.host, id)).status).toBe(200);
  const edit = await stage(m, { kind: 'login.env', id: change.id, env: { ANTHROPIC_API_KEY: '${secret:SECOND_KEY}' } });
  m.prove(undefined, STEP_UP_ACTS.addDevice);
  expect((await apply(m.host, edit)).status).toBe(403);
  expect(m.files.writer().held()).toHaveLength(0);
  m.prove(edit);
  expect((await apply(m.host, edit)).json()).toEqual({ outcome: 'applied' });
});

for (const kind of ['credential.add', 'credential.env'] as const) {
  test(`S-2 Runtimes ${kind} through the real Logins port requires its staged subject`, async () => {
    const m = await machine(false, true);
    if (kind === 'credential.env') {
      const seed = await stage(m);
      m.prove(seed);
      expect((await apply(m.host, seed)).status).toBe(200);
    }
    m.confirm();
    const staged = await m.host.request('POST', '/v1/runtimes/proposals', {
      ...as,
      body: {
        change:
          kind === 'credential.env'
            ? { kind, id: change.id, env: { ANTHROPIC_API_KEY: '${secret:SECOND_KEY}' } }
            : { ...change, kind },
      },
    });
    expect([staged.status, staged.body]).toEqual([200, expect.any(String)]);
    const id = staged.json<{ id: string }>().id;
    const applyRuntime = () => m.host.request('POST', `/v1/runtimes/proposals/${id}/apply`, { ...as, body: {} });
    m.prove(undefined, STEP_UP_ACTS.addDevice);
    expect((await applyRuntime()).status).toBe(403);
    expect(m.files.writer().held()).toHaveLength(0);
    m.prove('another-change');
    expect((await applyRuntime()).status).toBe(403);
    m.prove(id);
    const applied = await applyRuntime();
    expect([applied.status, applied.json()]).toEqual([
      200,
      expect.objectContaining({ outcome: 'login-changed', result: 'applied' }),
    ]);
    expect(m.files.writer().held()).toHaveLength(0);
  });
}

test('S-2 a bound proof minted after admission cannot be claimed by earlier work', async () => {
  const m = await machine();
  const id = await stage(m);
  m.access.registry.grant(m.subject, NOW + 1, true, STEP_UP_ACTS.loosenConfig, id);
  expect((await apply(m.host, id)).status).toBe(403);
  expect(m.files.port('logins').collection(loginCollection).size).toBe(0);
});

test('S-2 two concurrent applies spend the staged proof only once', async () => {
  const m = await machine();
  const id = await stage(m);
  m.prove(id);
  const replies = await Promise.all([apply(m.host, id), apply(m.host, id)]);
  expect(replies.filter(response => response.status === 200)).toHaveLength(1);
  expect(m.files.port('logins').collection(loginCollection).size).toBe(1);
});
