import { expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { ownRuleId, ownRuleParts } from '../../../../../../plugins/runtimes/daemon/lib/own-rules.ts';
import { FerretLaunchEnvironmentFiles, FerretLaunchRecordFiles, LaunchParts } from '../../../../contract/index.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';
import changedRules from '../../../../daemon/features/changed-rules.feature.ts';
import instructionsPart from '../../../../daemon/features/instructions-part.feature.ts';
import type { FerretsContext } from '../../../../daemon/features/types.ts';

const F1 = ferretId('f1');
const PACK = ownRuleId('pack');
const NOTIFY = { plugin: 'asks', id: 'notify', text: 'Notify: when blocked.', when: { role: 'any' } };

/** The two features over a real state folder, Ferretry's real own rules and a ferret started with Pack mode `pack` and `bytes` of each section. */
async function world(pack: '0' | '1', sizes: Readonly<Record<string, number>>) {
  const state = new MemoryStateFolder().port([FerretLaunchRecordFiles, FerretLaunchEnvironmentFiles]);
  await state.write(FerretLaunchEnvironmentFiles, { FY_PACK: pack, FY_HYPERMEDIA: '0' }, F1);
  await state.write(
    FerretLaunchRecordFiles,
    { at: T0, entries: Object.entries(sizes).map(([name, bytes]) => ({ kind: 'instruction' as const, name, bytes })) },
    F1,
  );
  const rules = ownRuleParts('fy', { warn: () => undefined, after: () => () => undefined });
  const context = {
    kernel: { state, snapshot: { current: () => ({ instructions: [NOTIFY] }) } },
    hooks: {
      contributions: (hook: unknown) =>
        hook === LaunchParts ? [{ item: rules }, { item: { parts: async () => [] } }] : [],
    },
    registry: { get: (id: string) => (id === F1 ? { id, role: 'lead', harness: 'claude-code', mode: 'auto' } : undefined) },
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
    start: async () =>
      await tell(F1, async change => {
        left.push(change);
        return true;
      }),
  };
}

test('a ferret whose launch kept only sizes is told of the new words of Pack mode, once', async () => {
  const w = await world('1', { [PACK]: 12, notify: Buffer.byteLength(NOTIFY.text) });
  await w.start();
  await w.start();
  expect(w.left).toHaveLength(1);
  const stored = await w.state.read(FerretLaunchRecordFiles, F1);
  expect(stored.ok && stored.value?.told?.sections.map(section => section.name)).toEqual([PACK]);
});

test('one without Pack mode hears nothing of it', async () => {
  const w = await world('0', { [PACK]: 12, notify: Buffer.byteLength(NOTIFY.text) });
  await w.start();
  expect(w.left).toEqual([]);
});

test('the command answers for the ferret that asks, and a sentence to anybody else', async () => {
  const w = await world('1', { [PACK]: 12, notify: 3 });
  await w.start();
  expect(await w.ask()).toContain('Nobody here is a ferret');
  const stored = async () => {
    const read = await w.state.read(FerretLaunchRecordFiles, F1);
    return read.ok ? read.value?.told?.read : undefined;
  };
  expect(await stored()).toBe(false);
  const words = await w.ask(F1);
  expect(words).toContain('Pack mode: hand self-contained parts');
  expect(words).toContain(NOTIFY.text);
  expect(await stored()).toBe(true);
});
