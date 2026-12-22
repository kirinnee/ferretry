import { expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost, warden } from '@ferretry/kernel/testing';
import { FerretFiles, type FerretRecord, Harnesses, Runners } from '../../../../contract/index.ts';
import { FakeHarness, FakeRunner, ferretId, T0 } from '../../../../contract/testing/index.ts';
import ferrets from '../../../../daemon/index.ts';
import manifest from '../../../../manifest.ts';

/**
 * The settings door as the kernel composes it: the route (the CLI's path) and the tool (the MCP path) over real Ferrets.
 * What only the composition can show: that both are served, that they answer the SAME thing, and that WHO MAY CHANGE WHOSE
 * ferret is Ferrets' own rule (proved with a ferret caller in `surface.test.ts` and `ferret-control.test.ts`: the test gate here
 * carries no ferret credential). The decisions behind them (queueing, applying, refusing) are proved in `ferret-settings/`.
 * This harness offers no `runtimeSwitch`, so a change is `unsupported` in the harness's words — the same on both paths.
 */

const harnessPlugin = implementDaemon(
  definePlugin({
    id: 'claude-code',
    title: 'Claude Code (fake)',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    hooks: { takes: [{ hook: Harnesses, key: 'claude-code' }] },
  }),
  { build: () => ({ hooks: { 'harnesses:claude-code': new FakeHarness() } }) },
);
const runnerPlugin = implementDaemon(
  definePlugin({
    id: 'terminals',
    title: 'Terminals (fake)',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    hooks: { takes: [{ hook: Runners, key: 'tmux' }] },
  }),
  { build: () => ({ hooks: { 'runners:tmux': new FakeRunner() } }) },
);

const record = (name: string, parent?: string): FerretRecord => ({
  ...(parent === undefined ? {} : { parent: ferretId(parent) }),
  format: 1,
  id: ferretId(name),
  name,
  role: 'lead',
  harness: 'claude-code',
  runner: 'tmux',
  folder: `/work/${name}`,
  state: 'stopped',
  createdAt: T0,
  stateAt: T0,
});

async function boot(permissive = true) {
  const first = await testHost({
    plugins: [ferrets, harnessPlugin, runnerPlugin],
    ...(permissive ? { gate: new StandInAdmission(() => ownerStanding()) } : {}),
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
  });
  for (const [name, parent] of [['f1'], ['f2'], ['f3', 'f1']] as const)
    first.state('ferrets').plant(FerretFiles, JSON.stringify(record(name, parent)), ferretId(name));
  return await first.restart();
}

test('the route and the tool are declared, audited and idempotent, and the tool carries the one input', () => {
  const route = manifest.actions.routes.find(declared => declared.key === 'POST /v1/ferrets/:ferretId/settings');
  const tool = manifest.actions.agentTools.find(declared => declared.name === 'ferret_settings');
  // The kernel's dispatcher tells Gate about every audited call after its handler settled (applied, queued or refused), so a
  // descriptor that records is a row per change, through either door, of one kind: names and ids only (docs/audit.md).
  expect(route?.audit).toEqual({ record: 'fleet.configured:ferret-settings' } as never);
  expect(tool?.audit).toEqual({ record: 'fleet.configured:ferret-settings' } as never);
  expect(manifest.actions.cli.map(verb => verb.verb)).toEqual(
    expect.arrayContaining(['ferret model <model>', 'ferret effort <level>']),
  );
});

test('a person changing a ferret whose harness offers no switch is told so, in words, on the route and the tool alike', async () => {
  const host = await boot();
  const viaRoute = await host.request('POST', '/v1/ferrets/f2/settings', { body: { model: 'haiku' } });
  expect(viaRoute.status).toBe(422);
  expect(viaRoute.json<{ code: string }>().code).toBe('runtime_control_unsupported');
  const message = viaRoute.json<{ error?: string; message?: string }>();
  const viaTool = await host.tool('ferret_settings', { model: 'haiku', ferret: 'f2' });
  expect(viaTool.isError).toBe(true);
  expect(viaTool.text).toBe(message.error ?? message.message ?? '');
  expect(viaTool.text).toContain('cannot have its model, effort or fast mode changed');
  await host.stop();
});

