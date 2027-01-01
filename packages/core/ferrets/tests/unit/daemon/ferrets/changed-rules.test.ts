import { describe, expect, test } from 'bun:test';
import {
  type FerretId,
  FerretRulesReadFiles,
  type LaunchPart,
  type LaunchRecord,
  type RulesRead,
} from '../../../../contract/index.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';
import { ChangedRules, rulesReadOf } from '../../../../daemon/lib/ferrets/changed-rules.ts';
import { launchRecordOf } from '../../../../daemon/lib/ferrets/launch-record.ts';

const F1 = ferretId('f1');
type Words = Readonly<Record<string, string>>;
const START: Words = { notify: 'Notify: when blocked.', pack: 'Pack: hand parts out.' };

/** A ferret started on `start`, whose file goes through its own schema at every write; `now` is what a launch would say today. */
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
    writes: true,
    launched: launchRecordOf({ at: T0, instructions: [], parts, files: [], prompt: undefined }) as
      | LaunchRecord
      | undefined,
    stored: rulesReadOf({ at: T0, instructions: [], parts }) as RulesRead | undefined,
  };
  const open = () =>
    new ChangedRules({
      launched: async () => w.launched,
      read: async () => w.stored,
      write: async (_ferret, before, next) => {
        if (!w.writes) throw new Error('the disk is full');
        expect(before).toEqual(w.stored);
        w.stored = FerretRulesReadFiles.schema?.parse(JSON.parse(JSON.stringify(next)));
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

  test('a launch that left no fingerprints, or those of an earlier one, is compared by its sizes, and read up to date after it', async () => {
    const earlier = rulesReadOf({
      at: '2020-01-01T00:00:00Z' as never,
      instructions: [],
      parts: [{ kind: 'instruction', id: 'notify', text: 'x', rule: 'Notify: of a launch before this one.' }],
    });
    for (const file of [undefined, earlier]) {
      const { w, start, read } = world();
      w.stored = file;
      await start();
      expect(w.left).toEqual([]);
      w.now = { ...START, pack: 'Pack: words of another length.' };
      await start();
      expect(w.left).toHaveLength(1);
      const words = await read();
      expect(words).toContain('Pack: words of another length.');
      expect(words.toLowerCase()).not.toContain('notify');
      await start();
      expect(w.left).toHaveLength(1);
      w.now = { ...START, pack: 'Pack: words of another LENGTH.' };
      await start();
      expect(w.left, 'from here on by their fingerprint').toHaveLength(2);
    }
  });

  test('the words are printed also when the reading cannot be written down', async () => {
    const { w, start, read } = world();
    w.now = { ...START, pack: 'Pack: new.' };
    await start();
    w.writes = false;
    expect(await read()).toContain('Pack: new.');
    expect(w.stored?.told?.read).toBe(false);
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

  test('without a record nothing is told and the command says why', async () => {
    const { w, start, read } = world();
    w.launched = undefined;
    w.now = { notify: 'other', pack: 'other' };
    await start();
    expect(w.left).toEqual([]);
    expect(await read()).toContain('It is not known what this ferret was told');
  });
});

test('a launch keeps a fingerprint of each of Ferretry’s own rules it gave, and none of a person’s words or of what was added', () => {
  const board = { plugin: 'board', id: 'board', text: 'Board: the rules.', when: {} };
  const of = (...parts: LaunchPart[]) => rulesReadOf({ at: T0, instructions: [board as never], parts }).rules;
  const pack: LaunchPart = { kind: 'instruction', id: 'pack', text: 'Pack.\nRouting: small.', rule: 'Pack.' };
  const rules = of(pack, { kind: 'instruction', id: 'mine', text: 'My own words.' }, { kind: 'skill', name: 'demo' });
  expect(rules.map(({ name }) => name)).toEqual(['board', 'pack']);
  expect(of({ ...pack, text: 'Pack.' })).toEqual(rules);
  expect(of({ ...pack, rule: 'Pack!' })).not.toEqual(rules);
});
