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
import type { Waiting } from '../../../daemon/lib/work/dependencies.ts';
import {
  asksMergedGreen,
  githubMoved,
  mayBeBuiltByMerge,
  namesNoCheck,
} from '../../../daemon/lib/work/github-moves.ts';
import { NOW } from '../../support/board.ts';
import { workTask, workWorld } from '../../support/work.ts';
import { BoardError } from '../../../daemon/lib/board/index.ts';
import { shippedIn, targetEvents } from '../../../daemon/lib/board/graph.ts';
import { triage } from './fixtures.ts';
import { livePrs } from '../../../contract/pr-selection.ts';

const refusal = async (work: Promise<unknown>): Promise<BoardError> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof BoardError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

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

const context = { now: NOW, actor: { kind: 'daemon' } as const };
const moved = async (task: Task, applied: { task: Task | null } = { task: null }, waiting: readonly Waiting[] = []) =>
  await githubMoved(task, { ...applied, nudges: [] }, context, async () => waiting);

/** The same with a merge that is new and no rounds: the ferret is told why its task stays. */
const tellingMoved = async (task: Task, tells = true) =>
  await githubMoved(
    task,
    { task: null, nudges: [] },
    context,
    async () => [],
    undefined,
    async () => tells,
  );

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

describe('githubMoved', () => {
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
  ])('should leave the automatic build to a human: %s', async (_name, spec) => {
    const task = makeTask({}, [pr()], spec);
    should((await moved(task)).task).equal(null);
    should(task.work?.stage).equal('work');
  });

  it('should build the spec template with only the Built check filled in (its hints are not content)', async () => {
    const spec = specTemplate('make', 'standard').replace(/(## Built check\n\n)<!--.*-->/, '$1merged green');
    should(spec).containEql('<!--');
    should(asksMergedGreen(spec)).equal(true);
    should((await moved(makeTask({}, [pr()], spec))).task?.work?.stage).equal('built');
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
  ])('should build when the tree shows nothing but one Built check of "merged green": %s', async (_name, spec) => {
    should(asksMergedGreen(spec)).equal(true);
    should((await moved(makeTask({}, [pr()], spec))).task?.work?.stage).equal('built');
  });

  it('should still build a plain spec, with a title, a list and a Rollback (round 9)', async () => {
    const spec =
      '# Make spec\n\n## Goal\n\n- Ship it.\n\n## Built check\n\nMerged green.\n\n## Rollback\nRevert the change.';
    should(asksMergedGreen(spec)).equal(true);
    should((await moved(makeTask({}, [pr()], spec))).task?.work?.stage).equal('built');
  });

  it('should build on a CRLF merge-only spec like its LF twin (round 8)', async () => {
    const spec =
      '## Goal\r\n\r\nShip it.\r\n\r\n## Built check\r\n\r\nmerged green\r\n\r\n## Rollback\r\nRevert the change.';
    should(asksMergedGreen(spec)).equal(true);
    should(asksMergedGreen(spec.replaceAll('\r\n', '\n'))).equal(true);
    should((await moved(makeTask({}, [pr()], spec))).task?.work?.stage).equal('built');
  });

  it.each(['## Rollback', '#'])('should accept a plain criterion before the raw heading %s', async heading => {
    const task = makeTask({}, [pr()], `## Built check  \n\nmerged green\n\n${heading}\nRevert.`);
    should((await moved(task)).task?.work?.stage).equal('built');
  });

  it('should move a make task at work to built when every PR is merged green and the spec asks for it', async () => {
    // Arrange
    const task = makeTask();

    // Act
    const outcome = await moved(task);

    // Assert
    const next = outcome.task;
    should(next?.work?.stage).equal('built');
    should(next?.work?.milestones).deepEqual({ builtAt: NOW });
    should(next?.laneId).equal('built');
    should(next?.history.at(-1)).containEql({ type: 'staged', from: 'work', to: 'built', lane: 'built' });
    should(next?.history.at(-1)?.actor).deepEqual({ kind: 'daemon' });
  });

  it('should move one that waits for a slot just so, and leave one the owner holds or that waits on a task', async () => {
    const waits = { stage: 'stalled', resumeTo: 'work' } as const;

    const outcome = await moved(makeTask(waits));
    const held = await moved(
      makeTask({ ...waits, ownerHold: { by: 'rounds', ask: 'A1', since: NOW, words: 'stuck' } as never }),
    );
    const behind = await moved(makeTask(waits), { task: null }, [{ ref: { id: 'F2' } }] as never);

    should(outcome.task?.work.stage).equal('built');
    should(outcome.task?.work.resumeTo).equal(undefined);
    should(held.task).equal(null);
    should(behind.task).equal(null);
  });

  it('should build on the task the watcher already changed, and keep what the watcher decided', async () => {
    // Arrange
    const task = makeTask();
    const noted = { ...task, title: 'changed by the watcher' };

    // Act
    const outcome = await githubMoved(
      task,
      { task: noted, nudges: [{ reason: 'ci-failing', message: 'x' }] },
      context,
      async () => [],
    );

    // Assert
    should(outcome.task?.title).equal('changed by the watcher');
    should(outcome.task?.work?.stage).equal('built');
    should(outcome.nudges.length).equal(1);
  });

  it('should leave the outcome alone unless all of it holds', async () => {
    // Arrange
    const cases: readonly Task[] = [
      makeTask({}, [pr({ checks: 'failing' })]),
      makeTask({}, [pr({ checks: 'pending' })]),
      makeTask({}, [pr({ state: 'open', mergedAt: null, mergeSha: null })]),
      makeTask({}, [pr(), pr({ url: 'https://github.com/o/r/pull/2', number: 2, state: 'open' })]),
      makeTask({}, []),
      makeTask({}, [pr()], SPEC.replace('merged green', 'run the suite')),
      makeTask({ spec: undefined }),
      makeTask({ stage: 'spec' }),
      makeTask({ stage: 'parked', resumeTo: 'work' }),
      makeTask({ kind: 'act' }),
    ];

    // Act
    const results = (await Promise.all(cases.map(async task => await moved(task)))).map(outcome => outcome.task);

    // Assert
    should(results).deepEqual(cases.map(() => null));
  });

  it('should let go of a PR closed without merging, so the rest decides', async () => {
    // Arrange
    const task = makeTask({}, [pr({ state: 'closed', mergedAt: null, mergeSha: null }), pr({ number: 3, url: 'u3' })]);

    // Act / Assert
    should((await moved(task)).task?.work?.stage).equal('built');
  });
});

