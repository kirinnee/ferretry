import { expect, test } from 'bun:test';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { StatePort } from '@ferretry/kernel/contract';
import { mcpOAuthSecretNames, type McpTokenBindingsFile } from '../../contract/index.ts';
import { tokenBindingsFeature } from '../../daemon/features/token/launch.ts';

const names = mcpOAuthSecretNames('linear', 'https://linear.example.test/sse');
const held = new Map([[names.variable, names.access]]);
type Rec = { id: string; harness: string; runtime?: string; folder: string; state: string; handle?: string };

/** The real feature over fakes that order things as core does: starting, then a launch record and a handle. */
function machine() {
  let file: McpTokenBindingsFile | undefined;
  const clock = { now: 1_000_000 };
  const records = new Map<string, Rec>();
  const launches = new Map<string, { at: string }>();
  const state = {
    read: async () => ({ ok: true, value: file }),
    write: async (_definition: unknown, value: McpTokenBindingsFile) => {
      file = structuredClone(value);
    },
  } as unknown as StatePort;
  const ferrets = {
    list: async () => [...records.values()],
    handle: async (id: string) => records.get(id)?.handle,
    launchRecord: async (id: string) => launches.get(id),
  } as unknown as FerretsApi;
  const feature = tokenBindingsFeature(state, ferrets, { warn: () => undefined }, { nowMs: () => clock.now });
  const subjectOf = (id: string) => {
    const record = records.get(id) as Rec;
    return { ferret: record.id, harness: record.harness, folder: record.folder, runtime: record.runtime } as never;
  };
  return {
    records,
    async launch(id: string, runtime: string, bindings: ReadonlyMap<string, string>) {
      records.set(id, { id, harness: 'claude-code', folder: `/w/${id}`, runtime, state: 'starting' });
      const save = await feature.preparing(subjectOf(id));
      clock.now += 5;
      await save(bindings as never);
      clock.now += 5;
      launches.set(id, { at: new Date(clock.now).toISOString() });
      records.set(id, { ...(records.get(id) as Rec), state: 'working', handle: `h${clock.now}` });
    },
    helper: async (id: string) => [...(await feature.committed(subjectOf(id)))].length,
  };
}

test('R1: renaming the runtime of a running ferret keeps its helper; moving it to another runtime is a relaunch with its own answer', async () => {
  const m = machine();
  await m.launch('f1', 'work', held);
  expect(await m.helper('f1')).toBe(1);
  // core's repointRuntime rewrites `runtime` on the running record and nothing else.
  m.records.set('f1', { ...(m.records.get('f1') as Rec), runtime: 'renamed' });
  expect(await m.helper('f1')).toBe(1);
  m.records.set('f1', { ...(m.records.get('f1') as Rec), state: 'stopped', handle: undefined });
  await m.launch('f1', 'other', new Map<string, string>());
  expect(await m.helper('f1')).toBe(0);
});
