import { describe, it } from 'bun:test';
import {
  AgendaRaiseSchema,
  MAX_CONTEXT,
  MAX_ITEM_TABS,
  NOTICE_LINE_LENGTH,
  raisedWithTabs,
} from '@ferretry/core-asks/contract/v2';
import { itemWordFaults } from '@ferretry/core-asks/contract/v2/testing';
import should from 'should';
import { approvalInputOf, asWritten, MAX_WORK_SPEC_BYTES, specBytes, whoApproves } from '../../../contract/index.ts';
import { type PlanItemInput, planItemWords } from '../../../daemon/lib/work/plan-item.ts';

/** THE WORDS OF "APPROVE THE PLAN": the first screen says what will be done, and what to look at; the tab holds it all. */

const plan = (goals: readonly string[], rest = ''): string =>
  [
    '## Goal',
    '',
    'The seed list says when to sow.',
    '',
    '## Done when',
    '',
    ...goals.map((goal, at) => `- G${String(at + 1)}: ${goal}`),
    rest,
  ].join('\n');
const words = (input: Partial<PlanItemInput> = {}) =>
  planItemWords({
    name: 'Seed list for spring',
    goal: 'The seed list says when to sow.',
    markdown: plan(['every seed has a month', 'the list prints on one page']),
    riskTags: [],
    reasons: ['owner-idea'],
    ...input,
  });
/** The whole spec as the tabs hold it, without the program's own lines. */
const shown = (tabs: ReturnType<typeof words>['tabs']): string =>
  tabs
    .map(tab =>
      tab.body
        .replace(/^The whole spec[^\n]*\n\n---\n\n/u, '')
        .replace(/\n\n---\n\nIt goes on in the tab “[^”]*”\.$/u, ''),
    )
    .join('\n');
const taken = (item: ReturnType<typeof words>) => {
  const { tabs, ...agenda } = AgendaRaiseSchema.parse({
    agenda: {
      title: 'Approve the spec',
      topic: 'A7',
      premise: item.premise,
      context: item.context,
      whereWeAre: item.whereWeAre,
      rounds: [{ action: { type: 'got-it' }, after: 'Nothing.' }],
    },
    tabs: item.tabs,
  });
  return raisedWithTabs(agenda.agenda, tabs ?? []);
};

