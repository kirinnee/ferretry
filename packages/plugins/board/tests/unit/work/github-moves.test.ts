import { describe, it } from 'bun:test';
import { fromMarkdown } from 'mdast-util-from-markdown';
import should from 'should';
import {
  type PrLink,
  specTemplate,
  type Task,
  type TaskId,
  type WorkBlock,
  workSpecOf,
} from '../../../contract/index.ts';
import type { PrUpdate } from '../../../daemon/lib/board/pr-cache.ts';
import { asksMergedGreen, isMergedIn, mergedAll, mergedWords } from '../../../daemon/lib/work/github-moves.ts';
import { NOW } from '../../support/board.ts';
import { workTask, workWorld } from '../../support/work.ts';
import { shippedIn, targetEvents } from '../../../daemon/lib/board/graph.ts';
import { triage } from './fixtures.ts';
import { livePrs } from '../../../contract/pr-selection.ts';

const SPEC = [
  '# Make spec',
  '',
  '## Goal',
  '',
  'Ship it.',
  '',
  '## Built check',
  '',
  'merged green',
  '',
  '## Proven check',
  '',
  'none',
].join('\n');

const HEAD = 'c'.repeat(40);

const pr = (overrides: Partial<PrLink> = {}): PrLink => ({
  url: 'https://github.com/o/r/pull/1',
  number: 1,
  repo: 'o/r',
  state: 'merged',
  draft: false,
  checks: 'passing',
  checksRevision: HEAD,
  mergedAt: NOW,
  mergeSha: 'a'.repeat(40),
  releasedIn: null,
  polledAt: NOW,
  ...overrides,
});

const makeTask = (work: Partial<WorkBlock> = {}, prs: readonly PrLink[] = [pr()], spec = SPEC): Task => {
  const base = workTask(
    { kind: 'make', stage: 'work', triage: triage(), spec: workSpecOf({ version: 1, markdown: spec }), ...work },
    {},
  );
  return { ...base, links: { ...base.links, prs: [...prs] } };
};

const URL = 'https://github.com/o/r/pull/1';
/** What a poll of the watch says of the one pull request. */
const seen = (over: object = {}): PrUpdate =>
  ({
    link: [],
    observed: [
      {
        ...{ url: URL, state: 'merged', draft: false, checks: 'passing', checksSha: HEAD, headRef: 'feat/x' },
        ...{ baseRef: 'main', intoDefault: true, mergedAt: NOW, mergeSha: 'a'.repeat(40) },
        ...over,
      },
    ],
    releases: [],
  }) as PrUpdate;
const opened = (over: Partial<PrLink> = {}): PrLink =>
  pr({ state: 'open', checks: 'pending', mergedAt: null, mergeSha: null, ...over });
const ID = 'F1' as TaskId;
const notes = (task: Task | null | undefined): readonly string[] =>
  (task?.history ?? []).flatMap(event => (event.type === 'note' ? [event.text] : []));

/** A bullet list `depth` levels deep, one item per level, indented two spaces per level. */
const nested = (depth: number): string =>
  Array.from({ length: depth }, (_, level) => `${'  '.repeat(level)}- item ${level}`).join('\n');