test('an unknown ferret is 404, a body that names nothing is 400, and a person with no ferret named gets the usage', async () => {
  const host = await boot();
  expect((await host.request('POST', '/v1/ferrets/nobody/settings', { body: { effort: 'low' } })).status).toBe(404);
  expect((await host.request('POST', '/v1/ferrets/f1/settings', { body: {} })).status).toBe(400);
  const nobody = await host.tool('ferret_settings', { effort: 'low' });
  expect(nobody.isError).toBe(true);
  expect(nobody.text).toContain('inside a ferret');
  await host.stop();
});

test('the tool is admitted exactly as the route is: an operator on fleet.configure, which a Warden is not', () => {
  const route = manifest.actions.routes.find(declared => declared.key === 'POST /v1/ferrets/:ferretId/settings');
  const tool = manifest.actions.agentTools.find(declared => declared.name === 'ferret_settings');
  expect(tool?.minimum).toBe(route?.minimum as never);
  expect(tool?.minimum).toBe('operator');
  expect(tool?.capability).toEqual(route?.capability as never);
  expect(tool?.caller).toBe(route?.caller as never);
});

test('a Warden is refused on the tool, and reaches nothing: it is no unscoped caller', async () => {
  const host = await boot(false);
  const refused = await host.tool('ferret_settings', { model: 'haiku', ferret: 'f2' }, { as: warden() });
  expect(refused.isError).toBe(true);
  // Refused at the door, not answered by the runtime control (which would have said the harness offers no switch).
  expect(refused.text).not.toContain('cannot have its model, effort or fast mode changed');
  await host.stop();
});

/**
 * The feature's own part of the one-owner design: the worker reads the registry's state as a LEVEL (`stateOf`), and
 * `ferret.changed` does nothing but wake it. A change asked while the ferret works waits; flipping the registry and sending
 * the event is the whole of what applies it.
 */
test('a waiting change is applied by the ferret.changed event alone: the feature wires the registry level and the wake', async () => {
  const { default: feature } = await import('../../../../daemon/features/ferret-settings.feature.ts');
  const calls: string[] = [];
  let state: string | undefined = 'working';
  const late: Record<string, unknown> = {
    runtimeControl: {
      check: async () => undefined,
      requestUsed: async () => false,
      takesEffortWithModel: async () => false,
      modelConfirmOpen: async () => false,
      control: async (_caller: unknown, target: string, request: { action: string }) => {
        calls.push(`${target}:${request.action}`);
      },
    },
  };
  feature.register({
    kernel: {
      identity: { binaries: { client: 'fy' } },
      clock: { sleep: async () => new Promise<void>(() => undefined) },
    },
    log: { warn: () => undefined },
    late,
    ready: async () => undefined,
    resolveFerret: (reference: string) => ferretId(reference),
    appendHistory: async () => undefined,
    registry: { get: () => (state === undefined ? undefined : { state }) },
  } as never);
  const tool = late.settingsTool as (call: unknown, input: unknown) => Promise<{ text: string; isError?: boolean }>;
  const changed = late.ferretChanged as (payload: { ferret: string; state?: string }) => void;

  const queued = await tool({}, { effort: 'low', ferret: 'f1' });
  expect(queued.text).toContain('Queued for f1');
  expect(calls).toEqual([]);

  state = 'idle';
  changed({ ferret: 'f1', state: 'idle' });
  await new Promise(resolve => setImmediate(resolve));
  expect(calls).toEqual(['f1:effort']);
});

for (const boundary of ['admission', 'waiting', 'step'] as const) {
  test(`stop then resume during ${boundary} latches the stop even if the pane handle is reused`, async () => {
    const { default: feature } = await import('../../../../daemon/features/ferret-settings.feature.ts');
    let state: string | undefined = boundary === 'waiting' ? 'working' : 'idle';
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const reached = new Promise<void>(resolve => {
      entered = resolve;
    });
    const calls: string[] = [];
    const rows: string[] = [];
    const pause = async () => {
      entered();
      await gate;
    };
    const late: Record<string, unknown> = {
      runtimeControl: {
        check: boundary === 'admission' ? pause : async () => undefined,
        requestUsed: async () => false,
        takesEffortWithModel: async () => false,
        modelConfirmOpen: async () => false,
        control: async (_caller: unknown, _target: unknown, request: { action: string }) => {
          calls.push(request.action);
          if (boundary === 'step') await pause();
        },
      },
    };
    feature.register({
      kernel: { identity: { binaries: { client: 'fy' } }, clock: { sleep: async () => undefined } },
      log: { warn: () => undefined },
      late,
      ready: async () => undefined,
      resolveFerret: () => ferretId('f1'),
      appendHistory: async (_ferret: unknown, event: string) => {
        rows.push(event);
      },
      registry: { get: () => (state === undefined ? undefined : { state, handle: 'same-pane' }) },
    } as never);
    const tool = late.settingsTool as (call: unknown, input: unknown) => Promise<{ text: string; isError?: boolean }>;
    const changed = late.ferretChanged as (payload: { ferret: string; state?: string }) => void;
    const call = tool({}, { model: 'haiku', effort: 'low', ferret: 'f1' });
    if (boundary === 'waiting') expect((await call).text).toContain('Queued');
    else await reached;
    state = 'stopped';
    changed({ ferret: 'f1', state: 'stopped' });
    state = 'idle';
    changed({ ferret: 'f1', state: 'idle' });
    release();
    if (boundary !== 'waiting') expect((await call).text).toContain('stopped');
    await new Promise(resolve => setImmediate(resolve));
    expect(calls).toEqual(boundary === 'step' ? ['model'] : []);
    expect(rows.filter(event => event === 'control.settings_applied')).toHaveLength(boundary === 'step' ? 1 : 0);
    if (boundary === 'waiting') expect(rows).toContain('control.settings_discarded');
  }, 300);
}

