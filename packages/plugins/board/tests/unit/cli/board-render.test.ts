import { describe, it } from 'bun:test';
import { type TaskEvent, CardEventSchema } from '../../../contract/index.ts';
import should from 'should';
import {
  activityLabel,
  type BoardVerb,
  describeEvent,
  laneName,
  prLabel,
  renderActed,
  renderBoard,
  renderBoardMarkdown,
  renderTask,
  renderTermsTable,
  type FerretNames,
  whoLabel,
} from '../../../cli/lib/board-render.ts';
import {
  ANON,
  AT,
  boardTask,
  counts,
  DENISHA,
  FERRETRY_ID,
  KIRIN,
  mergedPr,
  OTHER_ID,
  otherProject,
  pr,
  project,
  response,
} from './fixtures.ts';

const NAMES: Readonly<Record<string, string>> = { [DENISHA]: 'denisha', [KIRIN]: 'kirin' };
const names: FerretNames = id => NAMES[id] ?? id;

const ferret = (id: string) => ({ kind: 'ferret' as const, name: id, ferret: id });

/** An event checked against the wire schema, so a test can never describe an event the daemon would not send. */
const event = (fields: Record<string, unknown>): TaskEvent =>
  CardEventSchema.parse({ seq: 2, at: AT, actor: ferret(DENISHA), ...fields });

const header = 'Ferretry — 3 tasks · 0 closed hidden · 0 stale · 0 orphaned · 0 active';

describe('prLabel', () => {
  it('should say there is no PR when none is linked', () => {
    // Act + Assert
    should(prLabel([])).equal('no PR');
  });

  it('should word each state of the newest PR the way the --pr filter does', () => {
    // Act + Assert
    should(prLabel([pr({ draft: true })])).equal('PR #42 draft');
    should(prLabel([pr()])).equal('PR #42 open');
    should(prLabel([pr({ checks: 'failing' })])).equal('PR #42 open, CI red');
    should(prLabel([mergedPr()])).equal('PR #42 merged');
    should(prLabel([pr({ state: 'closed' })])).equal('PR #42 closed');
    should(prLabel([pr({ state: 'unknown', polledAt: null })])).equal('PR #42 linked');
  });

  it('should name the release a merged PR shipped in', () => {
    // Arrange
    const released = mergedPr({ releasedIn: { version: '1.2.3', tag: 'v1.2.3', at: AT } });

    // Act + Assert
    should(prLabel([released])).equal('PR #42 released 1.2.3');
  });

  it('should show the last PR linked, not the first', () => {
    // Arrange
    const first = pr({ url: 'https://github.com/kirinnee/ferretry/pull/1', number: 1, state: 'closed' });
    const second = pr({ url: 'https://github.com/kirinnee/ferretry/pull/2', number: 2 });

    // Act + Assert
    should(prLabel([first, second])).equal('PR #2 open');
  });
});

describe('activityLabel', () => {
  const ask = [{ ferret: DENISHA, id: 'A1' }];

  it('should show the derived activity when nothing outranks it', () => {
    // Act + Assert
    should(activityLabel(boardTask({ activity: 'stale' }))).equal('stale');
  });

  it('should rank dropped over blocked over blocked by deps, and never say a task waits on the owner', () => {
    // Arrange
    const dropped = { reason: 'superseded', at: AT };
    const blocked = { on: 'external' as const, reason: 'vendor', since: AT };

    // Act + Assert
    should(activityLabel(boardTask({ dropped, blocked, openAsks: ask, blockedBy: [{ id: 'F2' }] }))).equal('dropped');
    should(activityLabel(boardTask({ blocked, openAsks: ask, blockedBy: [{ id: 'F2' }] }))).equal('blocked');
    should(activityLabel(boardTask({ blocked, blockedBy: [{ id: 'F2' }] }))).equal('blocked');
    should(activityLabel(boardTask({ blockedBy: [{ id: 'F2' }], activity: 'active' }))).equal('blocked by deps');
  });
});

