import { describe, it } from 'bun:test';
import should from 'should';
import {
  maskWhole,
  type WholeAgenda,
  WholeAgendaSchema,
  wholeLine,
  wholeSections,
} from '../../../daemon/lib/mcp/agenda-whole.ts';
import { redactCredentialPatterns } from '../../../daemon/lib/mcp/redaction.ts';
import { REGION, wholeItem } from '../../support/whole-item.ts';

/** An item of the new form, read whole: every text of it is masked by itself and in full, and only then put into a line or a section. */

/** A session token, assembled so that no real-looking one stands in the source. */
const SECRET = ['fys', '_', 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfG'].join('');
const clean = async (text: string): Promise<string> => redactCredentialPatterns(text);
const NOW = Date.parse('2026-11-24T12:00:00.000Z');
const WHO = {
  asker: 'Lizzette',
  state: 'open, waiting for you',
  waitingSince: '2026-11-24T11:00:00.000Z',
  now: NOW,
} as const;

const read = (item: Readonly<Record<string, unknown>>, over: Readonly<Record<string, unknown>> = {}): WholeAgenda =>
  WholeAgendaSchema.parse(wholeItem(item, over));
const sectionsOf = async (whole: WholeAgenda, by = clean) => wholeSections(await maskWhole(whole, by), WHO);
const printed = async (whole: WholeAgenda, by = clean): Promise<string> =>
  (await sectionsOf(whole, by)).map(section => `## ${section.name}\n${section.text}`).join('\n');

/** The same words with a secret behind them, and what is left of them. */
const with_ = (words: string): string => `${words} ${SECRET}`;
const left = (words: string): string => `${words} [redacted]`;

const steps = [{ id: 'one', text: 'Open the lid' }];
const replied = (action: object, answer: object) => ({
  agenda: {
    ...wholeItem(REGION).agenda,
    rounds: [
      { action, after: 'So.', reply: { at: '2026-11-24T11:30:00.000Z', by: 'host', answer } },
      { action: { type: 'got-it' }, after: 'So.' },
    ],
  },
  action: { type: 'got-it' },
});

/** Every text of an item: where it stands, and the item that carries the secret there and nowhere else. */
const FIELDS: readonly (readonly [name: string, words: string, item: () => WholeAgenda])[] = [
  ['the title', 'Title words', () => read({ title: `T ${SECRET}` })],
  ['the need', 'Need words', () => read({ need: with_('Need words') })],
  ['a line over the tabs', 'Line words', () => read({ about: with_('Line words') })],
  ['what this is', 'Context words', () => read({ context: with_('Context words') })],
  ['where we are', 'Where words', () => read({ where: with_('Where words') })],
  ['what happens after', 'After words', () => read({ after: with_('After words') })],
  [
    'the meaning of an option',
    'Option words',
    () => read({ ...REGION, options: [{ label: 'eu-west', detail: with_('Option words') }, { label: 'us-east' }] }),
  ],
  [
    'an option',
    'The pick',
    () => {
      const whole = read(REGION);
      const action = { ...whole.action, options: [{ id: 'us-east', label: with_('The pick') }] } as never;
      return { ...whole, action };
    },
  ],
  [
    'the option that is recommended',
    'The advice',
    () => {
      const whole = read(REGION);
      const action = { ...whole.action, options: [{ id: 'eu-west', label: with_('The advice') }] } as never;
      return { ...whole, action };
    },
  ],
  ['why it is recommended', 'Why words', () => read({ ...REGION, why: with_('Why words') })],
  ['a step', 'Step words', () => read({ type: 'todo', steps: [{ id: 'one', text: with_('Step words') }] })],
  [
    'the detail of a step',
    'Detail words',
    () => read({ type: 'todo', steps: [{ id: 'one', text: 'Open the lid', detail: with_('Detail words') }] }),
  ],
  ['the name of a tab', 'Tab name', () => read({ tabs: [{ id: 'plan', title: with_('Tab name'), body: 'B' }] })],
  ['a tab', 'Tab words', () => read({ tabs: [{ id: 'plan', title: 'Plan', body: with_('Tab words') }] })],
  [
    'the label of a form field',
    'Field label',
    () => read({ type: 'form', fields: [{ id: 'who', type: 'text', label: with_('Field label') }] }),
  ],
  [
    'the name of a form field',
    'Name',
    () => {
      const whole = read({ type: 'form', fields: [{ id: 'who', type: 'text', label: 'Who?' }] });
      return {
        ...whole,
        action: { type: 'form', fields: [{ id: 'who', type: 'text', label: 'Who?', name: with_('Name') }] },
      };
    },
  ],
  [
    'what a form field recommends',
    'Pick',
    () => {
      const whole = read({ type: 'form', fields: [{ id: 'who', type: 'text', label: 'Who?' }] });
      return { ...whole, action: { type: 'form', fields: [{ id: 'who', type: 'one', recommended: [with_('Pick')] }] } };
    },
  ],
  [
    'the title of a section',
    'Part name',
    () =>
      read({
        type: 'long-form',
        sections: [{ id: 'a', title: with_('Part name'), body: 'B', field: { type: 'text' } }],
      }),
  ],
  [
    'a section',
    'Part words',
    () =>
      read({
        type: 'long-form',
        sections: [{ id: 'a', title: 'A', body: with_('Part words'), field: { type: 'text' } }],
      }),
  ],
  [
    'the title of a link',
    'Link name',
    () => read({ links: { tasks: [], artifacts: [{ kind: 'plan', title: with_('Link name'), ref: 'r' }] } }),
  ],
  [
    'where a link leads',
    'Link end',
    () => read({ links: { tasks: [], artifacts: [{ kind: 'plan', title: 'The plan', ref: with_('Link end') }] } }),
  ],
  [
    'the owner’s earlier words',
    'Said before',
    () => read(REGION, replied({ type: 'got-it' }, { effect: 'clarify', text: with_('Said before') })),
  ],
  [
    'the owner’s earlier pick',
    'Picked before',
    () =>
      read(
        REGION,
        replied(
          { type: 'choice', options: [{ id: 'a', label: with_('Picked before') }], recommended: 'a', why: 'W' },
          { effect: 'choose', choice: 'a' },
        ),
      ),
  ],
  [
    'what the owner filled in before',
    'Filled in',
    () => read(REGION, replied({ type: 'got-it' }, { effect: 'done', values: { who: with_('Filled in') } })),
  ],
];

describe('every text of an item is masked by itself', () => {
  it.each(FIELDS.map(([name, words, item]) => [name, words, item] as const))('%s', async (_name, words, item) => {
    const whole = item();
    should(JSON.stringify(whole)).containEql(SECRET);
    const masked = JSON.stringify(await maskWhole(whole, clean));
    should(masked).not.containEql(SECRET);
    // It was masked, not left out: its words come, with the mask behind them.
    const text = await printed(whole);
    should(text).not.containEql(SECRET);
    should(text).containEql(words === 'Title words' ? 'T [redacted]' : left(words));
  });

  it('a text is masked WHOLE before it is cut: a secret on the edge of the list’s cut leaves nothing of itself', async () => {
    const edge = `${'word '.repeat(45)}token ${SECRET}`;
    const line = wholeLine(await maskWhole(read({ need: edge }), clean));
    should(line).containEql('token [red');
    should(line).not.containEql('fys_');
  });

  it('a text the door cannot clean is withheld, and the others still come', async () => {
    const text = await printed(read({ about: 'Bad words' }), async each =>
      each === 'Bad words' ? '[output withheld]' : await clean(each),
    );
    should(text).containEql('You wanted: [output withheld]');
    should(text).containEql('The relay is built.');
  });
});

describe('the item as sections', () => {
  it('a choice: its need is the question, and each option says what it means', async () => {
    const sections = await sectionsOf(
      read({
        ...REGION,
        context: 'The relay lets a phone reach this computer.',
        tabs: [{ id: 'costs', title: 'Costs', body: '| a | b |\n| - | - |\n| 1 | 2 |' }],
        links: { tasks: ['F12'], artifacts: [{ kind: 'plan', title: 'The plan', ref: 'docs/plan.md' }] },
      }),
    );
    should(sections.map(section => section.name)).eql(['Overview', 'Now', 'Costs']);
    should(sections[0]?.text.split('\n')).eql([
      'Title: Region choice',
      'Raised by: Lizzette',
      'State: open, waiting for you. Kind: choice.',
      'Waiting since: 2026-11-24T11:00:00.000Z (1 h ago).',
      'The question: Which region should the relay use?',
      'You wanted: The relay needs a home.',
      'Options:',
      '- eu-west — Near the owner.',
      '- us-east',
      'Recommended: eu-west — It is the nearest one.',
      'After the answer: I set the relay up there.',
      'Tasks: &F12',
      'Links:',
      '- The plan: docs/plan.md',
    ]);
    should(sections.slice(1).map(section => section.text)).eql([
      'The relay lets a phone reach this computer.\n\nThe relay is built.\n\nWhich region should the relay use?',
      '| a | b |\n| - | - |\n| 1 | 2 |',
    ]);
  });

  it('a to-do: its steps with the ticks of the owner, and their details', async () => {
    const item = wholeItem({
      type: 'todo',
      steps: [...steps, { id: 'two', text: 'Close it', detail: 'Softly.\nTwice.' }],
    });
    item.page.ticks.done = { one: '2026-11-24T11:30:00.000Z' };
    const [overview] = await sectionsOf(WholeAgendaSchema.parse(item));
    should(overview?.text).containEql('Steps:\n1. [x] Open the lid\n2. [ ] Close it\n    Softly.\n    Twice.');
    should(overview?.text).not.containEql('Form field');
  });

  it('a form and a long form: what each field asks', async () => {
    const options = [{ label: 'Red', description: 'Loud' }, { label: 'Blue' }];
    const form = read({
      type: 'form',
      fields: [{ id: 'colour', type: 'one', label: 'Which colour?', name: 'Colour', options, recommended: ['Blue'] }],
    });
    should((await sectionsOf(form))[0]?.text).containEql(
      'Form field Colour (one): Which colour? [Red — Loud | Blue] Recommended: Blue',
    );
    const long = await sectionsOf(
      read({
        type: 'long-form',
        sections: [
          { id: 'why', title: 'Why now', body: 'It is late.' },
          { id: 'say', title: 'Your word', body: 'Say it.', field: { type: 'text' } },
          { id: 'mute', title: 'Quiet', body: '' },
        ],
      }),
    );
    should(long.slice(2)).eql([
      { id: 'why', name: 'Why now', text: 'It is late.' },
      { id: 'say', name: 'Your word', text: 'Say it.\n\nForm field Answer (text)' },
    ]);
  });

  it('a page that stands elsewhere says where; two sections never share a name', async () => {
    const sections = await sectionsOf(
      read({
        context: 'C',
        tabs: [
          { id: 'plan', 'from-topic': 'plan' },
          { id: 'spec', 'from-work': 'spec', task: 'F12' },
          { id: 'mine', title: 'Now', body: 'Mine' },
        ],
      }),
    );
    should(sections.map(section => [section.name, section.text])).eql([
      ['Overview', sections[0]?.text],
      ['Now (item)', 'C\n\nThe relay is built.\n\nWhich region should the relay use?'],
      ['plan', 'This tab shows a page of the topic #T3. Read it in the Ferretry app.'],
      ['spec', 'This tab shows the spec of &F12. Read it in the Ferretry app.'],
      ['Now', 'Mine'],
    ]);
  });

  it('what the owner said before: a pick by its words, a form, words alone and a bare Got it', async () => {
    const rounds = (answers: readonly (readonly [object, object])[]) => ({
      agenda: {
        ...wholeItem(REGION).agenda,
        rounds: answers.map(([action, answer]) => ({
          action,
          after: 'So.',
          reply: { at: '2026-11-24T11:30:00.000Z', by: 'host', answer },
        })),
      },
    });
    const gotIt = { type: 'got-it' };
    const whole = read(
      REGION,
      rounds([
        [wholeItem(REGION).action, { effect: 'choose', choice: 'us-east', text: 'For now' }],
        [wholeItem(REGION).action, { effect: 'choose', choice: 'gone' }],
        [gotIt, { effect: 'done', values: { a: 'x', b: ['y', 'z'] } }],
        [gotIt, { effect: 'clarify', text: 'Wait a day' }],
        [gotIt, { effect: 'done' }],
      ]),
    );
    should((await sectionsOf(whole)).find(section => section.name === 'Replies')?.text.split('\n')).eql([
      '[the owner, 30 min ago] chose "us-east" — For now',
      '[the owner, 30 min ago] chose "gone"',
      '[the owner, 30 min ago] a = x — b = y, z',
      '[the owner, 30 min ago] Wait a day',
      '[the owner, 30 min ago] Got it',
    ]);
  });

  it('an item from before: what was left out is not said, every other word stands in Now, and an idea of its own is called one', async () => {
    const { page, agenda, ...item } = wholeItem({}, { etag: 'A12.v4', answeredInChat: false });
    const { overview: _overview, ...before } = page as Record<string, unknown>;
    const sections = await sectionsOf(
      WholeAgendaSchema.parse({
        ...item,
        agenda: { ...agenda, premise: 'A home for it.', whereWeAre: 'Which region?' },
        page: {
          ...before,
          leftOut: ['where', 'tabs'],
          need: 'Which region?',
          basis: 'The plan of Friday.',
          idea: true,
        },
      }),
    );
    should(sections.map(section => section.name)).eql(['Overview', 'Now']);
    const text = sections[0]?.text ?? '';
    should(text).containEql('Raised by: Lizzette (its own idea)');
    should(text).containEql('Kind: got-it. Revised: version 4.');
    should(text).containEql('Only the Ferretry app can answer this one.');
    should(text).containEql('My idea: A home for it.');
    should(sections[1]?.text).equal('Based on: The plan of Friday.\n\nWhich region?');
  });

  it('an item of a part of the program has no page: what it is about is the question, and its context comes whole', async () => {
    const { page: _page, ...plain } = wholeItem(REGION);
    const whole = WholeAgendaSchema.parse({
      ...plain,
      answeredInChat: undefined,
      agenda: { ...plain.agenda, context: 'All of it.' },
    });
    const sections = await sectionsOf(whole);
    should(sections[0]?.text).containEql('The question: The relay needs a home.');
    // It is the question already, so it does not stand there again as a line.
    should(sections[0]?.text).not.containEql('About: ');
    should(sections[1]?.name).equal('Now');
    should(sections[1]?.text).containEql('All of it.');
    // No word of the daemon on it reads as: the app.
    should(whole.answeredInChat).be.false();
    should(wholeLine(await maskWhole(whole, clean))).equal(
      'Region choice — The relay needs a home. Options: eu-west, us-east (recommended: eu-west). Only the Ferretry app can answer this one.',
    );
  });

  it('the words a line keeps behind More are read out with it, masked, also those of the line that is the question', async () => {
    // It asks nothing in words, so its first line is the question.
    const item = wholeItem({ context: 'The page is built:', need: '- it runs\n- it is cheap' });
    const overview = [
      { label: 'Context', text: 'The page opens in two seconds.', more: with_('make it quick, I lose people') },
      { label: 'About', text: 'The shop page.', more: 'the one with the cakes' },
      { label: 'Idea', text: 'Smaller pictures.' },
    ];
    const [first] = await sectionsOf(WholeAgendaSchema.parse({ ...item, page: { ...item.page, overview } }));
    const lines = (first?.text ?? '').split('\n');
    should(lines.filter(line => line.includes('The page opens in two seconds.'))).eql([
      'The question: The page opens in two seconds.',
    ]);
    should(lines).containEql(`Context, in their words: ${left('make it quick, I lose people')}`);
    should(lines).containEql('About: The shop page.');
    should(lines).containEql('About, in their words: the one with the cakes');
    should(first?.text).not.containEql('Idea, in their words');
  });

  it('one that asks nothing in words: the first line over its tabs is what the list says', async () => {
    const whole = read({ context: 'The relay is built:', need: '- it runs\n- it is cheap' });
    should(wholeLine(await maskWhole(whole, clean))).equal('Region choice — The relay needs a home.');
  });
});
