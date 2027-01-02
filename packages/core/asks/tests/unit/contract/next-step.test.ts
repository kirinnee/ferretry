/** The line behind a write that leaves a topic open: how its next step is said, only to a ferret and only while the map is on. */
import { describe, expect, test } from 'bun:test';
import { nextStepTeller } from '../../../contract/v2/index.ts';

const said = async (ferret: string | undefined, off: ((plugin: string) => Promise<boolean>) | undefined) => {
  const lines: string[] = [];
  await nextStepTeller(ferret, off, line => lines.push(line))('A12');
  return lines;
};

describe('how a next step is said, behind a topic that stays open', () => {
  test('has the id ready to copy, as a topic is typed', async () => {
    const asked: string[] = [];
    const lines = await said('f1', async plugin => {
      asked.push(plugin);
      return false;
    });
    expect(asked).toEqual(['map']);
    expect(lines).toEqual([
      'Leaving T12 open? `fy map next T12 "<next step>"`: after a compaction that line is what you still know of it.',
    ]);
  });

  test('is not said to a person, with the map off, by a shell that cannot know, or when the daemon does not answer', async () => {
    expect(await said(undefined, async () => false)).toEqual([]);
    expect(await said('f1', async () => true)).toEqual([]);
    expect(await said('f1', undefined)).toEqual([]);
    expect(
      await said('f1', async () => {
        throw new Error('no daemon');
      }),
    ).toEqual([]);
  });
});