/**
 * THE LOGIN'S BUDGET STILL STOPS A FERRET (docs/budgets.md): a spend budget is keyed on the login, never on the model or effort,
 * so changing either moves nothing. Past the hard limit Usage's budget service stops every live ferret on the login with
 * `FerretsApi.stop(id, 'polite')` (`plugins/usage/daemon/adapters/budget/ports.ts`), which the registry publishes as
 * `ferret.changed { state: 'stopped' }` — the one event a settings request reads as a stop. Usage's own side is
 * `tests/unit/budget/service.test.ts` "should stop every live ferret on the login past its hard limit"; this is the settings side.
 */
test('a ferret that has just switched model and effort is still stopped by the budget stop, and what waits is discarded, never typed', async () => {
  const { default: feature } = await import('../../../../daemon/features/ferret-settings.feature.ts');
  let state: string | undefined = 'idle';
  const typed: string[] = [];
  const rows: string[] = [];
  const late: Record<string, unknown> = {
    runtimeControl: {
      check: async () => undefined,
      requestUsed: async () => false,
      takesEffortWithModel: async () => true,
      modelConfirmOpen: async () => false,
      control: async (
        _caller: unknown,
        _target: unknown,
        request: { action: string; model?: string; effort?: string },
      ) => {
        typed.push(`${request.action}:${request.model ?? ''}:${request.effort ?? ''}`);
      },
    },
  };
  feature.register({
    kernel: {
      identity: { binaries: { client: 'fy' } },
      clock: {
        // The look at a confirmation after a model switch is instant; any other wait is for a wake.
        sleep: async (ms: number) => (ms === 500 ? undefined : await new Promise<void>(() => undefined)),
      },
    },
    log: { warn: () => undefined },
    late,
    ready: async () => undefined,
    resolveFerret: () => ferretId('f1'),
    appendHistory: async (_ferret: unknown, event: string) => {
      rows.push(event);
    },
    registry: { get: () => (state === undefined ? undefined : { state, handle: 'pane-1' }) },
  } as never);
  const tool = late.settingsTool as (call: unknown, input: unknown) => Promise<{ text: string; isError?: boolean }>;
  const changed = late.ferretChanged as (payload: { ferret: string; state?: string }) => void;

  // The change goes through: the ferret is on the new model and effort, on the same login.
  expect((await tool({}, { model: 'haiku', effort: 'low', ferret: 'f1' })).text).toContain('Applied');
  expect(typed).toEqual(['model:haiku:low']);

  // A second change waits behind a running turn; the login then crosses its hard limit and the budget stops the ferret.
  state = 'working';
  expect((await tool({}, { effort: 'high', ferret: 'f1' })).text).toContain('Queued');
  state = 'stopped';
  changed({ ferret: 'f1', state: 'stopped' });
  await new Promise(resolve => setImmediate(resolve));

  // The stop wins: nothing more is typed, and the history says what never applied.
  expect(typed).toEqual(['model:haiku:low']);
  expect(rows).toContain('control.settings_discarded');
  // A stopped ferret takes no new change either (nothing is typed into a ferret that is not there).
  state = undefined;
  expect((await tool({}, { effort: 'low', ferret: 'f1' })).isError).toBe(true);
  expect(typed).toEqual(['model:haiku:low']);
});
