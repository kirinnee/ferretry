/**
 * The settings pages that share the person's own save (`ConfigPort.writeAsOwner`), from a phone that is asked for no unlock
 * (what a pairing code for a phone gives): a switch that LOOSENS asks for the passkey before anything is written; Cancel (no
 * passkey, nothing sent again) leaves the file as it was with nothing waiting; the same press with the passkey is in effect at
 * once; a TIGHTENING asks nothing.
 *
 * Real: the page's own daemon half and its handler, the kernel's config writer with its judge, Gate's PRODUCTION admission and
 * Access's step-up service with real passkey ceremonies. Stand-ins: the other plugins, the disk (memory), the connector's listener.
 * The budget and the agent controls have the same rows in their own files (`budget-field-save`, `agent-control-field-save`).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { StubAsksV2Store } from '../../../../asks/contract/testing/v2.ts';
import { FakeSealedDocuments, FakeVault } from '../../../../vault/contract/testing/index.ts';
import type { CallContext } from '@ferretry/kernel/contract';
import { config, runInCall, scopedLog, state } from '@ferretry/kernel/host';
import type { DaemonImplementation } from '@ferretry/kernel/manifest';
import { device, fixedClock, type TestHost, testHost } from '@ferretry/kernel/testing';
import { fakeConversation } from '../../../../../plugins/conversation/contract/testing/index.ts';
import { instantFromEpochMs } from '@ferretry/std';
import { FakeFerrets } from '../../../../ferrets/contract/testing/index.ts';
import { daemonImplementations } from '../../../../kernel/src/generated/plugins.ts';
import { stepUpProvider } from '../../../../../plugins/access/daemon/step-up-provider.ts';
import { fixture, passkeyStepUp, phone } from '../../../../../plugins/access/tests/support/daemon/step-up-fixture.ts';
import { DEFAULT_GATE_CONFIG, FULL_DEVICE_GRANTS, STEP_UP_ACTS } from '../../../contract/index.ts';
import { FakeDeviceProvider, FakeFerretBearers, FakeGate, holder } from '../../../contract/testing/index.ts';
import { GateAdmission } from '../../../daemon/lib/api/admission.ts';
import { FailClosedStepUps } from '../../../daemon/lib/step-up/witness.ts';

const NOW = '2026-12-22T12:00:00.000Z';
const NOW_MS = Date.parse(NOW);

const hosts: TestHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
});

interface Page {
  readonly plugin: string;
  readonly file: string;
  readonly method: 'PATCH' | 'PUT';
  readonly path: string;
  readonly off: string;
  readonly on: string;
  readonly body: (on: boolean) => unknown;
  readonly isOn: (file: any) => boolean;
}

const PAGES: readonly Page[] = [
  {
    plugin: 'warden',
    file: 'warden.yaml',
    method: 'PATCH',
    path: '/v1/warden/config',
    off: 'enabled: false\n',
    on: 'enabled: true\n',
    body: on => ({ enabled: on }),
    isOn: file => file.enabled === true,
  },
  {
    plugin: 'connector',
    file: 'connector.yaml',
    method: 'PUT',
    path: '/v1/connector',
    off: 'enabled: false\n',
    on: 'enabled: true\n',
    body: on => ({ enabled: on }),
    isOn: file => file.enabled === true,
  },
  {
    plugin: 'connections',
    file: 'connections.yaml',
    method: 'PUT',
    path: '/v1/tunnel',
    off: 'tunnel:\n  enabled: false\n',
    on: 'tunnel:\n  enabled: true\n',
    body: on => ({ enabled: on }),
    isOn: file => file.tunnel?.enabled === true,
  },
  {
    plugin: 'accounts',
    file: 'accounts.yaml',
    method: 'PUT',
    path: '/v1/accounts/docker-sign-in',
    off: 'dockerSignIn: false\n',
    on: 'dockerSignIn: true\n',
    body: on => ({ enabled: on }),
    isOn: file => file.dockerSignIn === true,
  },
];

/** The page's real half, each handler run inside its own call as the real daemon runs it, so the writer's judge knows who asks. */
function halfOf(id: string): DaemonImplementation<any> {
  const found = daemonImplementations.find(implementation => implementation.manifest.id === id);
  const build = found?.build;
  if (found === undefined || build === undefined) throw new Error(`the generated registry has no ${id} half`);
  // The connector's tools act through routes of plugins that are not loaded here; its switch needs none of them.
  const { delegate: _delegate, ...permissions } = found.manifest.permissions ?? {};
  return {
    ...found,
    manifest: { ...found.manifest, permissions },
    build: (ctx: Parameters<typeof build>[0]) => {
      const built = build(ctx) as { readonly routes?: Readonly<Record<string, (call: CallContext) => unknown>> };
      const routes = Object.entries(built.routes ?? {}).map(([key, handler]) => [
        key,
        async (call: CallContext) =>
          await runInCall({ actor: 'owner-tools', standing: call }, async () => await handler(call)),
      ]);
      return { ...built, routes: Object.fromEntries(routes) } as never;
    },
  } as DaemonImplementation<any>;
}

