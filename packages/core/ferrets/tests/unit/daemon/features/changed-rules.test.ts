import { expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import {
  FerretLaunchEnvironmentFiles,
  FerretLaunchRecordFiles,
  FerretRulesReadFiles,
  LaunchParts,
  type LaunchPartSource,
} from '../../../../contract/index.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';
import changedRules from '../../../../daemon/features/changed-rules.feature.ts';
import instructionsPart from '../../../../daemon/features/instructions-part.feature.ts';
import type { FerretsContext } from '../../../../daemon/features/types.ts';

const F1 = ferretId('f1');
const PACK = 'ferretry-pack';
/** What an earlier release left of a ferret it started: the sizes of its sections and nothing else. */
const EARLIER = {
  at: T0,
  entries: [
    { kind: 'instruction' as const, name: PACK, bytes: 1465 },
    { kind: 'instruction' as const, name: 'notify', bytes: 378 },
  ],
};
const NOTIFY = { plugin: 'asks', id: 'notify', text: 'Notify: '.padEnd(378, '.'), when: { role: 'any' } };
/** A plugin's rules as they are now: Pack mode where the ferret's own launch had it on. */
const RULES: LaunchPartSource = {
  parts: async () => [],
  rulesNow: async ({ switches }) =>
    switches.FY_PACK === '1' ? [{ id: PACK, text: 'Pack: one sentence shorter.' }] : [],
};

/** The two features over a state folder that holds the record an earlier release wrote, for a ferret launched with Pack mode `pack`. */
async function world(pack: '0' | '1', notify = NOTIFY) {
  const state = new MemoryStateFolder().port([
    FerretLaunchRecordFiles,
    FerretLaunchEnvironmentFiles,
    FerretRulesReadFiles,
  ]);
  await state.write(FerretLaunchRecordFiles, EARLIER, F1);
  await state.write(FerretLaunchEnvironmentFiles, { FY_PACK: pack }, F1);
  const context = {
    kernel: { state, snapshot: { current: () => ({ instructions: [notify] }) } },
    hooks: {
      contributions: (hook: unknown) =>
        hook === LaunchParts ? [{ item: RULES }, { item: { parts: async () => [] } }] : [],
    },
    registry: {
      get: (id: string) => (id === F1 ? { id, role: 'lead', harness: 'claude-code', mode: 'auto' } : undefined),
    },
    late: {},
  } as unknown as FerretsContext;
  const tell = changedRules.register(context)?.port?.tellChangedRules;
  const route = instructionsPart.register(context)?.routes?.['GET /v1/instructions/:part'];
  if (tell === undefined || route === undefined) throw new Error('setup');
  const left: string[] = [];
  const ask = async (ferret?: string): Promise<string> => {
    const answer = await route({
      params: new Map([['part', 'changed']]),
      ...(ferret === undefined ? {} : { credential: { kind: 'authenticated', tokenClass: 'ferret', ferret } }),
    } as never);
    return (JSON.parse(String((answer as { body: unknown }).body)) as { text: string }).text;
  };
  return {
    state,
    left,
    ask,
    tell,
    start: async () =>
      await tell(F1, async change => {
        left.push(change);
        return true;
      }),
  };
}

test('a ferret an earlier release started, which left only sizes, is told of the new words of Pack mode, once', async () => {
  const w = await world('1');
  await w.start();
  await w.start();
  expect(w.left).toHaveLength(1);
  const stored = await w.state.read(FerretRulesReadFiles, F1);
  expect(stored.ok && stored.value?.told?.rules.map(rule => rule.name)).toEqual([PACK]);
  const launched = await w.state.read(FerretLaunchRecordFiles, F1);
  expect(launched.ok && launched.value, 'what the launch loaded stays as it was').toEqual(EARLIER);
});

test('one without Pack mode hears nothing of it', async () => {
  const w = await world('0');
  await w.start();
  expect(w.left).toEqual([]);
});

test('the command answers for the ferret that asks, and a sentence to anybody else', async () => {
  const notify = { ...NOTIFY, text: 'Notify: when blocked.' };
  const w = await world('1', notify);
  await w.start();
  expect(await w.ask()).toContain('Nobody here is a ferret');
  const stored = async () => {
    const read = await w.state.read(FerretRulesReadFiles, F1);
    return read.ok ? read.value?.told?.read : undefined;
  };
  expect(await stored()).toBe(false);
  const words = await w.ask(F1);
  expect(words).toContain('Pack: one sentence shorter.');
  expect(words).toContain(notify.text);
  expect(await stored()).toBe(true);
});

test('a launch while the line is being left has the last word', async () => {
  const w = await world('1');
  const again = { at: '2027-01-01T00:00:00.000Z' as never, rules: [] };
  await w.tell(F1, async () => {
    await w.state.write(FerretRulesReadFiles, again, F1);
    return true;
  });
  const stored = await w.state.read(FerretRulesReadFiles, F1);
  expect(stored.ok && stored.value).toEqual(again);
});