describe('the words of "Approve the spec"', () => {
  it('should say first that work has begun, with its open pull requests, and say nothing of it when there are none', () => {
    const pull = (number: number) => ({ url: `https://github.com/o/r/pull/${String(number)}`, number });
    const { whereWeAre } = words({ pulls: [pull(2)] });
    should(whereWeAre).startWith(
      'The spec waits for your yes.\n\nWork on it has begun already and is not merged: [pull request 2](https://github.com/o/r/pull/2).\n\n',
    );
    // The agenda takes the item with the link in it.
    should(taken(words({ pulls: [pull(2)] })).context).containEql('What I need from you');
    should(words({ pulls: [1, 2, 3, 4, 5].map(pull) }).whereWeAre).containEql('pull/3) and 2 more.');
    should(words().whereWeAre).not.containEql('begun already');
    should(words({ pulls: [] }).whereWeAre).equal(words().whereWeAre);
  });
  it('should say the wish, the goals without their ids, and nothing to look at when there is no real reason', () => {
    const item = words();

    should(item.premise).equal(
      'The spec for the task “Seed list for spring” waits for your yes.\n> The seed list says when to sow.',
    );
    should(item.whereWeAre).equal(
      [
        'The spec waits for your yes.',
        '',
        'The spec says this will be done:',
        '',
        '- every seed has a month',
        '- the list prints on one page',
      ].join('\n'),
    );
    should(item.context).equal('Say whether this is what you want. The whole spec is in the tab Spec.');
    should(item.tabs.map(tab => [tab.id, tab.title])).eql([['plan', 'Spec']]);
    should(itemWordFaults({ premise: item.premise, where: item.whereWeAre, context: item.context })).eql([]);
    should(JSON.stringify([item.premise, item.whereWeAre, item.context])).not.match(/version|moves on/iu);
  });

  it('should list five of twelve goals and say how many more there are', () => {
    const goals = Array.from({ length: 12 }, (_, at) => `row ${String(at + 1)} is right`);
    const item = words({ markdown: plan(goals) });

    should(item.whereWeAre).containEql('- row 5 is right\n- and 7 more, in the tab Spec');
    should(item.whereWeAre).not.containEql('row 6 is right');
    should(shown(item.tabs)).containEql('row 12 is right');
  });

  it('should list exactly five goals with no line about more', () => {
    should(words({ markdown: plan(['a', 'b', 'c', 'd', 'e']) }).whereWeAre).not.containEql('more, in the tab');
  });

  it('should say that a plan names no goals, whether the part is missing or empty, and still show the wish and the plan', () => {
    for (const markdown of ['## Goal\n\nSow.', '## Goal\n\nSow.\n\n## Done when\n\n'])
      for (const item of [words({ markdown })]) {
        should(item.whereWeAre).startWith('The spec waits for your yes.\n\nThe spec names no goals');
        should(item.premise).containEql('The seed list says when to sow.');
        should(shown(item.tabs)).equal(markdown.replace(/\r/gu, ''));
      }
  });

  it('should show goals written as plain lines or without an id, and never drop them', () => {
    const { whereWeAre } = words({ markdown: '## Done when\n\nThe list is on the fridge.\n\n- *G2*: it is readable' });

    should(whereWeAre).containEql('- it is readable');
    should(whereWeAre).containEql('- The list is on the fridge.');
  });

  it('should cut a long goal at a word, and a goal that starts like a list or a heading stays one goal', () => {
    const { whereWeAre } = words({ markdown: plan([`${'word '.repeat(60)}end`, '# five', '2. second', '- dash']) });
    const lines = whereWeAre.split('\n').filter(line => line.startsWith('- '));

    should(lines[0]).match(/ word…$/u);
    should(lines.slice(1)).eql(['- \\# five', '- 2\\. second', '- \\- dash']);
  });

  it('should put every real reason on the first screen in plain words, and never a rule that only names whose idea it was', () => {
    const { whereWeAre } = words({
      riskTags: ['data', 'money', 'security', 'prod', 'hard-to-undo', 'contract'],
      reasons: ['new-decision', 'crossed-bound', 'step-without-undo', 'topic-asks', 'owner-idea'],
    });

    should(whereWeAre).endWith(
      '**Before you say yes:** It changes stored data. It can spend money. It touches sign-in or security. It changes something people use now. It is hard to undo. It makes a decision you have not made yet. It goes past a limit you agreed to before. It has a step that names no way back.',
    );
  });

  const deciding = (...rows: readonly string[]) =>
    words({
      markdown: plan(['the seeds are sorted'], ['', '## Decisions', '', ...rows.map(row => `- ${row}`)].join('\n')),
      reasons: ['new-decision'],
    }).whereWeAre;

  it('should name the decision that is new, in the words of the plan, and none that was made before', () => {
    should(deciding('Sort by month, not by name (new)', 'Keep the paper list (rule)')).endWith(
      '**Before you say yes:** The spec makes a decision you have not made yet, in its own words:\n\n- Sort by month, not by name',
    );
  });

  it('should name three at most and count the rest, after the other reasons', () => {
    const rows = ['one page', 'a green cover', 'beans first', 'no pictures', 'a big font'].map(row => `${row} (new)`);
    should(deciding(...rows.slice(0, 3))).endWith(
      'The spec makes 3 decisions you have not made yet, in its own words:\n\n- one page\n- a green cover\n- beans first',
    );
    should(deciding(...rows)).endWith('- one page\n- a green cover\n- beans first\n- and 2 more, in the tab Spec');
    const both = words({
      markdown: plan(['the seeds are sorted'], '\n## Decisions\n\n- one page (new)'),
      riskTags: ['data'],
      reasons: ['new-decision', 'crossed-bound'],
    });
    should(both.whereWeAre).endWith(
      '**Before you say yes:** It changes stored data. It goes past a limit you agreed to before. The spec makes a decision you have not made yet, in its own words:\n\n- one page',
    );
    should(() => taken(both)).not.throw();
  });

  it('should cut a long decision at a word, show its marks as written, and name none when the plan asks for another reason', () => {
    const long = deciding(`${'word '.repeat(60)}(new)`, '# a heading_ [x](y) (new)')
      .split('\n')
      .slice(-2);
    should(long[0]?.length).be.belowOrEqual(145);
    should(long[1]).startWith('- \\# a heading\\_ \\[x](y)');
    const other = words({
      markdown: plan(['the seeds are sorted'], '\n## Decisions\n\n- one page (new)'),
      reasons: ['crossed-bound'],
    });
    should(other.whereWeAre).endWith('**Before you say yes:** It goes past a limit you agreed to before.');
  });

  // The rows of two real plans of 25 December: a small model writes the mark at the FRONT.
  const REAL_A = [
    'owner: The command takes one file name, as the owner asked.',
    'rule: Empty text throws `EmptyTextError`, as house rule 2 says.',
    'new: A word must hold a letter or a digit, so a lone dash is not counted.',
    'new: A missing file exits 1 with "cannot read".',
  ];
  const REAL_B = [
    'owner: the command is `pebble count <file>`, as the owner wrote it.',
    'rule: a word is a run of letters or digits, so numbers such as `3` count. Spaces and signs do not.',
    'rule: an empty or blank file exits 1 with "has nothing to count", following house rule 2 (`EmptyTextError`).',
    'lead: the missing-file message goes to stderr, exit 1.',
  ];

  it('should never call his own words or a rule a decision he has not made, when the mark stands at the front', () => {
    should(deciding(...REAL_A)).endWith(
      'The spec makes 2 decisions you have not made yet, in its own words:\n\n- A word must hold a letter or a digit, so a lone dash is not counted\n- A missing file exits 1 with "cannot read"\n- and 2 that the spec calls yours already, or a rule: check them in the tab Spec',
    );
    // What the lead decided, he did not.
    should(deciding(...REAL_B)).endWith(
      'The spec makes a decision you have not made yet, in its own words:\n\n- the missing-file message goes to stderr, exit 1\n- and 3 that the spec calls yours already, or a rule: check them in the tab Spec',
    );
    for (const row of [
      '**owner:** one page',
      '**Owner**: one page',
      '(owner) one page',
      '[rule] one page',
      'Rule : one page',
    ])
      should(deciding(row, 'a green cover (new)')).endWith(
        'in its own words:\n\n- a green cover\n- and 1 that the spec calls yours already, or a rule: check it in the tab Spec',
      );
    // Another word, no mark, or a "new" beside it: it stays new, and only a known mark is left out of the words.
    should(deciding('owner: one page (new)', 'team: beans first', 'owners get a list')).endWith(
      '3 decisions you have not made yet, in its own words:\n\n- one page\n- team: beans first\n- owners get a list',
    );
  });

  it('should leave out the mark alone, and never the start of the decision', () => {
    const rows = ['new: --force is the default', 'new: -5 degrees is allowed', 'lead: `_draft` files are skipped'];
    should(deciding(...rows)).endWith(
      '\n- \\--force is the default\n- \\-5 degrees is allowed\n- \\_draft files are skipped',
    );
    should(deciding('(new) — one page', 'new - beans first')).endWith('\n- one page\n- new - beans first');
  });

  it('should say so when the plan calls every decision his or a rule, and still ask', () => {
    // A mark with no words after it is nobody's claim.
    should(deciding('new:')).endWith('**Before you say yes:** It makes a decision you have not made yet.');
    should(deciding(...REAL_B.slice(0, 3))).endWith(
      '**Before you say yes:** The spec says its decisions are yours already, or follow a rule: check them in the tab Spec.',
    );
    // The approval reads the mark at the END alone: a mark at the front never saves a yes.
    const input = { kind: 'make', subject: 'spec', idea: 'agent', autonomy: 'own', riskTags: [] } as const;
    const asks = (row: string) =>
      whoApproves(approvalInputOf({ ...input, crossedBound: false, mitigation: false }, `## Decisions\n\n- ${row}\n`))
        .approver;
    should(asks('rule: one page')).equal('lead');
    should(asks('one page (rule)')).equal('none');
  });

  it('should say nothing about money or a limit by itself', () => {
    should(JSON.stringify(words({ markdown: plan(['the seeds are sorted']) }))).not.match(/money|limit|cost/iu);
  });

  it('should put how the plan fits the open work before the goals, and whether it is checked in a loop under them', () => {
    const { whereWeAre } = words({
      fits: 'It joins “Seed boxes”.',
      loop: 'Loop: no. A mistake here is easy to see and to undo.',
    });

    should(whereWeAre).startWith(
      'The spec waits for your yes.\n\nIt joins “Seed boxes”.\n\nThe spec says this will be done:',
    );
    should(whereWeAre).containEql(
      '- the list prints on one page\n\nLoop: no. A mistake here is easy to see and to undo.',
    );
  });

  it('should say the first line whole or not at all: a name that does not fit, or a goal that does not, is left out and not cut', () => {
    const name = 'a long name '.repeat(20);
    const goal = 'a goal that says a great deal '.repeat(30);
    for (const premise of [words({ name, goal }).premise, words({ name: 'Seed list', goal }).premise])
      should(premise).not.containEql('…');
    should(words({ name, goal }).premise).equal('The spec for a task waits for your yes.');
    should(words({ name: 'Seed list', goal: 'Sow in March.\n\nWater twice.' }).premise).equal(
      'The spec for the task “Seed list” waits for your yes.\n> Sow in March.\n> Water twice.',
    );
    should(words({ goal: '   ' }).premise).equal('The spec for the task “Seed list for spring” waits for your yes.');
  });

  it('should keep the first line short with the longest names, and say something with no goal', () => {
    should(words({ name: 'n '.repeat(200), goal: 'g '.repeat(400) }).premise.length).be.belowOrEqual(
      NOTICE_LINE_LENGTH,
    );
    should(words({ goal: '' }).premise).equal('The spec for the task “Seed list for spring” waits for your yes.');
    should(shown(words({ markdown: ' \n' }).tabs)).equal('The spec is empty.');
  });

  it('should escape what Markdown eats or hides, and leave code and plain words alone', () => {
    should(asWritten("slugify(title, { separator: '_' }) gives watering_the_tomatoes")).equal(
      "slugify(title, { separator: '\\_' }) gives watering_the_tomatoes",
    );
    should(asWritten('2 * 3, *not bold*, ~~kept~~')).equal('2 * 3, \\*not bold\\*, \\~\\~kept\\~\\~');
    should(asWritten("`a_*b*` and '_'")).equal("`a_*b*` and '\\_'");
    should(asWritten('[//]: # (x) and [a](b) &amp; c && d \\')).equal(
      '\\[//]: # (x) and \\[a](b) &amp;amp; c && d \\\\',
    );
    should(asWritten('one ` tick, a <!-- hidden --> word, C:\\*')).equal(
      'one \\` tick, a &lt;!-- hidden --> word, C:\\\\\\*',
    );
  });

  it('should show a hidden comment of the plan in the tab, keep its bold, its slanted words and its code blocks', () => {
    const markdown =
      '## Steps\n\n<!-- also delete the old list -->\n\n- **Sow** the _peas_\n\n```\n<!-- _as is_ -->\n```';

    should(shown(words({ markdown }).tabs)).equal(
      '## Steps\n\n&lt;!-- also delete the old list -->\n\n- **Sow** the _peas_\n\n```\n<!-- _as is_ -->\n```',
    );
  });

  it('should hold the largest plan whole, over several tabs, and stay inside every limit of an item', () => {
    const row = 'A line of the plan that says one more thing about the garden.\n';
    const long = row.repeat(Math.floor(MAX_WORK_SPEC_BYTES / row.length));
    const item = words({ markdown: long });

    should(item.tabs.length).equal(2);
    should(item.tabs.map(tab => tab.title)).eql(['Spec', 'Spec, part 2']);
    should(item.context).endWith('The whole spec is in the tabs Spec and Spec, part 2.');
    should(item.tabs[0]?.body).endWith('It goes on in the tab “Spec, part 2”.');
    should(shown(item.tabs)).equal(long);
    taken(item);
  });

  it('should hold the worst largest plans too: only marks, one endless line, one endless code block, emoji', () => {
    const size = MAX_WORK_SPEC_BYTES;
    const cases = {
      marks: '*_<~'.repeat(Math.floor(size / 4)),
      line: 'a'.repeat(size),
      code: `\`\`\`ts\n${'const row = 1;\n'.repeat(Math.floor((size - 12) / 15))}\`\`\``,
      emoji: `a${'🌱'.repeat(Math.floor((size - 1) / 4))}`,
    };
    for (const [name, markdown] of Object.entries(cases)) {
      should(specBytes(markdown)).be.belowOrEqual(size);
      const item = words({ markdown });
      should(item.tabs.length).be.belowOrEqual(MAX_ITEM_TABS);
      should(taken(item).context.length).be.belowOrEqual(MAX_CONTEXT);
      const all = shown(item.tabs);
      if (name === 'code') {
        should(all.split('const row = 1;')).have.length(markdown.split('const row = 1;').length);
        // A block that runs over a page is closed there and opened again, so no page is half a block.
        for (const tab of item.tabs) should((tab.body.match(/^```/gmu) ?? []).length % 2).equal(0);
      } else if (name === 'marks') {
        // Each mark written out would double it past the limit: it stands in a code block, on every page.
        should(all.replaceAll(/^~{3}$|\n/gmu, '')).equal(markdown);
        for (const tab of item.tabs) should((tab.body.match(/^~{3}$/gmu) ?? []).length).equal(2);
      } else should(all.replaceAll('\n', '')).equal(markdown);
    }
  });
});
