/**
 * THE SIZE WORST CASE of an item: its words are stored TWICE in one agenda document (the plain version and the page), inside a JSON text
 * inside a JSON row, and a version row holds the document again. One stored object may weigh at most 768 KiB (what a point read may carry back).
 */
import { describe, expect, test } from 'bun:test';
import { ItemDocumentSchema, NOT_NEEDED, pageOf, projectItem } from '../../../../contract/v2/index.ts';
import { MAX_OBJECT_BYTES, type ObjectWrite, sizeProblem } from '../../../../daemon/lib/topics/statements.ts';

const AT = '2026-12-23T12:00:00.000Z';

/** The largest item the schema takes with this character: sections and one tab filling the 64,000 characters of the plain version. */
function largest(character: string) {
  const fill = (units: number): string => character.repeat(Math.floor(units / character.length));
  const sections = Array.from({ length: 7 }, (_, index) => ({
    id: `s${index}`,
    title: 'S'.repeat(80),
    body: fill(8_000),
    ...(index === 0 ? { field: { type: 'text' as const } } : {}),
  }));
  let tabBody = 0;
  for (let size = 7_900; size > 0; size -= 100) {
    const candidate = ItemDocumentSchema.safeParse({
      topic: 'A1',
      title: 'T',
      type: 'long-form',
      overview: Array.from({ length: 3 }, (_, at) => ({
        label: `Line ${String(at)}`,
        text: fill(240),
        more: fill(1_000),
      })),
      now: `${fill(1_190)}\n\n${fill(1_190)}`,
      tabs: [{ id: 'one', title: 'One', body: fill(size) }],
      sections,
      after: 'd',
    });
    if (candidate.success) {
      tabBody = size;
      return { item: candidate.data, tabBody };
    }
  }
  throw new Error('no size fits');
}

const writeOf = (character: string): ObjectWrite => {
  const { item } = largest(character);
  const projection = projectItem(item, { topic: 'A1', tabTitles: {} });
  return {
    kind: 'agenda',
    title: item.title,
    premise: projection.premise,
    context: projection.context,
    document: {
      whereWeAre: projection.whereWeAre,
      rounds: projection.rounds,
      links: projection.links,
      page: pageOf(projection, { round: 1, done: {} }),
    },
    topicId: 1,
    urgency: 1,
  };
};

describe('the largest item', () => {
  test('of ordinary text and quotes fits one stored object, page and plain version both', () => {
    for (const character of ['x', '"', '\\', '漢', '😀']) {
      const write = writeOf(character);
      expect(write.context.length).toBeLessThanOrEqual(64_000);
      expect([character, sizeProblem(write, AT)]).toEqual([character, undefined]);
    }
  });

  test('of control characters (six bytes each once escaped, twice nested) is refused by the size rule, never stored unreadable', () => {
    const write = writeOf('\u0001');
    const problem = sizeProblem(write, AT);
    expect(problem).toContain('shorten it');
    expect(problem).toContain(`${MAX_OBJECT_BYTES / 1024} KiB`);
  });

  test('NOT_NEEDED is one word everywhere', () => {
    expect(NOT_NEEDED).toBe('not-needed');
  });
});
