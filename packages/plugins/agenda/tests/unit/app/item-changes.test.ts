import { describe, expect, it } from 'bun:test';
import { type ItemDoc, itemChanges } from '../../../app/lib/item-changes.ts';

const LINKS = { tasks: [], artifacts: [] };
const choice = (options: { id: string; label: string; detail?: string }[], recommended: string, why = 'Because.') => ({
  type: 'choice',
  options,
  recommended,
  why,
});
const doc = (action: unknown, extra: Partial<ItemDoc['agenda']> = {}, page?: Record<string, unknown>): ItemDoc => ({
  agenda: {
    title: 'T',
    premise: 'You asked for it.',
    context: 'Plain context',
    whereWeAre: 'Here',
    rounds: [{ action }],
    links: LINKS,
    ...extra,
  },
  ...(page === undefined
    ? {}
    : { page: { type: 'choice', leftOut: [], tabs: [], ticks: { round: 1, done: {} }, ...page } }),
});
const OPTS = [
  { id: 'south-quay', label: 'South quay', detail: 'Near the bus.' },
  { id: 'north-quay', label: 'North quay' },
];
const text = (changes: readonly { before?: string | undefined; after?: string | undefined }[]) =>
  JSON.stringify(changes);

describe('what changed on an item, in the words of the page', () => {
  it('says answers by name, bold, with detail, only those that differ, and the pick with its reason', () => {
    const before = doc(choice(OPTS, 'south-quay'), {}, { basis: 'b' });
    const after = doc(
      choice(
        [OPTS[0] as never, { id: 'north-quay', label: 'North quay', detail: 'Cheaper.' }],
        'north-quay',
        'Cheaper.',
      ),
      {},
      { basis: 'b' },
    );
    const changes = itemChanges(before, after);
    expect(changes.map(change => change.label)).toEqual(['The answers']);
    const all = text(changes);
    expect(all).toContain('**North quay** — Cheaper.');
    expect(all).toContain('My pick: North quay. Cheaper.');
    expect(all).not.toContain('Near the bus');
    for (const machine of ['Round', 'Action', 'Option', 'south-quay', 'north-quay', 'unchanged'])
      expect(all).not.toContain(machine);
  });

  it('shows Based on alone when only it changed, under the names of the page', () => {
    const a = doc(choice(OPTS, 'south-quay'), {}, { basis: 'old', around: 'same' });
    const b = doc(choice(OPTS, 'south-quay'), {}, { basis: 'new', around: 'same' });
    expect(itemChanges(a, b)).toEqual([{ key: 'basis', label: 'Based on', before: 'old', after: 'new' }]);
  });

  it('draws a form as its questions and choices, with no ids or types', () => {
    const form = (labels: string[]) => ({
      type: 'form',
      fields: [
        { id: 'size', label: 'Which size?', type: 'select', required: true, options: labels.map(label => ({ label })) },
      ],
    });
    const changes = itemChanges(doc(form(['S'])), doc(form(['S', 'M'])));
    expect(text(changes)).toContain('**Which size?** — S, M');
    expect(text(changes)).not.toMatch(/required|select|size"/u);
  });

  it('falls back to the plain fields under the same names when only one version has a page', () => {
    const a = doc(choice(OPTS, 'south-quay'));
    const b = doc(choice(OPTS, 'south-quay'), { whereWeAre: 'There', context: 'New context' }, { basis: 'x' });
    expect(itemChanges(a, b).map(change => change.label)).toEqual(['Context', 'Where we are']);
  });

  it('shows a part that only one version has as new or removed', () => {
    const a = doc(choice(OPTS, 'south-quay'), {}, {});
    const b = doc(choice(OPTS, 'south-quay'), {}, { basis: 'fresh' });
    expect(itemChanges(a, b)).toEqual([{ key: 'basis', label: 'Based on', after: 'fresh' }]);
    expect(itemChanges(b, a)).toEqual([{ key: 'basis', label: 'Based on', before: 'fresh' }]);
  });
});