/** A settings file as the writer leaves it: its schema line first. */
const written = (page: Pick<Page, 'file'>, lines: string): string =>
  `# yaml-language-server: $schema=.schema/${page.file.replace('.yaml', '.json')}\n\n${lines}`;

async function machine(page: Pick<Page, 'plugin' | 'file'> & Partial<Page>, seed: string) {
  const access = fixture({ window: { minutes: 0 }, nowMs: NOW_MS, settings: {}, unlockOn: () => false });
  const subject = { deviceId: phone.deviceId, appSession: `session-${phone.deviceId}` };
  access.registry.open(subject);
  const ceremony = await passkeyStepUp(access, subject);
  const devices = new FakeDeviceProvider();
  devices.enrol(holder(phone.deviceId), FULL_DEVICE_GRANTS, instantFromEpochMs(NOW_MS + 3_600_000));
  const witness = stepUpProvider(() => access.service);
  const gate = new GateAdmission({
    tokens: () => ({
      admin: 'admin-token-for-tests-0000000000000000000000',
      warden: 'warden-token-for-tests-00000000',
    }),
    ferrets: () => new FakeFerretBearers(),
    devices: () => devices,
    members: () => undefined,
    policy: () => DEFAULT_GATE_CONFIG,
    remedies: () => undefined,
    stepUps: new FailClosedStepUps(() => witness),
    now: () => instantFromEpochMs(NOW_MS),
    refused: () => undefined,
    recorded: () => undefined,
    clientName: 'fy',
  });

  const half = halfOf(page.plugin);
  const defs = half.manifest.data?.config ?? [];
  const fs = state.createMemoryHostFs();
  const files = config.createConfigFiles({
    home: '/home/fy',
    defs: defs.map((def: never) => ({ plugin: page.plugin, def })),
    fs,
    clock: fixedClock(NOW),
    log: scopedLog(() => {}, 'test'),
    binary: 'fy',
    judge: config.configWriteJudge(() => gate),
  });
  const path = `/home/fy/config/${page.file}`;
  await fs.writeAtomic(path, written(page, seed), 0o600);
  await files.reload();

  const host = await testHost({
    plugins: [half],
    clock: fixedClock(NOW),
    gate,
    configPorts: plugin => files.port(plugin),
    fakes: {
      gate: new FakeGate(),
      ferrets: new FakeFerrets(),
      conversation: fakeConversation(),
      vault: new FakeVault(),
      asks: new StubAsksV2Store().view(page.plugin),
      sealed: new FakeSealedDocuments(),
    },
    hostFacts: { platform: 'linux' } as never,
    fetch: () => new Response('{}', { status: 503 }),
    publicDoor: { open: async () => ({ port: 41_999, close: async () => undefined }) },
  });
  hosts.push(host);

  const def = defs.find((each: { readonly file?: string }) => each.file === page.file);
  return {
    press: async (on: boolean) =>
      await host.request(page.method ?? 'PUT', page.path ?? '', { as: device(phone.deviceId), body: page.body?.(on) }),
    call: async (method: 'GET' | 'PATCH' | 'PUT', path: string, body?: unknown) =>
      await host.request(method, path, { as: device(phone.deviceId), ...(body === undefined ? {} : { body }) }),
    /** The person gives the passkey the refusal asked for. */
    prove: async () => await ceremony(STEP_UP_ACTS.loosenConfig),
    /** What the daemon goes by, the text on disk, and how many changes wait for the owner. */
    now: async () => ({
      on: page.isOn?.(files.port(page.plugin).file(def) ?? {}),
      text: await fs.readText(path),
      waiting: files.writer().held().length,
    }),
  };
}