describe('asksMergedGreen', () => {
  const section = (words: string): string => `## Built check\n${words}\n`;

  it.each([
    ['plain line', 'merged green', true],
    ['case and final period', 'MeRgEd GrEeN.', true],
    ['three spaces (still a paragraph to the tree)', '   merged green', true],
    ['four spaces', '    merged green', false],
    ['tab', '\tmerged green', false],
    ['blank edges', '\n\nmerged green\n\n', true],
    ['round 1 negation', 'not merged green yet', false],
    ['second sentence', 'merged green. Run the smoke test.', false],
    ['round 5 indented example', 'merged green\n\n    bun test', false],
    ['round 6 indented continuation', 'merged green\n    and the staging smoke test passes.', false],
    ['fenced example beside the phrase', 'merged green\n```sh\nbun test\n```', false],
    ['empty fence beside the phrase', 'merged green\n```\n```', false],
    ['hint comment beside the phrase (a template hint is dropped)', 'merged green\n<!-- more -->', true],
    [
      'multi-line comment beside the phrase (one pure comment: no reader sees it)',
      'merged green\n<!-- more\nlines -->',
      true,
    ],
    ['inline comment beside the phrase', 'merged green <!-- more -->', false],
    ['hint comment before the phrase (a template hint is dropped)', '<!-- more -->\nmerged green', true],
  ])('requires exactly one non-blank source line: %s', (_name, words, expected) => {
    should(asksMergedGreen(section(words))).equal(expected);
  });

  it('should read the phrase from the Built check section only', () => {
    // Arrange
    const elsewhere = SPEC.replace('merged green', 'Run the suite.').replace('none', 'merged green');
    const commented = SPEC.replace('merged green', '<!-- merged green -->\nRun the suite.');

    // Act / Assert
    should(asksMergedGreen(SPEC)).equal(true);
    should(asksMergedGreen(elsewhere)).equal(false);
    should(asksMergedGreen(commented)).equal(false);
    should(asksMergedGreen(undefined)).equal(false);
    should(asksMergedGreen('## BUILT CHECK ##\nMerged Green')).equal(true);
  });

  it('should ask for the merge ONLY when the section says exactly that: another check, a negation or other words leave it to a person', () => {
    // Arrange
    const section = (words: string): string => SPEC.replace('merged green', words);

    // Act / Assert
    should(asksMergedGreen(section('  merged green  '))).equal(true);
    should(asksMergedGreen(section('MERGED GREEN'))).equal(true);
    should(asksMergedGreen(section('Do not mark built when merged green. Run the local smoke test first.'))).equal(
      false,
    );
    should(asksMergedGreen(section('merged green\nand the smoke test passes'))).equal(false);
    should(asksMergedGreen(section('not merged green'))).equal(false);
    should(asksMergedGreen(section('The change is merged green.'))).equal(false);
    should(asksMergedGreen(section('```\nmerged green\n```'))).equal(false);
    should(asksMergedGreen(section('merged green.'))).equal(true);
    should(asksMergedGreen(section('Merged Green.'))).equal(true);
    should(asksMergedGreen(section('merged green..'))).equal(false);
    should(asksMergedGreen(section('merged green\n\n```sh\nbun test\n```'))).equal(false);
    should(asksMergedGreen(SPEC.replace('## Built check', '## Something else'))).equal(false);
  });
});

describe('asksMergedGreen: an example in a code block is not the criterion', () => {
  const only = (words: string): string =>
    `## Goal\n\nShip it.\n\n## Built check\n\n${words}\n\n## Rollback\nRevert the change.`;

  it('should not ask for the merge when the phrase sits in indented code (four spaces or a tab)', () => {
    should(asksMergedGreen(only('    merged green'))).equal(false);
    should(asksMergedGreen(only('\tmerged green'))).equal(false);
    should(asksMergedGreen(only('        merged green.'))).equal(false);
  });

  it('should not ask for the merge when the phrase sits in a fence, and not for the negation of round 1', () => {
    should(asksMergedGreen(only('```\nmerged green\n```'))).equal(false);
    should(asksMergedGreen(only('~~~\nmerged green\n~~~'))).equal(false);
    should(asksMergedGreen(only('Do not mark built when merged green. Run the local smoke test first.'))).equal(false);
  });

  it('should leave an indented example beside the phrase to a human (round 5)', () => {
    should(asksMergedGreen(only('merged green\n\n    bun test'))).equal(false);
  });
});

