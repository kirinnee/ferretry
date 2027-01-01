import { describe, expect, test } from 'bun:test';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { LaunchPart } from '../../../../contract/index.ts';
import { collectLaunchParts } from '../../../../daemon/lib/ferrets/launch-preparation.ts';
import { standingRulesSource } from '../../../../daemon/lib/ferrets/standing-rules.ts';

/** The rules the owner gave a ferret stay in force with the agenda off: what a launch then says of them. */

type Rules = NonNullable<AsksApiV2['rulesOf']>;
const rule = (id: string, words: string, more: object = {}) =>
  ({ id, words, at: '2026-12-24T10:00:00Z', source: 'owner-message', writtenBy: 'ferret', ...more }) as const;
const launch = async (
  rulesOf: Rules | undefined,
  others: readonly LaunchPart[] = [],
): Promise<readonly LaunchPart[]> => {
  const got = await collectLaunchParts([{ parts: async () => others }, standingRulesSource(rulesOf)], {
    ferret: 'f1',
    role: 'helper',
  } as never);
  if (!got.ok) throw new Error('refused');
  return got.value.slice(others.length);
};
const said = async (rulesOf: Rules | undefined): Promise<string> => JSON.stringify(await launch(rulesOf));

describe('the rules in force, while no plugin says how to read them', () => {
  test('stand there in the owner’s words, what waits for their yes apart, and no command is named', async () => {
    const asked: string[] = [];
    const [part, ...rest] = await launch(async ferret => {
      asked.push(ferret);
      return {
        inForce: [
          rule('R1', 'Always use metric.', { approvedAt: '2026-12-24T10:00:00Z' }),
          rule('R3', 'Never merge.', { writtenBy: 'owner', approvedAt: '2026-12-24T10:00:00Z' }),
        ],
        waiting: [rule('R2', 'Tabs in the made-up shop.')],
      } as never;
    });
    expect([asked, rest]).toEqual([['f1'], []]);
    expect(part).toEqual({
      kind: 'compaction',
      order: 50,
      reabsorb: [
        'Rules the owner gave you, still in force (newest first). They never replace an approval:',
        '   - Never merge.',
        '   - Always use metric.',
        "   Rules you wrote down that wait for the owner's yes. Until then they are your own notes and allow nothing:",
        '   - Tabs in the made-up shop.',
      ].join('\n'),
      keep: 'the rules in force from the owner (their words)',
      reread: 'the rules',
    });
    expect(JSON.stringify(part)).not.toMatch(/agenda|`|\bfy /u);
  });

  test('many long rules never make the text too long for a hook: the newest stand there by their beginning and the rest is counted', async () => {
    const many = (count: number, size: number) =>
      Array.from({ length: count }, (_, at) => rule(`R${at + 1}`, `${at + 1}: ${'w'.repeat(size)}`));
    const text = async (inForce: readonly object[], waiting: readonly object[] = []) =>
      (await launch(async () => ({ inForce, waiting }) as never)).map(part =>
        part.kind === 'compaction' ? part.reabsorb : '',
      )[0] ?? '';
    const full = await text(many(200, 1990));
    expect(Buffer.byteLength(full)).toBeLessThan(4096);
    expect(full).toContain('- 200: www');
    expect(full).not.toContain('- 1: www');
    expect(full).toMatch(
      /NOT ALL OF YOUR RULES STAND HERE: 189 of 200 are left out, 11 stand here only by the beginning\./u,
    );
    expect(full).toContain('ask the owner before you act');
    // What is in force stands before what waits, however new that is.
    expect(await text([rule('R0', 'Never merge.')], many(200, 100))).toContain('- Never merge.');
    expect(await text(many(5, 20))).not.toContain('NOT ALL');
  });

  test('what only waits is said so; no rule at all says nothing, and so does a build that keeps none', async () => {
    const notes = await said(
      async () => ({ inForce: [], waiting: [rule('R1', 'Short lines.', { source: 'ferret-note' })] }) as never,
    );
    expect(notes).toContain("wait for the owner's yes");
    expect(notes).not.toContain('Rules the owner gave you');
    expect(await launch(async () => ({ inForce: [], waiting: [] }))).toEqual([]);
    expect(await launch(undefined)).toEqual([]);
  });

  test('rules that cannot be read are said, never taken for none', async () => {
    const damaged = await said(async () => ({ inForce: [], waiting: [], damaged: 'the file is damaged' }));
    const failed = await said(async () => {
      throw new Error('no disk');
    });
    for (const text of [damaged, failed]) expect(text).toContain('do not assume there are none');
  });

  test('with the agenda on, which says how to read them, core says nothing and reads nothing', async () => {
    const agenda = [{ kind: 'compaction', reabsorb: 'Your rules: read them.', says: 'rules' }] as const;
    expect(
      await launch(async () => {
        throw new Error('read');
      }, agenda),
    ).toEqual([]);
  });
});
