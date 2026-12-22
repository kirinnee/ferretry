import { expect, test } from 'bun:test';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { StatePort } from '@ferretry/kernel/contract';
import { mcpOAuthSecretNames, type McpTokenBindingsFile } from '../../contract/index.ts';
import { tokenBindingsFeature } from '../../daemon/features/token/launch.ts';

const names = mcpOAuthSecretNames('linear', 'https://linear.example.test/sse');
const held = new Map([[names.variable, names.access]]);
const none = new Map<string, string>();
type Rec = { id: string; harness: string; folder: string; state: string; handle?: string };

/** The real feature over fakes; the wrapper's attempt counter is passed in, because it restarts with the daemon. */
function machine() {
  let file: McpTokenBindingsFile | undefined;
  let fail = false;
  const clock = { now: 1_000_000 };
  const records = new Map<string, Rec>();
  const launches = new Map<string, { at: string }>();
  const state = {
    read: async () => ({ ok: true, value: file }),
    write: async (_definition: unknown, value: McpTokenBindingsFile) => {
      if (fail) throw new Error('disk');
      file = structuredClone(value);
    },
  } as unknown as StatePort;
  const ferrets = {
    list: async () => [...records.values()],
    handle: async (id: string) => records.get(id)?.handle,
    launchRecord: async (id: string) => launches.get(id),
  } as unknown as FerretsApi;
  const boot = () => tokenBindingsFeature(state, ferrets, { warn: () => undefined }, { nowMs: () => clock.now });
  let feature = boot();
  const subjectOf = (id: string) => {
    const record = records.get(id) as Rec;
    return { ferret: record.id, harness: record.harness, folder: record.folder } as never;
  };
  return {
    file: () => file,
    failing: (value: boolean) => {
      fail = value;
    },
    restart: () => {
      feature = boot();
    },
    /** Start the preparation and save its evidence; the launch itself commits later. */
    async prepare(id: string, bindings: ReadonlyMap<string, string>, attempt: string) {
      records.set(id, {
        id,
        harness: 'claude-code',
        folder: `/w/${id}`,
        state: records.get(id)?.state ?? 'starting',
        handle: records.get(id)?.handle,
      });
      const save = await feature.preparing(subjectOf(id));
      clock.now += 5;
      await save(bindings as never, attempt);
      clock.now += 5;
    },
    commit(id: string) {
      launches.set(id, { at: new Date(clock.now).toISOString() });
      records.set(id, { ...(records.get(id) as Rec), state: 'working', handle: `h${clock.now}` });
      clock.now += 5;
    },
    helper: async (id: string) => [...(await feature.committed(subjectOf(id)))].length,
  };
}

test('attempt numbers that restart with the daemon never let an old row pass a new fence', async () => {
  const m = machine();
  await m.prepare('f1', held, '2'); // the wrapper's counter was at 2 when this row was saved
  m.commit('f1');
  m.restart(); // the counter starts again
  m.failing(true);
  await m.prepare('f1', none, '1'); // the replacement's evidence cannot be saved
  m.failing(false);
  m.commit('f1');
  expect(await m.helper('f1')).toBe(0);
  await m.prepare('f1', none, '2'); // the next preparation's counter reaches the old row's number
  expect(await m.helper('f1')).toBe(0); // the launch whose save failed still has no helper
  expect(m.file()?.evidence.map(row => row.attempt)).toHaveLength(
    new Set(m.file()?.evidence.map(row => row.attempt)).size,
  );
});
