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

  it('shows Now alone when only what an item of before rested on changed: that stands in Now, the other parts are not shown again', () => {
    const a = doc(choice(OPTS, 'south-quay'), {}, { basis: 'old', around: 'same' });
    const b = doc(choice(OPTS, 'south-quay'), {}, { basis: 'new', around: 'same' });
    expect(itemChanges(a, b)).toEqual([
      { key: 'now', label: 'Now', before: 'same\n\nBased on: old', after: 'same\n\nBased on: new' },
    ]);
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
    const b = doc(choice(OPTS, 'south-quay'), {}, { tabs: [{ id: 'notes', title: 'Notes', body: 'Fresh.' }] });
    expect(itemChanges(a, b)).toEqual([{ key: 'tab:notes', label: 'Tab: Notes', after: 'Fresh.' }]);
    expect(itemChanges(b, a)).toEqual([{ key: 'tab:notes', label: 'Tab: Notes', before: 'Fresh.' }]);
  });

  it('names the lines over the tabs "Over the tabs" and shows them when only they changed', () => {
    const line = (text: string) => ({ overview: [{ label: 'Wanted', text }], now: 'Here' });
    const a = doc(choice(OPTS, 'south-quay'), { whereWeAre: 'Here' }, line('A bench'));
    const b = doc(choice(OPTS, 'south-quay'), { whereWeAre: 'Here' }, line('Two benches'));
    expect(itemChanges(a, b)).toEqual([
      { key: 'overview', label: 'Over the tabs', before: '**Wanted** A bench', after: '**Wanted** Two benches' },
    ]);
  });
});

describe('what changed on an item names the first part as the page does, and misses no word', () => {
  const plain = (extra: Partial<ItemDoc['agenda']> = {}, top: Partial<ItemDoc> = {}): ItemDoc => ({
    ...doc({ type: 'got-it' }, extra),
    ...top,
  });
  const page = (extra: Record<string, unknown> = {}) => ({
    type: 'got-it',
    leftOut: [],
    tabs: [],
    ticks: { round: 1, done: {} },
    ...extra,
  });

  /** Where it stands is a card too, and did not change. */
  const HERE = '\n\n**Where we are** Here';

  it('shows the line over the tabs by its own label, "My idea" for the ferret’s own, never "You wanted" for one', () => {
    const a = plain({ premise: 'Old.' }, { page: page({ idea: true }) });
    const b = plain({ premise: 'New.' }, { page: page({ idea: true }) });
    expect(itemChanges(a, b)).toEqual([
      { key: 'overview', label: 'Over the tabs', before: `**My idea** Old.${HERE}`, after: `**My idea** New.${HERE}` },
    ]);
  });

  it('calls it what this is about for an item with no page and for a request', () => {
    expect(itemChanges(plain({ premise: 'A' }), plain({ premise: 'B' }))[0]?.label).toBe('What this is about');
    const ask = (premise: string) => plain({ premise }, { page: page(), request: {} });
    expect(itemChanges(ask('A'), ask('B'))[0]?.label).toBe('Over the tabs');
  });

  it('says when an idea became a wish: the label of the line over the tabs changes', () => {
    const changes = itemChanges(plain({}, { page: page({ idea: true }) }), plain({}, { page: page() }));
    expect(changes).toEqual([
      {
        key: 'overview',
        label: 'Over the tabs',
        before: `**My idea** You asked for it.${HERE}`,
        after: `**Context** You asked for it.${HERE}`,
      },
    ]);
  });

  it('shows what comes after the answer, the words under a choice with the ferret’s picks, and a tab by its title', () => {
    const form = (description: string, recommended: string) => ({
      type: 'form',
      fields: [
        { id: 'size', label: 'Which size?', recommended, options: [{ label: 'S', description }, { label: 'M' }] },
      ],
    });
    const withAfter = (after: string, description: string, recommended: string, title: string, tab?: object) => ({
      ...doc(
        form(description, recommended),
        {},
        { tabs: [{ id: 'p', title, body: 'Same.' }, ...(tab === undefined ? [] : [tab])] },
      ),
      agenda: {
        ...doc(form(description, recommended)).agenda,
        rounds: [{ action: form(description, recommended), after }],
      },
    });
    const changes = itemChanges(
      withAfter('I install it.', 'small', 'S', 'Plan'),
      withAfter('I install it later.', 'tiny', 'M', 'Notes', { id: 'q', fromTopic: 'status' }),
    );
    const all = JSON.stringify(changes);
    expect(all).toContain('After your answer');
    expect(all).toContain('I install it later.');
    expect(all).toContain('S (tiny)');
    expect(all).toContain('My pick: M');
    expect(all).toContain('Tab: Notes, was: Plan');
    expect(all).toContain('A page of the topic is shown here: status');
  });

  it('never says nothing differs when the versions are not the same', () => {
    const a = plain({}, { page: page({ idea: undefined, extraUnknown: 1 }) });
    const b = plain({ links: { tasks: [], artifacts: [] } }, { page: page({ extraUnknown: 2 }) });
    expect(itemChanges(a, b)).toEqual([
      { key: 'small', label: 'Other', after: 'Something small changed that this list does not name.', plain: true },
    ]);
  });

  it('leaves his ticks and the stamp of a reply out of it', () => {
    const a = plain({}, { page: page({ ticks: { round: 1, done: {} } }) });
    const b = plain({}, { page: page({ ticks: { round: 1, done: { s1: '2026-12-27T00:00:00.000Z' } } }) });
    expect(itemChanges(a, b)).toEqual([]);
  });
});