for (const page of PAGES)
  describe(`${page.method} ${page.path} from a phone`, () => {
    test('a loosening asks for the passkey first, and Cancel changes nothing', async () => {
      const m = await machine(page, page.off);

      const asked = await m.press(true);

      expect([asked.status, asked.json<{ code?: string }>().code]).toEqual([403, 'grant_step_up_required']);
      expect(asked.json<{ demand: unknown }>().demand).toMatchObject({ axis: 'configure', act: 'loosen-config' });
      expect(await m.now()).toEqual({ on: false, text: written(page, page.off), waiting: 0 });
    });

    test('the same press with the passkey is in effect at once, and nothing waits', async () => {
      const m = await machine(page, page.off);
      await m.press(true);
      await m.prove();

      const saved = await m.press(true);

      expect([saved.status, saved.status === 200 ? '' : saved.body]).toEqual([200, '']);
      expect(await m.now()).toEqual({ on: true, text: written(page, page.on), waiting: 0 });
    });

    test('one passkey is one change: switched off again, the next ON asks anew', async () => {
      const m = await machine(page, page.off);
      await m.prove();
      expect((await m.press(true)).status).toBe(200);
      expect((await m.press(false)).status).toBe(200);

      const again = await m.press(true);

      expect(again.status).toBe(403);
      expect(await m.now()).toEqual({ on: false, text: written(page, page.off), waiting: 0 });
    });

    test('a tightening asks nothing', async () => {
      const m = await machine(page, page.on);

      const saved = await m.press(false);

      expect([saved.status, saved.status === 200 ? '' : saved.body]).toEqual([200, '']);
      expect(await m.now()).toEqual({ on: false, text: written(page, page.off), waiting: 0 });
    });
  });

describe('the two pages of the same save that loosen nothing', () => {
  test('Lessons: what a new ferret is told is saved at once, without a passkey', async () => {
    const m = await machine({ plugin: 'lessons', file: 'lessons.yaml' }, 'passiveDefault: false\n');

    const saved = await m.call('PATCH', '/v1/lessons/config', { passiveDefault: true });

    expect([saved.status, saved.json<{ passiveDefault?: boolean }>().passiveDefault]).toEqual([200, true]);
    expect((await m.now()).waiting).toBe(0);
  });

  test('Writing: the prompt is saved at once, without a passkey', async () => {
    const m = await machine({ plugin: 'writing', file: 'writing.yaml' }, 'prompt: Short sentences.\n');
    const { etag } = (await m.call('GET', '/v1/writing')).json<{ etag: string }>();

    const saved = await m.call('PUT', '/v1/writing', { text: 'Plain words.', etag });

    expect([saved.status, saved.json<{ text?: string; inEffect?: boolean }>()]).toMatchObject([
      200,
      { text: 'Plain words.', inEffect: true },
    ]);
    expect((await m.now()).waiting).toBe(0);
  });
});
