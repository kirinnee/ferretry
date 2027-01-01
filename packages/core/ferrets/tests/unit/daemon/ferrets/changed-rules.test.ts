import { describe, expect, test } from 'bun:test';
import { stepOf } from '@ferretry/kernel/contract';
import {
  type FerretId,
  FerretLaunchRecordFiles,
  type LaunchPart,
  type LaunchRecord,
  LaunchRecordSchema,
} from '../../../../contract/index.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';
import { ChangedRules } from '../../../../daemon/lib/ferrets/changed-rules.ts';
import { launchRecordOf } from '../../../../daemon/lib/ferrets/launch-record.ts';

const F1 = ferretId('f1');
type Words = Readonly<Record<string, string>>;
const START: Words = { notify: 'Notify: when blocked.', pack: 'Pack: hand parts out.' };

/** A ferret started on `start`, whose record goes through the stored file's own schema at every write; `now` is what a launch would say today. */
function world(start: Words = START, added: Words = {}) {
  const parts: LaunchPart[] = Object.entries(start).map(([id, rule]) => ({
    kind: 'instruction',
    id,
    text: `${rule}${added[id] ?? ''}`,
    rule,
  }));
  const w = {
    now: start,
    left: [] as string[],
    keeps: true,
    stored: launchRecordOf({ at: T0, instructions: [], parts, files: [], prompt: undefined }) as
      | LaunchRecord
      | undefined,
  };
  const open = () =>
    new ChangedRules({
      record: async () => w.stored,
      update: async (_ferret, change) => {
        const next = change(w.stored);
        w.stored = next === undefined ? undefined : LaunchRecordSchema.parse(JSON.parse(JSON.stringify(next)));
      },
      words: async () => Object.entries(w.now).map(([name, text]) => ({ name, text })),
    });
  /** What one start of the program does for this ferret: it remembers nothing of the one before. */
  const start_ = async (ferret: FerretId = F1) =>
    await open().tell(ferret, async id => {
      if (w.keeps) w.left.push(id);
      return w.keeps;
    });
  return { w, start: start_, read: async () => await open().read(F1) };
}

describe('a running ferret whose rules were reworded', () => {
  test('gets one line for an update, whatever number of rules it changed, and none from a start that changed nothing', async () => {
    const { w, start } = world();
    await start();
    expect(w.left).toEqual([]);
    w.now = { notify: 'Notify: new.', pack: 'Pack: new.' };
    await start();
    await start();
    expect(w.left).toHaveLength(1);
  });

  test('reads the new words whole, those alone, and last that they are the ones that count; asked again it reads the same', async () => {
    const { w, start, read } = world();
    w.now = { ...START, pack: 'Pack: top-level starts need a yes.' };
    await start();
    const words = await read();
    expect(words).toContain(
      'New words of the section "pack". They replace its old ones:\n\nPack: top-level starts need a yes.',
    );
    expect(words.toLowerCase()).not.toContain('notify');
    const last = words.split('\n\n---\n\n').at(-1);
    expect(last).toStartWith('These words count from now on. They replace the same parts of your instructions');
    expect(last).toContain('What the owner told you, and the work already done, stay as they are.');
    expect(await read()).toBe(words);
    await start();
    expect(w.left).toHaveLength(1);
  });

  test('two updates before it reads give one reading of both, and the next one only what is new since', async () => {
    const { w, start, read } = world();
    w.now = { ...START, pack: 'Pack: second.' };
    await start();
    w.now = { notify: 'Notify: third.', pack: 'Pack: second.' };
    await start();
    expect(new Set(w.left).size).toBe(2);
    const both = await read();
    expect(both).toContain('Pack: second.');
    expect(both).toContain('Notify: third.');
    w.now = { ...w.now, notify: 'Notify: fourth.' };
    await start();
    expect(new Set(w.left).size).toBe(3);
    const next = await read();
    expect(next).toContain('Notify: fourth.');
    expect(next.toLowerCase()).not.toContain('pack');
  });

  test('a line that was left is not a reading: what it was left for is still told with the next change', async () => {
    const { w, start, read } = world();
    w.now = { ...START, pack: 'Pack: never read.' };
    await start();
    w.now = { ...w.now, notify: 'Notify: later.' };
    await start();
    expect(await read()).toContain('Pack: never read.');
  });

  test('words that were taken back are told too, as a change of their own', async () => {
    const { w, start, read } = world();
    for (const pack of ['Pack: other.', String(START.pack), 'Pack: other.']) {
      w.now = { ...START, pack };
      await start();
      expect(await read()).toContain(pack);
    }
    expect(new Set(w.left).size).toBe(3);
  });

  test('a ferret from before fingerprints were kept is told by the size, and read up to date after it', async () => {
    const { w, start, read } = world();
    if (w.stored === undefined) throw new Error('setup');
    const before = {
      at: w.stored.at,
      entries: w.stored.entries.map(({ digest: _none, ...entry }) => entry),
    };
    const step = stepOf(FerretLaunchRecordFiles);
    if (step === undefined || !('run' in step)) throw new Error('no step');
    w.stored = LaunchRecordSchema.parse(step.run(before));
    await start();
    expect(w.left).toEqual([]);
    w.now = { ...START, pack: 'Pack: words of another length.' };
    await start();
    expect(w.left).toHaveLength(1);
    expect(await read()).toContain('Pack: words of another length.');
    await start();
    expect(w.left).toHaveLength(1);
  });

  test('hears nothing of a rule it was never given, and nothing when only what was added for it is another', async () => {
    const { w, start, read } = world({ notify: String(START.notify) });
    w.now = { ...START, pack: 'Pack: changed.' };
    await start();
    expect(w.left).toEqual([]);
    expect(await read()).toContain('None of Ferretry’s rules changed');
    const routed = world(START, { pack: '\nRouting: the small model.' });
    await routed.start();
    expect(routed.w.left).toEqual([]);
  });

  test('a line that could not be left is left at the next start', async () => {
    const { w, start } = world();
    w.now = { ...START, pack: 'Pack: new.' };
    w.keeps = false;
    await start();
    expect(w.stored?.told).toBeUndefined();
    w.keeps = true;
    await start();
    expect(w.left).toHaveLength(1);
  });

  test('a launch in between has the last word: what was being written for the one before it is dropped', async () => {
    const { w } = world();
    w.now = { ...START, pack: 'Pack: new.' };
    const again = { at: '2027-01-01T00:00:00Z' as never, entries: [] };
    const rules = new ChangedRules({
      record: async () => w.stored,
      update: async (_ferret, change) => {
        w.stored = change(again);
      },
      words: async () => Object.entries(w.now).map(([name, text]) => ({ name, text })),
    });
    await rules.tell(F1, async () => true);
    expect(w.stored).toBe(again);
  });

  test('without a record nothing is told and the command says why', async () => {
    const { w, start, read } = world();
    w.stored = undefined;
    w.now = { notify: 'other', pack: 'other' };
    await start();
    expect(w.left).toEqual([]);
    expect(await read()).toContain('It is not known what this ferret was told');
  });
});