describe('githubMoved: what the task still waits on', () => {
  it('should leave the task at work while the shared dependency rule says it still waits on something, and move it once it does not', async () => {
    // Arrange
    const waiting: readonly Waiting[] = [{ ref: { id: 'F2' } }];

    // Act
    const held = await moved(makeTask(), { task: null }, waiting);
    const free = await moved(makeTask());

    // Assert
    should(held.task).equal(null);
    should(free.task?.work?.stage).equal('built');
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

describe('githubMoved: a spec that does not ask for the build', () => {
  it('should say so, once, on a merged-green make task at work, and say nothing otherwise', async () => {
    // Arrange
    const declined = makeTask({}, [pr()], SPEC.replace('merged green', 'run the suite'));

    // Act
    const said = await tellingMoved(declined);
    const asked = await moved(makeTask());
    const notYet = await moved(
      makeTask({}, [pr({ checks: 'pending' })], SPEC.replace('merged green', 'run the suite')),
    );

    // Assert: the ferret is told once why it stays, and how it ends; the task's own history remembers it
    should(said.task?.work.stage).equal('work');
    should(said.task?.history.at(-1)).match({
      type: 'note',
      actor: { kind: 'daemon' },
      text: 'Merged with green checks. Its plan names a check of its own, so it stays in Doing (plan 1).',
    });
    should(said.nudges.map(each => each.reason)).deepEqual(['merged-at-work']);
    should(said.nudges[0]?.message).containEql('fy task stage F1 built');
    should(await tellingMoved(said.task as Task)).deepEqual({ task: null, nudges: [], declinedBuild: true });
    should(asked.declinedBuild).equal(undefined);
    should(notYet.declinedBuild).equal(undefined);
  });
});

describe('githubMoved: a merge that is not the end', () => {
  const OWN = SPEC.replace('merged green', 'run the suite');
  const SMALL = '## Goal\n\nShip it.\n\n## Done when\n\n- G1: it is there';
  const into = (branch: string, intoDefault?: boolean) =>
    pr({ baseRefName: branch, ...(intoDefault === undefined ? {} : { intoDefault }) });

  it('should tell once for each version of the plan, whatever merges after it', async () => {
    const told = (await tellingMoved(makeTask({}, [pr()], OWN))).task as Task;
    const more: Task = {
      ...told,
      links: { ...told.links, prs: [...told.links.prs, pr({ number: 2, url: 'https://github.com/o/r/pull/2' })] },
    };
    should((await tellingMoved(more)).nudges).deepEqual([]);
    const second = { ...told, work: { ...told.work, spec: workSpecOf({ version: 2, markdown: OWN }) } } as Task;
    const linked = { ...second, links: { ...second.links, prs: [pr({ specVersion: 2 })] } };
    should((await tellingMoved(linked)).nudges.length).equal(1);
  });

  it('should tell nothing where rounds end the task, or the merge is no news', async () => {
    const quiet = { task: null, nudges: [], declinedBuild: true };
    should(await tellingMoved(makeTask({}, [pr()], OWN), false)).deepEqual(quiet);
    should(await moved(makeTask({}, [pr()], OWN))).deepEqual(quiet);
  });

  it('should tell of a merge the Board sees now, and of none that was there before the start', async () => {
    const merge = (newMerge?: true) => ({
      link: [],
      observed: [
        {
          url: 'https://github.com/o/r/pull/1',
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
      ...(newMerge === undefined ? {} : { newMerge }),
    });
    const opened = pr({ state: 'open', checks: 'pending', mergedAt: null, mergeSha: null });
    const before = workWorld([makeTask({}, [pr({ headRefName: 'feat/x' })], OWN)]);
    const old = await before.board.recordPullRequests('F1' as TaskId, merge());
    should(old.nudges).deepEqual([]);
    should(before.store.cards.get('F1' as TaskId)?.history.some(event => event.type === 'note')).equal(false);
    // Seen in this very write, or in the one before it that only cached.
    const now = workWorld([makeTask({}, [opened], OWN)]);
    should((await now.board.recordPullRequests('F1' as TaskId, merge())).nudges.length).equal(1);
    should((await now.board.recordPullRequests('F1' as TaskId, merge(true))).nudges).deepEqual([]);
    const cached = workWorld([makeTask({}, [opened], OWN)]);
    await cached.board.githubBatch(
      async batch => await batch.recordPullRequests('F1' as TaskId, merge(), undefined, true),
    );
    should((await cached.board.recordPullRequests('F1' as TaskId, merge(true))).nudges.length).equal(1);
  });

  it('should build a plan that names no check from a green merge into the branch it is for, and only then', async () => {
    const stage = async (link: PrLink, spec = SMALL) =>
      (await moved(makeTask({}, [link], spec))).task?.work.stage ?? 'work';
    should(await stage(into('main', true))).equal('built');
    should(await stage(into('main', false))).equal('work');
    // Never named by GitHub: nobody can say it is in.
    should(await stage(pr())).equal('work');
    should(await stage(into('main'))).equal('work');
    const next = `${SMALL}\n\n## Repos\n\n- o/r into next`;
    should(await stage(into('next', false), next)).equal('built');
    should(await stage(into('main', true), next)).equal('work');
    should(namesNoCheck(undefined)).equal(false);
    should(namesNoCheck(`${SMALL}\n\n**Built-check**: the suite`)).equal(false);
  });

  it('should not build from a merge into another pull request’s branch, also where the plan asks for the merge', async () => {
    const both = [
      into('main', true),
      pr({ number: 2, url: 'https://github.com/o/r/pull/2', baseRefName: 'feat/x', intoDefault: false }),
    ];
    const said = await tellingMoved(makeTask({}, both));
    should(said.task?.work.stage).equal('work');
    should(said.nudges[0]?.message).containEql('It went into feat/x, and that is not the branch this task is for');
    should((await moved(makeTask({}, [into('main', true)]))).task?.work.stage).equal('built');
  });
});

describe('mayBeBuiltByMerge', () => {
  it('should say a make task at work with every PR merged and green may be built, and nothing else may', () => {
    // Act / Assert
    should(mayBeBuiltByMerge(makeTask())).equal(true);
    should(mayBeBuiltByMerge(makeTask({}, [pr({ checks: 'pending' })]))).equal(false);
    // green with no head commit it was read for (an older link, or a rollup of another commit) is not green
    should(mayBeBuiltByMerge(makeTask({}, [pr({ checksRevision: undefined })]))).equal(false);
    should(mayBeBuiltByMerge(makeTask({ stage: 'spec' }))).equal(false);
    should(mayBeBuiltByMerge(makeTask({ kind: 'act' }))).equal(false);
  });
});

describe('the watcher write', () => {
  const update = (checks: PrLink['checks']) => ({
    link: [],
    observed: [
      {
        url: 'https://github.com/o/r/pull/1',
        state: 'merged' as const,
        draft: false,
        checks,
        checksSha: HEAD,
        headRef: 'feat/x',
        mergedAt: NOW,
        mergeSha: 'a'.repeat(40),
      },
    ],
    releases: [],
  });
  const open = (): Task => makeTask({}, [pr({ state: 'open', checks: 'pending', mergedAt: null, mergeSha: null })]);

  it('should skip an archived board without an event or error, then move on the next poll after unarchive (round 6)', async () => {
    let archived = true;
    const before = open();
    const world = workWorld([before], { archived: async () => (archived ? 'Old project' : undefined) });

    const skipped = await world.board.recordPullRequests('F1' as TaskId, update('passing'), before.history.at(-1)!.seq);
    should(skipped).deepEqual({ task: null, nudges: [] });
    should(world.store.cards.get('F1' as TaskId)).deepEqual(before);
    should(world.store.cards.get('F1' as TaskId)?.history.filter(event => event.type === 'staged')).deepEqual([]);

    archived = false;
    const next = await world.board.recordPullRequests('F1' as TaskId, update('passing'), before.history.at(-1)!.seq);
    should(next.task?.work?.stage).equal('built');
    should(world.store.cards.get('F1' as TaskId)?.history.filter(event => event.type === 'staged').length).equal(1);
  });

  it('should only cache in a write whose clash queue is not settled yet, and build once the queue is settled', async () => {
    // Arrange
    const world = workWorld([open()]);

    // Act
    const deferred = await world.board.githubBatch(
      async batch => await batch.recordPullRequests('F1' as TaskId, update('passing'), undefined, true),
    );
    const cached = world.store.cards.get('F1' as TaskId);
    const built = await world.board.recordPullRequests('F1' as TaskId, update('passing'));

    // Assert
    should(deferred.task?.work?.stage).equal('work');
    should(cached?.links.prs[0]?.state).equal('merged');
    should(cached?.history.filter(event => event.type === 'staged')).deepEqual([]);
    should(built.task?.work?.stage).equal('built');
  });

  it('should move the task in the same write that records the merge, once', async () => {
    // Arrange
    const world = workWorld([open()]);

    // Act
    const outcome = await world.board.recordPullRequests('F1' as TaskId, update('passing'));
    const again = await world.board.recordPullRequests('F1' as TaskId, update('passing'));

    // Assert
    const task = world.store.cards.get('F1' as TaskId);
    should(outcome.task?.work?.stage).equal('built');
    should(task?.work?.stage).equal('built');
    should(task?.links.prs[0]?.state).equal('merged');
    should(task?.history.filter(event => event.type === 'staged').length).equal(1);
    should(again.task).equal(null);
  });

  it('should not build on a green that is not the head’s: the rollup of another commit, or none, is not evidence (G8)', async () => {
    // Arrange: the same merge, green on a commit that is not the head (no `checksSha` is carried), then no PR head at all
    const world = workWorld([open()]);
    const notHead = { ...update('pending'), observed: [{ ...update('passing').observed[0]!, checksSha: undefined }] };

    // Act
    await world.board.recordPullRequests('F1' as TaskId, notHead);

    // Assert
    should(world.store.cards.get('F1' as TaskId)?.work?.stage).equal('work');
  });

  it('should leave the stage when the spec asks for more than a green merge, however green it is', async () => {
    // Arrange
    const spec = SPEC.replace('merged green', 'Do not mark built when merged green. Run the local smoke test first.');
    const world = workWorld([
      { ...open(), work: { ...open().work!, spec: workSpecOf({ version: 1, markdown: spec }) } },
    ]);

    // Act
    await world.board.recordPullRequests('F1' as TaskId, update('passing'));

    // Assert
    should(world.store.cards.get('F1' as TaskId)?.work?.stage).equal('work');
  });

  it('should leave the stage while the task still waits on a task that is not done, the way the stage move does', async () => {
    // Arrange
    const waiting = { ...open(), dependsOn: [{ task: { id: 'F2' }, until: 'shipped' as const }] };
    const world = workWorld([waiting, workTask({ kind: 'act', stage: 'work' }, { id: 'F2' })]);

    // Act
    await world.board.recordPullRequests('F1' as TaskId, update('passing'));
    const stage = await refusal(world.work.move('F1' as TaskId, { stage: 'built' }, { kind: 'owner' }));

    // Assert
    should(world.store.cards.get('F1' as TaskId)?.work?.stage).equal('work');
    should(stage.code).equal('blocked-by');
  });

  it('should record the merge and leave the stage while the checks are not green', async () => {
    // Arrange
    const world = workWorld([open()]);

    // Act
    await world.board.recordPullRequests('F1' as TaskId, update('failing'));

    // Assert
    const task = world.store.cards.get('F1' as TaskId);
    should(task?.work?.stage).equal('work');
    should(task?.links.prs[0]?.state).equal('merged');
  });
});

describe('a PR covers the spec version it was linked under', () => {
  const v2 = (prs: readonly PrLink[]): Task => makeTask({ spec: workSpecOf({ version: 2, markdown: SPEC }) }, prs);

  it('should not build a superseding spec from the sole PR of the version it replaced', async () => {
    const old = pr({ specVersion: 1 });
    const task = v2([old]);

    should(mayBeBuiltByMerge(task)).equal(false);
    should((await moved(task)).task).equal(null);
  });

  it('should read a PR linked before versions were kept as version 1, and build from one linked under the version that stands', async () => {
    const task = v2([pr({ specVersion: 2 })]);

    should(mayBeBuiltByMerge(makeTask({}, [pr()]))).equal(true);
    should(mayBeBuiltByMerge(v2([pr()]))).equal(false);
    should(mayBeBuiltByMerge(task)).equal(true);
    should((await moved(task)).task?.work?.stage).equal('built');
  });

  it('should keep the older version’s merged PR as history beside the one that builds the version that stands', () => {
    const history = pr({ specVersion: 1 });
    const current = pr({ specVersion: 2, url: 'https://github.com/o/r/pull/2', number: 2 });

    should(mayBeBuiltByMerge(v2([history, current]))).equal(true);
    should(mayBeBuiltByMerge(v2([history, { ...current, checks: 'pending' }]))).equal(false);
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

describe('a revised spec is built by the kept branch’s PR, linked again for it', () => {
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

  it('should not build v2 from the merge of a PR that was never linked again for it', async () => {
    const world = workWorld([revised()]);

    await world.board.recordPullRequests('F1' as TaskId, mergedGreen([]));

    const task = world.store.cards.get('F1' as TaskId);
    should(task?.work?.stage).equal('work');
    should(task?.links.prs[0]?.state).equal('merged');
  });

  it('should build v2 once the PR is linked again for it and then merges green (only what happens after counts)', async () => {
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
    should(linked?.work?.stage).equal('work');
    should(linked?.links.prs.map(each => each.specVersion)).deepEqual([1, 2]);

    const later = new Date(Date.parse(NOW) + 60_000).toISOString();
    const green = mergedGreen([]);
    await world.board.recordPullRequests('F1' as TaskId, {
      ...green,
      observed: [{ ...green.observed[0], mergedAt: later }] as never,
    });

    should(world.store.cards.get('F1' as TaskId)?.work?.stage).equal('built');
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

  it('should never build v2 from a merge timestamped before the re-link (stale: open at 09:59 then merged), and say why', async () => {
    const world = workWorld([revised(later(60_000))]);

    await world.board.recordPullRequests('F1' as TaskId, observedMerge(later(0)));

    const task = world.store.cards.get('F1' as TaskId);
    should(task?.work?.stage).equal('work');
    should(task?.links.prs.map(each => each.specVersion)).deepEqual([1]);
    should(
      task?.history.some(event => event.type === 'note' && /merged before it was linked again/u.test(event.text)),
    ).be.true();
  });

  it('should build v2 from a merge after the re-link, with checks observed for the head', async () => {
    const world = workWorld([revised(later(-60_000))]);

    await world.board.recordPullRequests('F1' as TaskId, observedMerge(later(0)));

    should(world.store.cards.get('F1' as TaskId)?.work?.stage).equal('built');
  });

  const headOf = (head: string | undefined) => {
    const merge = observedMerge(later(0));
    return { ...merge, observed: [{ ...merge.observed[0], headRef: head }] as never };
  };

  it("E3'f: a re-link with no cached head stays provisional: a merge that names no branch builds nothing, and one from ANOTHER branch is removed with the refusal said", async () => {
    const unnamed = workWorld([revised(later(-60_000))]);
    await unnamed.board.recordPullRequests('F1' as TaskId, headOf(undefined));
    should(unnamed.store.cards.get('F1' as TaskId)?.work?.stage).equal('work');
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

  it("E3'f: a poll that names the kept branch confirms the re-link and the merge then builds", async () => {
    const world = workWorld([revised(later(-60_000))]);
    await world.board.recordPullRequests('F1' as TaskId, headOf(undefined));
    should(world.store.cards.get('F1' as TaskId)?.work?.stage).equal('work');
    await world.board.recordPullRequests('F1' as TaskId, headOf('feat/x'));
    should(world.store.cards.get('F1' as TaskId)?.work?.stage).equal('built');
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