describe('asksMergedGreen: what two readers do not agree on is for a person', () => {
  it.each([
    [
      'round 7 comment-glued heading',
      '## Built check\nmerged green\n<!-- Draft note --> ## Rollback\nRun the staging smoke test.',
    ],
    ['round 7 list-nested heading', '## Scope\n- Rejected example:\n  ## Built check\n  merged green'],
    ['round 1 negation', '## Built check\nnot merged green yet'],
    ['round 5 indented example', '## Built check\nmerged green\n\n    bun test'],
    ['round 6 indented continuation', '## Built check\nmerged green\n    and the staging smoke test passes.'],
    ['setext boundary', '## Built check\nmerged green\n---'],
    ['hashtag is content', '## Built check\nmerged green\n#hashtag'],
    ['second heading', '## Built check\nmerged green\n## Built check\nmerged green'],
    ['second heading in a fence', '## Built check\nmerged green\n## Rollback\n```\n## Built check\n```'],
    ['second indented heading', '## Built check\nmerged green\n## Rollback\n  ## Built check'],
    ['noncanonical heading', '### Built check\nmerged green'],
    ['heading suffix', '## Built check later\nmerged green'],
    ['round 8 NBSP heading', '## Built check\nmerged green\n##\u00a0Verification\nRun the staging smoke test.'],
    ['round 8 vertical-tab heading', '## Built check\nmerged green\n#\vVerification\nRun the staging smoke test.'],
    ['round 8 CRLF heading boundary', '## Built check\r\nmerged green\r\n\u2003## Verification\r\nRun the smoke test.'],
    ['round 8 lone CR line', '## Built check\rmerged green\rRun the staging smoke test.'],
    [
      'round 9 setext second Built check',
      '## Goal\nShip it.\n## Built check\nmerged green\n\n## Notes\nBuilt check\n-----------\nRun the staging smoke test.',
    ],
    [
      'round 9 unclosed fence before the heading',
      '## Goal\nShip it.\n## Done when\n- G1: smoke test passes\n## Notes\n~~~\nold template:\n## Built check\nmerged green',
    ],
    ['round 9 an HTML block', '<details>\n## Built check\nmerged green\n</details>'],
    ['round 9 a Built check title in a deeper heading', '## Built check\nmerged green\n#### built check ####\nRun it.'],
    ['round 9 a plain line that names a Built check', '## Built check\nmerged green\n\nBuilt check'],
    ['round 9 an indented heading that names a Built check', '## Built check\nmerged green\n\n  ## Built check'],
    [
      'round 9 a deeper heading is content to the shared spec reader (the two readers disagree)',
      '## Built check\nmerged green\n###### Rollback\nRevert.',
    ],
    ...[
      ['list-item second Built check', '- ## Built check\n  Run the staging smoke test.'],
      ['ordered-list second Built check', '1. ## Built check\n   Run the staging smoke test.'],
      ['setext second Built check inside a list item', '1.  Built check\n    ----\n    Run the staging smoke test.'],
      ['entity second Built check', '## Built&#32;check\nRun the staging smoke test.'],
      ['emphasis second Built check', '## **Built check**\nRun the staging smoke test.'],
      ['double-space second Built check', '## Built  check\nRun the staging smoke test.'],
      ['entity spelling of a letter', '## B&#117;ilt check\nRun the staging smoke test.'],
      ['entity anywhere, even in prose', 'Fish &amp; chips.\n\n## Built check\nmerged green'],
      [
        'prose that mentions the built check elsewhere',
        'Do not skip the built check before shipping.\n\n## Built check\nmerged green',
      ],
      ['full-width look-alike spelling', '## Ｂuilt check\nmerged green'],
      [
        'a second Built check with a suffix',
        '## Built check\nmerged green\n\n## Built checks\nRun the staging smoke test.',
      ],
    ].map(([name, tail]) => [
      `round 10 ${name}`,
      `## Goal\nShip it.\n## Risk\nLow.\n## Built check\nmerged green\n\n## Notes\n${tail}`,
    ]),
    ...[
      ['holistic bullet setext heading over two lines', '- Built\n  check\n    ---\n  Run the staging smoke test.'],
      [
        'holistic ordered setext heading over two lines',
        '1.  Built\n    check\n    ----\n    Run the staging smoke test.',
      ],
      ['a blockquote heading', '> ## Built check\n> Run the staging smoke test.'],
      ['a heading in a list in a blockquote', '> - ## Built check\n>   Run the staging smoke test.'],
      ['a paragraph whose words span two lines', 'Built\ncheck: run the staging smoke test.'],
      ['a fence that names it', '```\nBuilt check\n```'],
      ['an HTML block that names it', '<p>Built check: run the staging smoke test.</p>'],
      ['a comment-glued line that names it', '<!-- note --> Built check: run the staging smoke test.'],
    ].map(([name, tail]) => [
      `round 11 ${name}`,
      `## Goal\nShip it.\n## Risk\nLow.\n## Built check\nmerged green\n\n## Notes\n${tail}`,
    ]),
    ...[
      ['30 KiB of nested quotes (it threw a stack overflow)', `${'> '.repeat(15_000)}x`],
      ['30 KiB of nested bullets on one line', `${'- '.repeat(15_000)}x`],
      ['nested numbered items on one line', `${'1. '.repeat(10_000)}x`],
      ['quotes holding bullets on one line', `${'> - '.repeat(7_500)}x`],
      ['one quote deeper than any reader writes', `${'> '.repeat(17)}x`],
      ['bullets nested by indent deeper than any reader writes', nested(20)],
      ['30 KiB of emphasis marks (it took seconds)', '*a'.repeat(15_000)],
      ['30 KiB of underscores', '_a'.repeat(15_000)],
    ].map(([name, tail]) => [
      `round 12 ${name}`,
      `## Goal\nShip it.\n## Risk\nLow.\n## Built check\nmerged green\n\n## Notes\n${tail}`,
    ]),
  ])('should not ask for the merge: %s', (_name, spec) => {
    should(asksMergedGreen(spec)).equal(false);
  });

  it('should ask for it in the spec template with only the Built check filled in (its hints are not content)', () => {
    const spec = specTemplate('make', 'standard').replace(/(## Built check\n\n)<!--.*-->/, '$1merged green');
    should(spec).containEql('<!--');
    should(asksMergedGreen(spec)).equal(true);
    should(asksMergedGreen(spec.replace('merged green', '<!-- a note\nover two lines -->'))).equal(false);
    // one pure comment over two lines hides nothing from any reader, so it is no more content than a hint is
    should(asksMergedGreen(spec.replace('merged green', 'merged green\n\n<!-- a note\nover two lines -->'))).equal(
      true,
    );
    // a comment that ends and then carries visible text on its last line is not one pure comment
    should(asksMergedGreen(spec.replace('merged green', 'merged green\n\n<!-- a note\n--> Run the smoke test.'))).equal(
      false,
    );
  });

  it.each([
    ['a fence in another section', '## Goal\n```sh\nbun test\n```\n## Built check\nmerged green'],
    ['a tilde fence after the section', '## Built check\nmerged green\n\n## Notes\n  ~~~\nx\n  ~~~'],
    ['a blockquote in another section', '## Goal\n> Ship it.\n## Built check\nmerged green'],
    ['a thematic line in another section', '## Goal\nShip it.\n---\n## Built check\nmerged green'],
    ['a setext heading in another section', '## Goal\nShip it.\n===\n## Built check\nmerged green'],
    ['a comment before the heading', '<!-- draft\nnote -->\n## Built check\nmerged green'],
    ['the heading in capitals', '## BUILT CHECK\nmerged green'],
    ['one space before the phrase', '## Built check\n merged green'],
    ['a word &amp; entity in prose', 'Fish &amp; chips.\n\n## Built check\nmerged green'],
  ])('should ask when the tree shows nothing but one Built check of "merged green": %s', (_name, spec) => {
    should(asksMergedGreen(spec)).equal(true);
  });

  it('should ask in a plain spec, with a title, a list and a Rollback (round 9)', () => {
    const spec =
      '# Make spec\n\n## Goal\n\n- Ship it.\n\n## Built check\n\nMerged green.\n\n## Rollback\nRevert the change.';
    should(asksMergedGreen(spec)).equal(true);
  });

  it('should ask on a CRLF merge-only spec like its LF twin (round 8)', () => {
    const spec =
      '## Goal\r\n\r\nShip it.\r\n\r\n## Built check\r\n\r\nmerged green\r\n\r\n## Rollback\r\nRevert the change.';
    should(asksMergedGreen(spec)).equal(true);
    should(asksMergedGreen(spec.replaceAll('\r\n', '\n'))).equal(true);
  });

  it.each(['## Rollback', '#'])('should accept a plain criterion before the raw heading %s', heading => {
    should(asksMergedGreen(`## Built check  \n\nmerged green\n\n${heading}\nRevert.`)).equal(true);
  });
});

describe('asksMergedGreen: total and cheap', () => {
  const unique = (name: string): string => `## Built check\nmerged green\n\n## Notes\n${name} ${Math.random()}`;
  const counting = () => {
    const seen = { parses: 0 };
    const parse = (text: string) => {
      seen.parses += 1;
      return fromMarkdown(text);
    };
    return { seen, parse };
  };

  it('should answer a spec without both phrases with no parse at all', () => {
    // Arrange
    const { seen, parse } = counting();

    // Act / Assert
    should(asksMergedGreen('## Goal\nShip it.\n## Built check\nrun the suite', parse)).equal(false);
    should(asksMergedGreen('## Goal\nmerged green', parse)).equal(false);
    should(seen.parses).equal(0);
  });

  it('should answer false when reading the spec fails, however it fails', () => {
    // Arrange
    const failing = (): never => {
      throw new RangeError('Maximum call stack size exceeded');
    };

    // Act / Assert
    should(asksMergedGreen(unique('fails'), failing)).equal(false);
  });

  it('should read a spec once however often it is asked, and again after the memory forgot it', () => {
    // Arrange
    const { seen, parse } = counting();
    const first = unique('first');

    // Act
    const answers = [asksMergedGreen(first, parse), asksMergedGreen(first, parse), asksMergedGreen(first, parse)];
    const afterOne = seen.parses;
    for (let more = 0; more < 80; more++) asksMergedGreen(unique(`more ${more}`), parse);
    asksMergedGreen(first, parse);

    // Assert
    should(answers).deepEqual([true, true, true]);
    should(afterOne).equal(1);
    should(seen.parses).equal(82);
  });

  it('should answer a 30 KiB spec of emphasis marks, or of nested quotes, without parsing it (the time bound is in the perf tier)', () => {
    // Arrange
    const { seen, parse } = counting();
    const head = '## Built check\nmerged green\n\n## Notes\n';

    // Act
    const answers = [`${'*a'.repeat(15_000)}`, `${'> '.repeat(15_000)}x`].map(notes =>
      asksMergedGreen(`${head}${notes}`, parse),
    );

    // Assert
    should(answers).deepEqual([false, false]);
    should(seen.parses).equal(0);
  });

  it('should still build with lists, quotes and emphasis kept to what a person writes', () => {
    // Arrange
    const spec = `## Goal\n\n> Ship it. *Really*, _really_.\n\n${nested(4)}\n\n## Built check\n\nmerged green\n`;

    // Act / Assert
    should(asksMergedGreen(spec)).equal(true);
  });
});

describe('a merge moves nothing: it is said once in the story, and its lead reads it from there', () => {
  const OWN = SPEC.replace('merged green', 'run the suite');
  const merges = async (task: Task, over: object = {}) => {
    const world = workWorld([task]);
    const outcome = await world.board.recordPullRequests(ID, seen(over));
    return { world, outcome, stored: () => world.store.cards.get(ID) as Task };
  };
  const LINE = 'PR #1 merged: its lead says where the task stands now';

  it.each<[string, string, object, string]>([
    [
      'a plan that asks for the merge alone',
      SPEC,
      {},
      'PR #1 of &F1 merged; it stands at work (next: fy task stage F1 built).',
    ],
    [
      'a plan that names a check of its own',
      OWN,
      {},
      'PR #1 of &F1 merged; it stands at work (next: run the check its plan names, then fy task stage F1 built).',
    ],
    [
      'red checks',
      SPEC,
      { checks: 'failing' },
      'PR #1 of &F1 merged with red checks; it stands at work (next: fy task stage F1 built).',
    ],
    [
      'another branch',
      SPEC,
      { baseRef: 'feat/y', intoDefault: false },
      'PR #1 of &F1 merged into feat/y, which is not the branch it is for; it stands at work (next: fy task stage F1 built).',
    ],
    [
      'another branch, with red checks',
      SPEC,
      { baseRef: 'feat/y', intoDefault: false, checks: 'failing' },
      'PR #1 of &F1 merged into feat/y, which is not the branch it is for, with red checks; it stands at work (next: fy task stage F1 built).',
    ],
    [
      'the branch its plan names',
      `${SPEC}\n\n## Repos\n\n- o/r into next`,
      { baseRef: 'next', intoDefault: false },
      'PR #1 of &F1 merged; it stands at work (next: fy task stage F1 built).',
    ],
  ])('%s', async (_name, spec, over, message) => {
    const { stored } = await merges(makeTask({}, [opened()], spec), over);
    should(mergedWords(stored())).equal(message);
    should(stored().work.stage).equal('work');
    should(stored().links.prs[0]?.state).equal('merged');
    should(notes(stored())).deepEqual([LINE]);
  });

  it('should name the move to done for a task that builds nothing', async () => {
    const { stored } = await merges(makeTask({ kind: 'act', triage: triage({ kind: 'act' }) }, [opened()]));
    should(mergedWords(stored())).equal('PR #1 of &F1 merged; it stands at work (next: fy task stage F1 done).');
  });

  it('should say it once: another poll of the same merge, and a merge that was there before, say nothing', async () => {
    const { world, stored } = await merges(makeTask({}, [opened()]));
    await world.board.recordPullRequests(ID, seen());
    should(notes(stored())).deepEqual([LINE]);
    const old = await merges(makeTask({}, [pr({ headRefName: 'feat/x' })]));
    should(notes(old.stored())).deepEqual([]);
  });

  it('should forget the kept done of a planned task once its last pull request is closed without a merge', async () => {
    const kept = { doneSignalledAt: NOW };
    const shut = { state: 'closed', mergedAt: null, mergeSha: null };
    const { stored } = await merges(makeTask(kept, [opened()]), shut);
    should(stored().work.stage).equal('work');
    should(stored().work.doneSignalledAt).be.undefined();
    // With another one still open it is kept, and so is one that was closed before the done.
    const second = opened({ url: 'https://github.com/o/r/pull/2', number: 2 });
    should((await merges(makeTask(kept, [opened(), second]), shut)).stored().work.doneSignalledAt).equal(NOW);
  });

  it('should wait for the last one: with another pull request open nothing is said', async () => {
    const second = opened({ url: 'https://github.com/o/r/pull/2', number: 2 });
    should(notes((await merges(makeTask({}, [opened(), second]))).stored())).deepEqual([]);
    const closed = { ...second, state: 'closed' as const };
    should(notes((await merges(makeTask({}, [opened(), closed]))).stored())).deepEqual([LINE]);
  });

  it('should say nothing of a task that is over or dropped', async () => {
    for (const task of [
      makeTask({ stage: 'done' }, [opened()]),
      { ...makeTask({}, [opened()]), dropped: { at: NOW, reason: 'no' } } as Task,
    ])
      should(notes((await merges(task)).stored())).deepEqual([]);
  });

  it('should say it of a task that was called built before its merge', async () => {
    const { stored } = await merges(makeTask({ stage: 'built', milestones: { builtAt: NOW } }, [opened()]));
    should(notes(stored())).deepEqual([LINE]);
    should(mergedWords(stored())).startWith('PR #1 of &F1 merged; it stands at built');
  });

  it('should say it when the last open one is closed beside one that was merged before', async () => {
    const other = opened({ url: 'https://github.com/o/r/pull/2', number: 2 });
    const { stored } = await merges(makeTask({}, [pr(), other]), {
      url: other.url,
      state: 'closed',
      mergedAt: null,
      mergeSha: null,
    });
    should(notes(stored())).deepEqual(['PR #2 was closed without merging', LINE]);
  });

  it('should end the task of a lead that said done before', async () => {
    const { stored } = await merges(makeTask({ doneSignalledAt: NOW }, [opened()]));
    should(stored().work.stage).equal('done');
    should(stored().work.doneSignalledAt).equal(undefined);
    should(notes(stored())[0]).equal('PR #1 merged: its lead said before where it goes');
  });

  it('should say it in the write that only caches, and end a kept done once the clash queue is settled', async () => {
    const world = workWorld([makeTask({ doneSignalledAt: NOW }, [opened()])]);
    await world.board.githubBatch(async batch => {
      await batch.recordPullRequests(ID, seen(), undefined, true);
      should(world.store.cards.get(ID)?.work.stage).equal('work');
    });
    should(world.store.cards.get(ID)?.work.stage).equal('done');
    const told = workWorld([makeTask({}, [opened()])]);
    const cached = await told.board.githubBatch(
      async batch => await batch.recordPullRequests(ID, seen(), undefined, true),
    );
    should(notes(cached.task)).deepEqual([LINE]);
  });

  it('should skip an archived board without an event or error, and say it on the next poll after the unarchive', async () => {
    let archived = true;
    const before = makeTask({}, [opened()]);
    const world = workWorld([before], { archived: async () => (archived ? 'Old project' : undefined) });
    const at = before.history.at(-1)?.seq;
    should(await world.board.recordPullRequests(ID, seen(), at)).deepEqual({ task: null });
    should(world.store.cards.get(ID)).deepEqual(before);
    archived = false;
    should(notes((await world.board.recordPullRequests(ID, seen(), at)).task)).deepEqual([LINE]);
  });
});

describe('isMergedIn', () => {
  it('should be so only when GitHub named the branch and it is the one the task is for', () => {
    const into = (over: Partial<PrLink>, spec = SPEC) => isMergedIn(makeTask({}, [pr(over)], spec));
    should(into({ baseRefName: 'main', intoDefault: true })).equal(true);
    should(into({ baseRefName: 'feat/y', intoDefault: false })).equal(false);
    should(into({})).equal(false);
    should(into({ baseRefName: 'main' })).equal(false);
    should(into({ baseRefName: 'next', intoDefault: false }, `${SPEC}\n\n## Repos\n\n- o/r into next`)).equal(true);
    should(isMergedIn(makeTask({}, []))).equal(false);
  });
});

describe('a PR covers the spec version it was linked under', () => {
  const v2 = (prs: readonly PrLink[]): Task => makeTask({ spec: workSpecOf({ version: 2, markdown: SPEC }) }, prs);

  it('should count the merge of a PR of the version that stands, one linked before versions were kept as version 1', () => {
    should(mergedAll(makeTask({}, [pr()]))).equal(true);
    should(mergedAll(v2([pr()]))).equal(false);
    should(mergedAll(v2([pr({ specVersion: 1 })]))).equal(false);
    should(mergedAll(v2([pr({ specVersion: 1 }), pr({ specVersion: 2 })]))).equal(true);
  });

  describe('the facts others wait on read the SAME selection', () => {
    const RELEASE = { version: '1.2.3', tag: 'v1.2.3', at: NOW };
    const built2 = (prs: readonly PrLink[]): Task =>
      makeTask({ stage: 'built', milestones: { builtAt: NOW }, spec: workSpecOf({ version: 2, markdown: SPEC }) }, prs);

    it('should not call a built spec v2 released or merged on the strength of v1’s release alone', () => {
      const task = built2([pr({ specVersion: 1, releasedIn: RELEASE })]);

      const facts = targetEvents(task);

      should(facts.built).equal(true);
      should(facts.released).equal(false);
      should(facts.merged).equal(false);
      should(shippedIn(task)).equal(null);
    });

    it('should count the PRs of the version that stands, and keep the old one out of the evidence', () => {
      const current = pr({ specVersion: 2, url: 'https://github.com/o/r/pull/2', number: 2, releasedIn: RELEASE });
      const task = built2([pr({ specVersion: 1 }), current]);

      const facts = targetEvents(task);

      should(facts.released).equal(true);
      should(facts.merged).equal(true);
      should(shippedIn(task)).equal(RELEASE);
      should(task.links.prs).have.length(2);
    });
  });
});

describe('a revised spec counts the kept branch’s PR once it is linked again for it', () => {
  const URL1 = 'https://github.com/o/r/pull/1';
  const revised = (): Task => {
    const base = makeTask({ spec: workSpecOf({ version: 2, markdown: SPEC }) }, [
      pr({ specVersion: 1, state: 'open', checks: 'pending', mergedAt: null, mergeSha: null }),
    ]);
    return { ...base, links: { ...base.links, branch: 'feat/x' } };
  };
  const mergedGreen = (link: readonly { url: string; because: string }[]) => ({
    link,
    observed: [
      {
        url: URL1,
        state: 'merged' as const,
        draft: false,
        checks: 'passing' as const,
        checksSha: HEAD,
        headRef: 'feat/x',
        mergedAt: NOW,
        mergeSha: 'a'.repeat(40),
      },
    ],
    releases: [],
  });

  it('should say nothing of the merge of a PR that was never linked again for v2', async () => {
    const world = workWorld([revised()]);

    await world.board.recordPullRequests('F1' as TaskId, mergedGreen([]));

    const task = world.store.cards.get('F1' as TaskId);
    should(notes(task)).deepEqual([]);
    should(task?.links.prs[0]?.state).equal('merged');
  });

  it('should say v2 merged once the PR is linked again for it and then merges (only what happens after counts)', async () => {
    const world = workWorld([revised()]);
    const linking = { ...mergedGreen([{ url: URL1, because: "its head branch feat/x is the task's branch" }]) };

    // Linked again while still open: nothing is built yet and the older row's merge is not carried.
    await world.board.recordPullRequests('F1' as TaskId, {
      ...linking,
      observed: [
        { ...linking.observed[0], state: 'open' as const, checks: 'pending' as const, mergedAt: null, mergeSha: null },
      ] as never,
    });
    const linked = world.store.cards.get('F1' as TaskId);
    should(notes(linked).some(text => text.includes('merged'))).equal(false);
    should(linked?.links.prs.map(each => each.specVersion)).deepEqual([1, 2]);

    const later = new Date(Date.parse(NOW) + 60_000).toISOString();
    const green = mergedGreen([]);
    await world.board.recordPullRequests('F1' as TaskId, {
      ...green,
      observed: [{ ...green.observed[0], mergedAt: later }] as never,
    });

    should(notes(world.store.cards.get(ID)).at(-1)).match(/^PR #1 merged/u);
  });
});

describe('a re-linked PR counts only what happens after the link (r6)', () => {
  const URL1 = 'https://github.com/o/r/pull/1';
  const later = (ms: number) => new Date(Date.parse(NOW) + ms).toISOString();
  const revised = (reassociatedAt: string): Task => {
    const base = makeTask({ spec: workSpecOf({ version: 2, markdown: SPEC }) }, [
      pr({ specVersion: 1, state: 'merged' }),
      pr({
        specVersion: 2,
        state: 'unknown',
        checks: 'none',
        checksRevision: undefined,
        mergedAt: null,
        mergeSha: null,
        polledAt: null,
        reassociatedAt,
      }),
    ]);
    return { ...base, links: { ...base.links, branch: 'feat/x' } };
  };
  const observedMerge = (mergedAt: string) => ({
    link: [],
    observed: [
      {
        url: URL1,
        state: 'merged' as const,
        draft: false,
        checks: 'passing' as const,
        checksSha: HEAD,
        headRef: 'feat/x',
        mergedAt,
        mergeSha: 'a'.repeat(40),
      },
    ],
    releases: [],
  });

  it('should never count for v2 a merge timestamped before the re-link (stale: open at 09:59 then merged), and say why', async () => {
    const world = workWorld([revised(later(60_000))]);

    await world.board.recordPullRequests('F1' as TaskId, observedMerge(later(0)));

    const task = world.store.cards.get('F1' as TaskId);
    should(task?.work?.stage).equal('work');
    should(task?.links.prs.map(each => each.specVersion)).deepEqual([1]);
    should(
      task?.history.some(event => event.type === 'note' && /merged before it was linked again/u.test(event.text)),
    ).be.true();
  });

  it('should count for v2 a merge after the re-link', async () => {
    const world = workWorld([revised(later(-60_000))]);

    await world.board.recordPullRequests('F1' as TaskId, observedMerge(later(0)));

    should(notes(world.store.cards.get(ID)).at(-1)).match(/^PR #1 merged/u);
  });

  const headOf = (head: string | undefined) => {
    const merge = observedMerge(later(0));
    return { ...merge, observed: [{ ...merge.observed[0], headRef: head }] as never };
  };

  it("E3'f: a re-link with no cached head stays provisional: a merge that names no branch says nothing, and one from ANOTHER branch is removed with the refusal said", async () => {
    const unnamed = workWorld([revised(later(-60_000))]);
    await unnamed.board.recordPullRequests('F1' as TaskId, headOf(undefined));
    should(notes(unnamed.store.cards.get(ID)).some(text => /^PR #1 merged:/u.test(text))).equal(false);
    should(livePrs(unnamed.store.cards.get('F1' as TaskId) as Task)).have.length(0);
    should(unnamed.store.cards.get('F1' as TaskId)?.links.prs.map(each => each.specVersion)).deepEqual([1, 2]);

    const other = workWorld([revised(later(-60_000))]);
    await other.board.recordPullRequests('F1' as TaskId, headOf('feature/other'));
    const task = other.store.cards.get('F1' as TaskId) as Task;
    should(task.work?.stage).equal('work');
    // the older version's row is the record; the re-linked row is gone
    should(task.links.prs.map(each => each.specVersion)).deepEqual([1]);
    should(
      task.history.some(
        event =>
          event.type === 'note' && /opened from feature\/other, not the task's kept branch feat\/x/u.test(event.text),
      ),
    ).be.true();
  });

  it("E3'f: a poll that names the kept branch confirms the re-link and the merge then counts", async () => {
    const world = workWorld([revised(later(-60_000))]);
    await world.board.recordPullRequests('F1' as TaskId, headOf(undefined));
    should(notes(world.store.cards.get(ID)).some(text => /^PR #1 merged:/u.test(text))).equal(false);
    await world.board.recordPullRequests('F1' as TaskId, headOf('feat/x'));
    should(notes(world.store.cards.get(ID)).at(-1)).match(/^PR #1 merged/u);
  });

  it('should let a closed row reopened on the kept branch be linked again, from GitHub’s fresh word', async () => {
    const base = makeTask({ spec: workSpecOf({ version: 2, markdown: SPEC }) }, [
      pr({ specVersion: 1, state: 'closed', mergedAt: null, mergeSha: null }),
    ]);
    const world = workWorld([{ ...base, links: { ...base.links, branch: 'feat/x' } }]);

    await world.board.recordPullRequests('F1' as TaskId, {
      link: [{ url: URL1, because: 'its head branch feat/x is the task’s branch' }],
      observed: [
        {
          url: URL1,
          state: 'open' as const,
          draft: false,
          checks: 'pending' as const,
          mergedAt: null,
          mergeSha: null,
          headRef: 'feat/x',
        },
      ],
      releases: [],
    });

    should(world.store.cards.get('F1' as TaskId)?.links.prs.map(each => each.specVersion)).deepEqual([1, 2]);
  });
});

/** Edge inputs a review round found (r11): comments, html, tables and odd headings beside the phrase. */
const edgeSpec = (tail: string, other = '') =>
  `## Goal\nShip it.\n${other}\n## Built check\nmerged green\n${tail}\n## Notes\nnone\n`;

const EDGE_CASES: readonly (readonly [string, string, boolean])[] = [
  ['plain', edgeSpec(''), true],
  [
    'multi-line comment beside the phrase (Durian draws it as text)',
    edgeSpec('\n<!--\nAlso run the staging smoke test.\n-->\n'),
    true,
  ],
  [
    '<!--> abrupt comment elsewhere naming Built check',
    edgeSpec('', '\n<!-->Built check: run the staging smoke test-->\n'),
    true,
  ],
  [
    'single-line hint naming Built check elsewhere',
    edgeSpec('', '\n<!-- Built check: run the staging smoke test -->\n'),
    true,
  ],
  ['details html block', edgeSpec('\n<details>\nrun smoke\n</details>\n'), false],
  ['setext h2 after phrase', edgeSpec('\nRun the smoke test\n---\n'), false],
  ['definition after phrase', edgeSpec('\n[//]: # (Run the staging smoke test)\n'), false],
  ['link heading', '## [Built check](x)\nmerged green\n', false],
  ['entity heading', '## Built&#32;check\nmerged green\n', false],
  ['h3 under section', edgeSpec('\n### Smoke\nrun it\n'), false],
  ['table after phrase', edgeSpec('| a |\n|---|\n| smoke |\n'), false],
  ['inline html in phrase', edgeSpec('').replace('merged green', 'merged green<!-- x -->'), false],
  ['closing hashes', '## Built check ##\nmerged green\n', true],
];

describe('asksMergedGreen: edge inputs', () => {
  it.each(EDGE_CASES)('%s', (_name, md, expected) => {
    should(asksMergedGreen(md)).equal(expected);
  });
});