describe('what changed on an item: the corners', () => {
  const pg = { type: 'got-it', leftOut: [], tabs: [], ticks: { round: 1, done: {} } };
  it('says no "Whose idea" when only one version has a page', () => {
    const none = doc({ type: 'got-it' }, { context: 'Old context' });
    const paged = doc({ type: 'got-it' }, { context: 'New context' }, pg);
    expect(itemChanges(none, paged).map(change => change.label)).toEqual(['Context']);
  });

  it('shows the ferret’s picks in a form, a list of words', () => {
    const form = (recommended: string[]) =>
      doc({
        type: 'form',
        fields: [{ id: 'size', label: 'Which size?', recommended, options: [{ label: 'S' }, { label: 'M' }] }],
      });
    expect(JSON.stringify(itemChanges(form(['S']), form(['S', 'M'])))).toContain('My pick: S, M');
  });

  it('gives a request to both sides, so it is no change of idea and no small change', () => {
    const asked = { ...doc({ type: 'got-it' }, {}, { ...pg, idea: true }), request: {} };
    expect(itemChanges(asked, asked)).toEqual([]);
    const before = doc({ type: 'got-it' }, {}, { ...pg });
    expect(itemChanges({ ...before, request: {} }, { ...before, request: {} })).toEqual([]);
  });
});

describe('what changed on an item: every kind of part', () => {
  const pg = (extra: Record<string, unknown> = {}) => ({
    type: 'todo',
    leftOut: [],
    tabs: [],
    ticks: { round: 1, done: {} },
    ...extra,
  });
  const labels = (a: ItemDoc, b: ItemDoc) => itemChanges(a, b).map(change => change.label);

  it('says steps, sections, the need and a part left out', () => {
    const a = doc({ type: 'got-it' }, {}, pg({ need: 'Do it', steps: [{ id: 's1', text: 'One' }] }));
    const b = doc(
      { type: 'got-it' },
      {},
      pg({
        need: 'Do it now',
        steps: [{ id: 's1', text: 'One', detail: 'with care' }],
        sections: [{ id: 'k', title: 'Cost', body: 'Cheap.' }],
      }),
    );
    expect(labels(a, b)).toEqual(['Now', 'Steps', 'Cost']);
    const left = doc({ type: 'got-it' }, {}, pg({ leftOut: ['where', 'need', 'about'] }));
    expect(itemChanges(left, left)).toEqual([]);
  });

  it('says a Got it and a Later by name, and an answer that went away or came', () => {
    const got = doc({ type: 'got-it' });
    const later = doc({ type: 'later' });
    const choice = doc({
      type: 'choice',
      options: [
        { id: 'north-quay', label: 'North quay' },
        { id: 'south-quay', label: 'South quay' },
      ],
    });
    expect(JSON.stringify(itemChanges(got, later))).toContain('**Later**');
    expect(JSON.stringify(itemChanges(later, got))).toContain('**Got it**');
    const gone = itemChanges(choice, got);
    expect(gone[0]).toMatchObject({ label: 'The answers', before: expect.stringContaining('**North quay**') });
    expect(itemChanges(got, choice)[0]?.after).toContain('**South quay**');
  });

  it('says links, tasks and a changed title', () => {
    const a = doc({ type: 'got-it' }, { title: 'Old' });
    const b = doc(
      { type: 'got-it' },
      { title: 'New', links: { tasks: ['F12'], artifacts: [{ kind: 'plan', title: 'Plan', ref: 'docs/p.md' }] } },
    );
    const text = JSON.stringify(itemChanges(a, b));
    expect(text).toContain('Linked tasks: F12');
    expect(text).toContain('Plan — docs/p.md');
    expect(itemChanges(a, b)[0]).toMatchObject({ label: 'Title', before: 'Old', after: 'New' });
  });

  it('says a tab that came, went, moved to a topic or to work, and one this app does not know', () => {
    const tabs = (...list: object[]) => doc({ type: 'got-it' }, {}, pg({ tabs: list }));
    const a = tabs({ id: 'a', title: 'Plan', body: 'Old.' }, { id: 'u', mystery: true, title: 'Odd' });
    const b = tabs(
      { id: 'a', title: 'Plan', body: 'New.' },
      { id: 'w', fromWork: 'spec', task: 'F12' },
      { id: 'c', fromWork: 'cards', task: 'F13' },
      { id: 'd', fromWork: 'design', task: 'F13' },
    );
    const text = JSON.stringify(itemChanges(a, b));
    expect(text).toContain('Tab: Plan');
    expect(text).toContain('The spec of F12 is shown here');
    expect(text).toContain('The task list of F13 is shown here');
    expect(text).toContain('The design of F13 is shown here');
  });
});

