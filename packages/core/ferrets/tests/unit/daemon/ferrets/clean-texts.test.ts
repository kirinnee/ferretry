import { describe, expect, test } from 'bun:test';
import type { InstructionEntry } from '@ferretry/kernel/contract';
import { withoutFor } from '../../../../daemon/lib/ferrets/launch-preparation.ts';
import { applicableInstructions } from '../../../../daemon/lib/ferrets/launch-sections.ts';

const entry = (plugin: string, id: string, when: InstructionEntry['when'] = {}): InstructionEntry =>
  ({ plugin, id, text: `${id} text`, when }) as InstructionEntry;

// Made-up words only: a part that runs ("notes"), one that is switched off for a ferret ("lists") and the text a computer without it gets.
const variants = [
  entry('base', 'rules'),
  entry('lists', 'lists-chat', { withPlugin: 'lists' }),
  entry('base', 'no-lists-chat', { withoutPlugin: 'lists' }),
  entry('notes', 'notes-chat', { withPlugin: 'notes' }),
];
const runs = ['base', 'lists', 'notes'];
const boot = variants.filter(each => each.id !== 'no-lists-chat');
const ferret = { role: 'lead', harness: 'h' } as never;
const ids = (list: readonly InstructionEntry[]) => list.map(each => each.id);

describe('the texts a ferret is given when a mode is off for it', () => {
  test('no press anywhere: word for word the texts judged at the boot', () => {
    expect(ids(applicableInstructions(boot, ferret))).toEqual(['rules', 'lists-chat', 'notes-chat']);
    expect(ids(applicableInstructions(boot, ferret, { variants, runs, without: [] }))).toEqual([
      'rules',
      'lists-chat',
      'notes-chat',
    ]);
  });

  test('one part off: its texts are gone and the text of a computer without it stands in; the other part is untouched', () => {
    expect(ids(applicableInstructions(boot, ferret, { variants, runs, without: ['lists'] }))).toEqual([
      'rules',
      'no-lists-chat',
      'notes-chat',
    ]);
  });

  test('two parts off', () => {
    expect(ids(applicableInstructions(boot, ferret, { variants, runs, without: ['lists', 'notes'] }))).toEqual([
      'rules',
      'no-lists-chat',
    ]);
  });
});

describe('who says a part is off for a ferret', () => {
  const ports = (answers: (() => Promise<readonly string[]>)[], known = true) => ({
    launchParts: () => answers.map(answer => ({ parts: async () => [], without: answer })),
    instructionVariants: () => (known ? { variants, runs } : undefined),
  });
  const record = { id: 'f1', role: 'lead' };

  test('nobody says anything: nothing changes', async () => {
    expect(await withoutFor(ports([async () => []]), record)).toBeUndefined();
  });

  test('a source that fails changes nothing; one that answers is believed', async () => {
    const failing = async (): Promise<readonly string[]> => {
      throw new Error('no');
    };
    expect(await withoutFor(ports([failing]), record)).toBeUndefined();
    expect((await withoutFor(ports([failing, async () => ['lists']]), record))?.without).toEqual(['lists']);
  });

  test('a snapshot that keeps no variants changes nothing', async () => {
    expect(await withoutFor(ports([async () => ['lists']], false), record)).toBeUndefined();
  });
});