describe('whoLabel', () => {
  it('should show owner→assignee when somebody else has the task', () => {
    // Act + Assert
    should(whoLabel(boardTask({ assignee: KIRIN }), names)).equal('denisha→kirin');
  });

  it('should show just the owner when unassigned or assigned to the owner', () => {
    // Act + Assert
    should(whoLabel(boardTask(), names)).equal('denisha');
    should(whoLabel(boardTask({ assignee: DENISHA }), names)).equal('denisha');
  });

  it('should fall back to the session id for a session the directory does not know', () => {
    // Act + Assert
    should(whoLabel(boardTask({ owner: ANON, assignee: KIRIN }), names)).equal(`${ANON}→kirin`);
  });
});

describe('laneName', () => {
  it('should name a lane, and fall back to its id', () => {
    should(laneName('built')).equal('Built');
    should(laneName('gone')).equal('gone');
  });
});

describe('renderBoard', () => {
  const rows = [
    boardTask({
      id: 'F3',
      title: 'Ship the release',
      laneId: 'built',
      links: { prs: [pr({ checks: 'failing' })], branch: null, commits: [], docs: [] },
    }),
    boardTask({ id: 'F1', title: 'Rename the widget' }),
    boardTask({ id: 'F2', title: 'Fix thing', laneId: 'doing', assignee: KIRIN, activity: 'active' }),
  ];

  it('should print the header, then each lane in Kanban order with its tasks', () => {
    // Act
    const text = renderBoard(response({ cards: rows }), [project()], names, 'Ferretry');

    // Assert
    const title = (value: string) => value.padEnd('Rename the widget'.length);
    should(text.split('\n')).eql([
      header,
      '',
      'Triage (1)',
      `  &F1  ${title('Rename the widget')}  denisha  idle  no PR`,
      '',
      'Doing (1)',
      `  &F2  ${title('Fix thing')}  denisha→kirin  active  no PR`,
      '',
      'Built (1)',
      `  &F3  ${title('Ship the release')}  denisha  idle  PR #42 open, CI red`,
    ]);
  });

  it('should print every id as &F…, never #F…', () => {
    // Act
    const text = renderBoard(response({ cards: rows }), [project()], names, 'Ferretry');

    // Assert
    should(text).not.match(/#F\d/u);
    should(text).match(/&F1\b/u).and.match(/&F2\b/u).and.match(/&F3\b/u);
  });

  it('should pad the id column to the widest id', () => {
    // Arrange
    const wide = [boardTask({ id: 'F1' }), boardTask({ id: 'F1234', title: 'Other' })];

    // Act
    const lines = renderBoard(response({ cards: wide }), [project()], names, 'Ferretry').split('\n');

    // Assert
    should(lines.find(line => line.includes('&F1  '))).startWith('  &F1     ');
  });

  it('should order a lane by rank, unranked last, ties by id number', () => {
    // Arrange
    const tasks = [
      boardTask({ id: 'F10', title: 'Ten' }),
      boardTask({ id: 'F9', title: 'Nine' }),
      boardTask({ id: 'F20', title: 'Ranked two', order: 2 }),
      boardTask({ id: 'F30', title: 'Ranked one', order: 1 }),
    ];

    // Act
    const text = renderBoard(response({ cards: tasks }), [project()], names, 'Ferretry');

    // Assert
    const ids = text
      .split('\n')
      .filter(line => line.startsWith('  &'))
      .map(line => line.trim().split(' ')[0]);
    should(ids).eql(['&F30', '&F20', '&F9', '&F10']);
  });

  it('should clip a long title with an ellipsis', () => {
    // Arrange
    const long = 'Extraordinarily Reconfigurable Infrastructural Orchestration Middleware';

    // Act
    const text = renderBoard(response({ cards: [boardTask({ title: long })] }), [project()], names, 'Ferretry');

    // Assert
    should(text)
      .containEql(`${long.slice(0, 47)}…`)
      .and.not.containEql(long);
  });

  it('should say so when no task matches', () => {
    // Act
    const text = renderBoard(response(), [project()], names, 'Ferretry');

    // Assert
    should(text).equal('Ferretry — 0 tasks · 0 closed hidden · 0 stale · 0 orphaned · 0 active\n\nno tasks match');
  });

  it('should show the counts the daemon sent', () => {
    // Act
    const text = renderBoard(
      response({ counts: counts({ closedHidden: 7, stale: 1, orphaned: 2, active: 3 }) }),
      [project()],
      names,
      'Ferretry',
    );

    // Assert
    should(text.split('\n')[0]).equal('Ferretry — 0 tasks · 7 closed hidden · 1 stale · 2 orphaned · 3 active');
  });

  it('should note that more tasks exist than the page holds', () => {
    // Act
    const text = renderBoard(response({ nextCursor: 'abc' }), [project()], names, 'Ferretry');

    // Assert
    should(text).containEql('more tasks exist than this page holds');
  });

  it('should list a task the daemon could not read, with why', () => {
    // Act
    const text = renderBoard(
      response({ quarantined: [{ id: 'F9', reason: 'bad history' }] }),
      [project()],
      names,
      'Ferretry',
    );

    // Assert
    should(text.split('\n').at(-1)).equal('! F9 could not be read (bad history)');
  });

  it('should group a board across projects by project, each in its own lane order', () => {
    // Arrange
    const tasks = [
      boardTask({ id: 'F1', title: 'Mine' }),
      boardTask({ id: 'F2', title: 'Theirs', projectId: OTHER_ID as never, laneId: 'ready' }),
      boardTask({ id: 'F3', title: 'Lost', projectId: 'unfiled', laneId: 'new' }),
    ];
    const board = response({ projectId: null, cards: tasks });

    // Act
    const text = renderBoard(board, [project(), otherProject()], names, 'all projects');

    // Assert
    const lines = text.split('\n');
    should(lines[0]).startWith('all projects — 3 tasks');
    should(lines.filter(line => line.startsWith('# '))).eql(['# Ferretry', '# Other', '# unfiled']);
    should(lines).containEql('Ready (1)').and.containEql('Triage (1)');
    should(lines.indexOf('# Ferretry')).be.below(lines.indexOf('# Other'));
  });

  it('should fall back to the label when the project is not in the listing', () => {
    // Act
    const text = renderBoard(response({ cards: [boardTask()] }), [], names, 'this board');

    // Assert
    should(text.split('\n')[0]).startWith('this board — 1 tasks');
    should(text).containEql('Triage (1)');
  });
});

describe('renderBoardMarkdown', () => {
  it('should print a heading per lane and a table of its tasks', () => {
    // Arrange
    const tasks = [
      boardTask({ id: 'F1', title: 'Rename | widget', assignee: KIRIN }),
      boardTask({
        id: 'F2',
        title: 'Fix',
        laneId: 'built',
        links: { prs: [mergedPr()], branch: null, commits: [], docs: [] },
      }),
    ];

    // Act
    const text = renderBoardMarkdown(response({ cards: tasks }), [project()], names, 'Ferretry');

    // Assert
    should(text.split('\n')).eql([
      '# Ferretry — 2 tasks · 0 closed hidden · 0 stale · 0 orphaned · 0 active',
      '',
      '## Triage (1)',
      '',
      '| Task | Title | Who | Activity | PR |',
      '| --- | --- | --- | --- | --- |',
      '| &F1 | Rename \\| widget | denisha→kirin | idle | no PR |',
      '',
      '## Built (1)',
      '',
      '| Task | Title | Who | Activity | PR |',
      '| --- | --- | --- | --- | --- |',
      '| &F2 | Fix | denisha | idle | PR #42 merged |',
    ]);
  });

  it('should nest lanes under a project heading when the board spans projects', () => {
    // Arrange
    const tasks = [boardTask({ id: 'F1' }), boardTask({ id: 'F2', projectId: OTHER_ID as never, laneId: 'discovery' })];
    const board = response({ projectId: null, cards: tasks });

    // Act
    const text = renderBoardMarkdown(board, [project(), otherProject()], names, 'all projects');

    // Assert
    const lines = text.split('\n');
    should(lines[0]).startWith('# all projects — 2 tasks');
    should(lines).containEql('## Ferretry').and.containEql('### Triage (1)');
    should(lines).containEql('## Other').and.containEql('### Discovery (1)');
  });

  it('should say so when no task matches', () => {
    // Act
    const text = renderBoardMarkdown(response(), [project()], names, 'Ferretry');

    // Assert
    should(text.split('\n').slice(-2)).eql(['', 'No tasks match.']);
  });
});

describe('describeEvent', () => {
  it('should word an event with the lane names', () => {
    // Act + Assert
    should(describeEvent(event({ type: 'assigned', from: null, to: KIRIN }), names)).equal('assigned nobody → kirin');
  });
});

describe('renderTermsTable', () => {
  it('should align the meanings after the longest term', () => {
    // Act + Assert
    should(
      renderTermsTable([
        { term: 'lane', meaning: 'a column' },
        { term: 'card', meaning: 'one task' },
        { term: 'ubiquitous', meaning: 'shared words' },
      ]),
    ).equal('lane        a column\ncard        one task\nubiquitous  shared words');
  });
});

describe('renderCard', () => {
  const full = (): ReturnType<typeof boardTask> =>
    boardTask({
      id: 'F7',
      title: 'Rename the widget',
      laneId: 'doing',
      summary: 'make the widget name clearer',
      parent: { id: 'F5' },
      assignee: KIRIN,
      shippedIn: { version: '1.2.3', tag: 'v1.2.3', at: AT },
      blocked: { on: 'external', reason: 'waiting on vendor', since: AT },
      ask: { text: 'rename it please', source: 'chat://1' },
      clarifications: [{ text: 'and the docs too', source: 'chat://2', at: AT, by: { kind: 'owner' } }],
      premise: 'the name confuses people',
      context: 'see &F3',
      terms: [
        { term: 'widget', meaning: 'the thing' },
        { term: 'lane', meaning: 'a column' },
      ],
      brief: 'rename it everywhere',
      howToTest: '1. Run fy task show\n2. See the new name',
      progress: { now: 'renaming', doneSoFar: '- the type', next: '' },
      rollup: {
        children: 2,
        byCategory: { backlog: 1, active: 1, shipped: 0, verify: 0, closed: 0 },
        active: 1,
        lastTouchedAt: null,
      },
      dependsOn: [
        { task: { id: 'F2' }, until: 'shipped' },
        { task: { id: 'F3' }, until: 'released' },
        { task: { id: 'F4' }, until: 'shipped', override: { by: 'owner', reason: 'urgent', at: AT } },
      ],
      blockedBy: [{ id: 'F2' }],
      blocks: [{ id: 'F8' }, { id: 'F9' }],
      links: {
        prs: [pr()],
        branch: 'feat/rename',
        commits: ['abc123'],
        docs: ['docs/a.md'],
      },
      files: ['src/a.ts', 'src/b.ts'],
      openAsks: [
        { ferret: DENISHA, id: 'A1' },
        { ferret: DENISHA, id: 'A2' },
      ],
      history: [
        event({ seq: 1, type: 'created', laneId: 'new' }),
        event({ seq: 2, type: 'note', text: 'started', actor: { kind: 'owner' } }),
        event({ seq: 3, type: 'note', text: 'from chat', actor: { kind: 'owner' } }),
        event({ seq: 4, type: 'blocked', reason: 'vendor', actor: { kind: 'daemon' } }),
        event({ seq: 5, type: 'note', text: 'checked', actor: { kind: 'owner', via: 'admin-token' } }),
      ],
    });

  const child = (id: string, laneId: string) =>
    boardTask({ id, title: `Child ${id}`, laneId: laneId as never, parent: { id: 'F7' }, activity: 'active' });

  it('should print the face, the ask, then every section the task has', () => {
    // Act
    const text = renderTask(full(), [child('F11', 'doing'), child('F12', 'new')], names);

    // Assert
    const lines = text.split('\n');
    should(lines.slice(0, 8)).eql([
      '&F7  Rename the widget  [feature]',
      'lane      Doing  ·  blocked',
      'who       denisha→kirin',
      `project   ${FERRETRY_ID}`,
      'summary   make the widget name clearer',
      'parent    &F5',
      'shipped   1.2.3',
      'blocked   waiting on vendor',
    ]);
    should(lines).containEql('Ask').and.containEql('  rename it please').and.containEql('  — chat://1');
    should(lines).containEql('Clarified').and.containEql('  and the docs too').and.containEql('  — chat://2');
    should(lines).containEql('Premise').and.containEql('  the name confuses people');
    should(lines).containEql('Context').and.containEql('  see &F3');
    should(lines).containEql('Terms').and.containEql('  widget  the thing').and.containEql('  lane    a column');
    should(lines).containEql('Brief').and.containEql('  rename it everywhere');
    should(lines)
      .containEql('How to test')
      .and.containEql('  1. Run fy task show')
      .and.containEql('  2. See the new name');
  });

  it('should list the children with their lane and activity under a roll-up heading', () => {
    // Act
    const lines = renderTask(full(), [child('F11', 'doing'), child('F12', 'new')], names).split('\n');

    // Assert
    should(lines).containEql('Children — 2 children, 1 active');
    should(lines).containEql('  &F11  Child F11  (Doing, active)');
    should(lines).containEql('  &F12  Child F12  (Triage, active)');
  });

  it('should say children are not on this board when the roll-up counts some that were not fetched', () => {
    // Act
    const lines = renderTask(full(), [], names).split('\n');

    // Assert
    should(lines).containEql('Children — 2 children, 1 active').and.containEql('  not on this board');
  });

  it('should show children even when the roll-up says none', () => {
    // Act
    const lines = renderTask(boardTask(), [child('F11', 'new')], names).split('\n');

    // Assert
    should(lines).containEql('Children — 0 children, 0 active');
  });

  it('should print the Progress parts right after the header lines and before the Ask, skipping an empty part', () => {
    // Act
    const lines = renderTask(full(), [], names).split('\n');

    // Assert
    const progress = lines.indexOf('Progress');
    should(progress).be.above(lines.indexOf('blocked   waiting on vendor'));
    should(progress).be.below(lines.indexOf('Ask'));
    should(lines.slice(progress + 1, progress + 6)).eql([
      '  Now',
      '    renaming',
      '  ',
      '  Done so far',
      '    - the type',
    ]);
    should(lines).not.containEql('  Next');
  });

  it('should leave Progress out for a task with none, or with every part empty', () => {
    // Act
    const none = renderTask(boardTask(), [], names);
    const empty = renderTask(boardTask({ progress: { now: '', doneSoFar: ' ', next: '' } }), [], names);

    // Assert
    should(none).not.match(/Progress/u);
    should(empty).not.match(/Progress/u);
  });

  it('should leave How to test out for a task without one', () => {
    // Act
    const text = renderTask(boardTask(), [], names);

    // Assert
    should(text).not.match(/How to test/u);
  });

  it('should leave the children section out for a task with none', () => {
    // Act
    const text = renderTask(boardTask(), [], names);

    // Assert
    should(text).not.match(/Children/u);
  });

  it('should mark each dependency waiting, done or overridden, and list what it blocks', () => {
    // Act
    const lines = renderTask(full(), [], names).split('\n');

    // Assert
    should(lines).containEql('Depends on');
    should(lines).containEql('  &F2  until shipped  (waiting)');
    should(lines).containEql('  &F3  until released  (done)');
    should(lines).containEql('  &F4  until shipped  (overridden)');
    should(lines).containEql('Blocks').and.containEql('  &F8, &F9');
  });

  it('should list the links, the files and the agendas that carry the task', () => {
    // Act
    const lines = renderTask(full(), [], names).split('\n');

    // Assert
    should(lines).containEql('Links');
    should(lines).containEql('  pr      https://github.com/kirinnee/ferretry/pull/42  (PR #42 open)');
    should(lines)
      .containEql('  branch  feat/rename')
      .and.containEql('  commit  abc123')
      .and.containEql('  doc     docs/a.md');
    const task = full();
    const onMerge = {
      from: 'work',
      to: 'built',
      at: task.createdAt,
      pr: 'https://github.com/kirinnee/ferretry/pull/42',
    } as const;
    should(renderTask({ ...task, links: { ...task.links, onMerge } }, [], names)).containEql(
      '  merge   From work to built when PR #42 is merged',
    );
    should(lines).containEql('Files').and.containEql('  src/a.ts').and.containEql('  src/b.ts');
    should(lines).containEql('For the owner').and.containEql('  ^A1, ^A2');
    should(lines.some(line => line.includes('waiting on you'))).be.false();
  });

  it('should list the open agendas without a waiting line', () => {
    // Act
    const lines = renderTask(boardTask({ openAsks: [{ ferret: DENISHA, id: 'A1' }] }), [], names).split('\n');

    // Assert
    should(lines).containEql('  ^A1');
    should(lines.some(line => line.includes('waiting on you:'))).be.false();
  });

  it('should print the history with each actor named', () => {
    // Act
    const lines = renderTask(full(), [], names).split('\n');

    // Assert
    should(lines).containEql('History');
    should(lines).containEql(`    1  ${AT}  denisha  created in Triage`);
    should(lines).containEql(`    2  ${AT}  owner  note: started`);
    should(lines).containEql(`    3  ${AT}  owner  note: from chat`);
    should(lines).containEql(`    4  ${AT}  daemon  blocked: vendor`);
    // The admin token is said for what it is: never "owner".
    should(lines).containEql(
      `    5  ${AT}  the admin token (the owner at this machine, or a ferret without its own credential)  note: checked`,
    );
  });

  it('should print a dropped task as dropped, with why, and leave empty parts out', () => {
    // Arrange
    const dropped = boardTask({ dropped: { reason: 'superseded', at: AT } });

    // Act
    const text = renderTask(dropped, [], names);

    // Assert
    const lines = text.split('\n');
    should(lines[1]).equal('lane      Triage  ·  dropped');
    should(lines).containEql('dropped   superseded');
    for (const absent of [
      'summary',
      'parent',
      'shipped',
      'suggests',
      'blocked ',
      'Premise',
      'Context',
      'Terms',
      'Brief',
      'Links',
      'Files',
      'Agenda',
      'Clarified',
      'Depends on',
      'Blocks',
    ]) {
      should(text).not.containEql(absent);
    }
  });

  it('should print every id as &F… and never as #F…', () => {
    // Act
    const text = renderTask(full(), [child('F11', 'new')], names);

    // Assert
    should(text).not.match(/#F\d/u);
    should(text).match(/&F7\b/u);
  });
});

describe('renderActed', () => {
  const verbs: readonly (readonly [BoardVerb, string])[] = [
    ['create', 'created'],
    ['focus', 'is now your focus'],
    ['block', 'blocked'],
    ['unblock', 'unblocked'],
    ['depend', 'dependency recorded'],
    ['undepend', 'dependency removed'],
    ['drop', 'dropped'],
    ['clarify', 'clarified'],
    ['link', 'linked'],
    ['assign', 'assigned'],
    ['note', 'noted'],
    ['order', 'ranked'],
    ['reparent', 're-parented'],
    ['file', 'file recorded'],
    ['edit', 'edited'],
    ['refile', 'refiled'],
    ['visibility', 'visibility changed'],
  ];

  for (const [verb, past] of verbs) {
    it(`should say what ${verb} did and where the task stands now`, () => {
      // Act
      const line = renderActed(
        verb,
        boardTask({ id: 'F1', laneId: 'built', assignee: KIRIN, activity: 'active' }),
        names,
      );

      // Assert
      should(line).equal(`&F1 ${past} — Built, denisha→kirin, active`);
    });
  }
});