describe('what changed on an item: the corners of the answers, the tabs and the sections', () => {
  const pg = (extra: Record<string, unknown> = {}) => ({
    type: 'todo',
    leftOut: [],
    tabs: [],
    ticks: { round: 1, done: {} },
    ...extra,
  });
  it('says no answers for an action of a kind it does not know', () => {
    expect(itemChanges(doc({ type: 'mystery' }), doc({ type: 'later' }))[0]?.after).toBe('**Later**');
    expect(itemChanges(doc({ type: 'mystery' }), doc({ type: 'mystery' }))).toEqual([]);
  });

  it('says no pick when the picked answer is none of the options', () => {
    const choice = (labels: string[]) => ({
      type: 'choice',
      recommended: 'nope',
      options: labels.map(label => ({ id: label.toLowerCase(), label })),
    });
    const text = JSON.stringify(itemChanges(doc(choice(['A'])), doc(choice(['A', 'B']))));
    expect(text).toContain('**B**');
    expect(text).not.toContain('My pick');
  });

  it('says a form question that has no choices, its label changed', () => {
    const form = (label: string) => ({ type: 'form', fields: [{ id: 'note', label }] });
    expect(itemChanges(doc(form('Why?')), doc(form('Why not?')))[0]).toMatchObject({
      before: '**Why?**',
      after: '**Why not?**',
    });
  });

  it('says a tab of a kind this app does not know by its title, and one with neither title nor words not at all', () => {
    const tabs = (...list: object[]) => doc({ type: 'got-it' }, {}, pg({ tabs: list }));
    const changes = itemChanges(
      tabs({ id: 'x', title: 'Odd' }),
      tabs({ id: 'x', title: 'Odder' }, { id: 'y', fromWork: 'nothing', task: 'F1' }),
    );
    expect(changes.map(change => change.label)).toEqual(['Tab: Odder, was: Odd']);
  });

  it('says steps with and without a detail', () => {
    const steps = (detail?: string) =>
      doc(
        { type: 'got-it' },
        {},
        pg({ steps: [{ id: 's', text: 'Run it', ...(detail === undefined ? {} : { detail }) }] }),
      );
    expect(itemChanges(steps(), steps('twice'))[0]).toMatchObject({
      label: 'Steps',
      before: '- Run it',
      after: '- Run it — twice',
    });
  });

  it('says a section that changed, one that came and one that went, each under its own title', () => {
    const sections = (...list: { id: string; title: string; body: string }[]) =>
      doc({ type: 'got-it' }, {}, pg({ sections: list }));
    const changes = itemChanges(
      sections({ id: 'a', title: 'Cost', body: 'Low.' }, { id: 'b', title: 'Risk', body: 'None.' }),
      sections({ id: 'a', title: 'Cost', body: 'High.' }, { id: 'c', title: 'Time', body: 'Soon.' }),
    );
    expect(changes).toEqual([
      { key: 'section:a', label: 'Cost', before: 'Low.', after: 'High.' },
      { key: 'section:c', label: 'Time', after: 'Soon.' },
      { key: 'section:b', label: 'Risk', before: 'None.' },
    ]);
  });
});
