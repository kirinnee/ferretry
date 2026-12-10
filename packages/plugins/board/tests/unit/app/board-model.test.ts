import { describe, expect, it } from 'bun:test';

import {
  type BoardFilters,
  type BoardMachineData,
  boardTaskKey,
  boardFiltersToSearch,
  changesParams,
  countsParams,
  findParams,
  unitKey,
  taskMatchesQuery,
  checkMove,
  inDateRange,
  inLane,
  isMine,
  NO_BOARD_FILTERS,
  NO_DATE_RANGE,
  parseBoardFilters,
  runningOn,
  showsAgents,
  serverQueryKey,
  toServerQuery,
} from '../../../app/lib/board-model.ts';
import {
  CHILD,
  COUNTS,
  boardTask,
  laneSetFor,
  laptop,
  OTHER_PROJECT,
  originTask,
  PROJECT,
  phone,
  unasked,
  workstation,
} from './board-support.ts';
import { mergeBoardAt as mergeBoard } from './board-support.ts';

const data = (machine: typeof laptop, name: string, tasks: ReturnType<typeof boardTask>[], version = '4.110.0') =>
  ({
    daemonId: machine.daemonId,
    machine: name,
    version,
    cards: tasks,
    laneSets: new Map([[PROJECT, laneSetFor()]]),
    counts: { ...COUNTS, active: tasks.length },
    quarantined: [],
    laneCounts: new Map(),
    moreLanes: new Set<string>(),
  }) satisfies BoardMachineData;

describe('mergeBoard', () => {
  it('keeps two machines’ same-numbered cards apart, keyed (daemonId, taskId)', () => {
    const model = mergeBoard(
      [
        data(laptop, 'laptop', [boardTask('F12', { title: 'on laptop' })]),
        data(workstation, 'workstation', [boardTask('F12', { title: 'on workstation' })]),
      ],
      NO_BOARD_FILTERS,
    );
    expect(model.cards.map(entry => entry.key)).toEqual([
      boardTaskKey(laptop.daemonId, 'F12'),
      boardTaskKey(workstation.daemonId, 'F12'),
    ]);
    expect(model.cards.map(entry => entry.task.title)).toEqual(['on laptop', 'on workstation']);
    expect(model.multiMachine).toBe(true);
  });

  it('groups project → lane per machine, with each machine’s own lane set', () => {
    const wide = { ...laneSetFor(), lanes: laneSetFor().lanes.filter(lane => lane.id !== 'plan') };
    const model = mergeBoard(
      [
        data(laptop, 'laptop', [boardTask('F1', { laneId: 'implement' }), boardTask('F2', { laneId: 'review' })]),
        {
          ...data(workstation, 'workstation', [boardTask('F1', { laneId: 'implement' })]),
          laneSets: new Map([[PROJECT, wide]]),
        },
      ],
      NO_BOARD_FILTERS,
    );
    expect(model.groups.map(group => [group.daemonId, group.projectId])).toEqual([
      [laptop.daemonId, PROJECT],
      [workstation.daemonId, PROJECT],
    ]);
    const [first, second] = model.groups;
    expect(first?.lanes.map(lane => lane.id)).toContain('plan');
    expect(second?.lanes.map(lane => lane.id)).not.toContain('plan');
    expect(first?.lanes.find(lane => lane.id === 'implement')?.cards.map(entry => entry.task.id)).toEqual(['F1']);
    expect(first?.lanes.find(lane => lane.id === 'review')?.cards.map(entry => entry.task.id)).toEqual(['F2']);
  });

  it('sums the counts, surfaces quarantined cards per machine and never drops an unplaced card', () => {
    const quarantined = [{ id: 'F9', reason: 'unreadable' }] as never;
    const model = mergeBoard(
      [
        { ...data(laptop, 'laptop', [boardTask('F1')]), quarantined },
        { ...data(workstation, 'workstation', [boardTask('F2', { laneId: 'gone' })]), counts: null },
      ],
      NO_BOARD_FILTERS,
    );
    expect(model.counts.active).toBe(1);
    expect(model.quarantined.map(entry => [entry.daemonId, entry.cards])).toEqual([[laptop.daemonId, quarantined]]);
    expect(model.groups[1]?.unplaced.map(entry => entry.task.id)).toEqual(['F2']);
  });

  it('applies the machine and mine filters, and leaves the rest to the daemon', () => {
    const owners = [
      boardTask('F1', { createdBy: { kind: 'owner' } }),
      boardTask('F2'),
      boardTask('F3', { openAsks: [{ ferret: CHILD, id: 'A1' }] }),
    ];
    const machines = [data(laptop, 'laptop', owners), data(workstation, 'workstation', [boardTask('F4')])];
    expect(
      mergeBoard(machines, { ...NO_BOARD_FILTERS, machine: workstation.daemonId }).cards.map(entry => entry.task.id),
    ).toEqual(['F4']);
    expect(mergeBoard(machines, { ...NO_BOARD_FILTERS, mine: true }).cards.map(entry => entry.task.id)).toEqual(['F1']);
    expect(isMine(boardTask('F2'))).toBe(false);
    // A task opened on the admin token is an owner task underneath (its `via` only labels it): still mine.
    expect(isMine({ ...boardTask('F5'), createdBy: { kind: 'owner', via: 'admin-token' } })).toBe(true);
  });

  it('hides agent cards unless asked, or unless a ferret or an activity is chosen', () => {
    const machines = [data(laptop, 'laptop', [originTask('F1', 'human'), originTask('F2', 'agent', { id: 'F1' })])];
    const ids = (filters: BoardFilters) => mergeBoard(machines, filters).cards.map(entry => entry.task.id);
    expect(ids(NO_BOARD_FILTERS)).toEqual(['F1']);
    expect(ids({ ...NO_BOARD_FILTERS, agents: true })).toEqual(['F1', 'F2']);
    expect(ids({ ...NO_BOARD_FILTERS, ferret: CHILD })).toEqual(['F1', 'F2']);
    expect(ids({ ...NO_BOARD_FILTERS, activity: 'active' })).toEqual(['F1', 'F2']);
    expect(showsAgents(NO_BOARD_FILTERS)).toBe(false);
    expect(mergeBoard(machines, NO_BOARD_FILTERS).splitsAgents).toBe(true);
  });

  it('takes the agent cards the board is not showing out of the header counts, so a pill and its cards agree', () => {
    const laneSet = laneSetFor();
    const counted = (tasks: ReturnType<typeof originTask>[]) =>
      mergeBoard([{ ...data(laptop, 'laptop', tasks), counts: { ...COUNTS, active: 4 } }], NO_BOARD_FILTERS).counts;
    expect(laneSet.lanes.some(lane => lane.id === 'tested' && lane.category === 'verify')).toBe(true);
    const tasks = [
      originTask('F1', 'human', null, { laneId: 'tested' }),
      originTask('F2', 'agent', { id: 'F1' }, { laneId: 'tested', activity: 'active' }),
      originTask('F3', 'agent', null, {
        laneId: 'tested',
        openAsks: [{ ferret: CHILD, id: 'A1' }],
      }),
    ];
    expect(counted(tasks)).toMatchObject({ active: 2 });
    const shown = mergeBoard([{ ...data(laptop, 'laptop', tasks), counts: { ...COUNTS, active: 3 } }], {
      ...NO_BOARD_FILTERS,
      agents: true,
    });
    expect(shown.counts.active).toBe(3);
  });

  it('keeps a card an agent asked for (askedBy alone) out of every count while Show private is off', () => {
    const asked = (id: string, askedBy: 'person' | 'agent') => boardTask(id, { laneId: 'tested', askedBy });
    const tasks = [asked('F1', 'person'), asked('F2', 'agent'), asked('F3', 'agent')];
    const read = (agents: boolean) =>
      mergeBoard([{ ...data(laptop, 'laptop', tasks), counts: { ...COUNTS, active: 3 } }], {
        ...NO_BOARD_FILTERS,
        agents,
      });

    expect(read(false).counts).toMatchObject({ active: 1 });
    expect(read(false).cards.map(entry => entry.task.id)).toEqual(['F1']);
    expect(read(true).counts.active).toBe(3);
    expect(read(true).cards.map(entry => entry.task.id)).toEqual(['F1', 'F2', 'F3']);
  });

  it('keeps a top-level card the daemon says is for the owner, though its stored askedBy is agent', () => {
    const tasks = [
      boardTask('F1', { origin: 'human', askedBy: 'agent' }),
      boardTask('F2', { origin: 'agent', askedBy: 'agent' }),
      boardTask('F3', { origin: 'human', askedBy: 'agent', parent: { id: 'F1' } }),
    ];
    const ids = (filters: BoardFilters) =>
      mergeBoard([data(laptop, 'laptop', tasks)], filters).cards.map(entry => entry.task.id);
    expect(ids(NO_BOARD_FILTERS)).toEqual(['F1']);
    expect(ids({ ...NO_BOARD_FILTERS, agents: true })).toEqual(['F1', 'F2', 'F3']);
  });

  it('counts a sub-card as a ferret card unless a person asked for it', () => {
    const machines = [
      data(laptop, 'laptop', [
        boardTask('F1'),
        boardTask('F2', { parent: { id: 'F1' }, askedBy: 'agent' }),
        boardTask('F3', { parent: { id: 'F1' }, askedBy: 'person' }),
        boardTask('F4', { parent: { id: 'F1' }, askedBy: 'agent' }),
      ]),
    ];
    const ids = (filters: BoardFilters) => mergeBoard(machines, filters).cards.map(entry => entry.task.id);
    expect(ids(NO_BOARD_FILTERS)).toEqual(['F1', 'F3']);
    expect(ids({ ...NO_BOARD_FILTERS, agents: true })).toEqual(['F1', 'F2', 'F3', 'F4']);
    expect(ids({ ...NO_BOARD_FILTERS, ferret: CHILD })).toEqual(['F1', 'F2', 'F3', 'F4']);
  });

  it('hides the cards a daemon calls private and shows the ones it calls public, whoever asked', () => {
    const machines = [
      data(laptop, 'laptop', [
        boardTask('F1', { askedBy: 'person', visibility: 'public' }),
        boardTask('F2', { askedBy: 'person', visibility: 'private' }),
        boardTask('F3', { askedBy: 'agent', visibility: 'public' }),
        boardTask('F4', { parent: { id: 'F1' }, askedBy: 'person', visibility: 'private' }),
      ]),
    ];
    const ids = (filters: BoardFilters) => mergeBoard(machines, filters).cards.map(entry => entry.task.id);
    expect(ids(NO_BOARD_FILTERS)).toEqual(['F1', 'F3']);
    expect(ids({ ...NO_BOARD_FILTERS, agents: true })).toEqual(['F1', 'F2', 'F3', 'F4']);
  });

  it('treats a sub-card from a daemon that says nothing about who asked as a ferret card, and offers the filter', () => {
    const machines = [data(laptop, 'laptop', unasked([boardTask('F1'), boardTask('F2', { parent: { id: 'F1' } })]))];
    expect(mergeBoard(machines, NO_BOARD_FILTERS).cards.map(entry => entry.task.id)).toEqual(['F1']);
    expect(mergeBoard(machines, NO_BOARD_FILTERS).splitsAgents).toBe(true);
  });

  it('takes ferret sub-cards out of the header counts while they are hidden, and back in when shown', () => {
    const tasks = [
      boardTask('F1', { laneId: 'tested' }),
      boardTask('F2', { laneId: 'tested', parent: { id: 'F1' }, askedBy: 'agent' }),
      boardTask('F3', { laneId: 'tested', parent: { id: 'F1' }, askedBy: 'agent', activity: 'active' }),
    ];
    const read = (agents: boolean) =>
      mergeBoard([{ ...data(laptop, 'laptop', tasks), counts: { ...COUNTS, active: 1 } }], {
        ...NO_BOARD_FILTERS,
        agents,
      }).counts;
    expect(read(false)).toMatchObject({ active: 0 });
    expect(read(true)).toMatchObject({ active: 1 });
  });

  it('shows every card and offers no toggle when the daemon does not say who asked', () => {
    const machines = [data(laptop, 'laptop', unasked([boardTask('F1'), boardTask('F2')]))];
    const model = mergeBoard(machines, NO_BOARD_FILTERS);
    expect(model.cards.map(entry => entry.task.id)).toEqual(['F1', 'F2']);
    expect(model.splitsAgents).toBe(false);
  });

  it('orders a lane by order, then longest untouched, then id', () => {
    const model = mergeBoard(
      [
        data(laptop, 'laptop', [
          boardTask('F3', { lastTouchedAt: '2026-08-01T10:00:00.000Z' }),
          boardTask('F2', { lastTouchedAt: '2026-08-01T08:00:00.000Z' }),
          boardTask('F1', { order: 0 }),
          boardTask('F4', { order: 1 }),
        ]),
      ],
      NO_BOARD_FILTERS,
    );
    expect(model.groups[0]?.lanes.find(lane => lane.id === 'implement')?.cards.map(entry => entry.task.id)).toEqual([
      'F1',
      'F4',
      'F3',
      'F2',
    ]);
  });
});

describe('runningOn', () => {
  const machines = [
    { daemonId: laptop.daemonId, machine: 'laptop', version: '4.110.0' },
    { daemonId: workstation.daemonId, machine: 'workstation', version: '4.109.2' },
    { daemonId: phone.daemonId, machine: 'phone', version: null },
  ];

  it('is empty for a card that has not shipped', () => {
    expect(runningOn(null, machines)).toEqual([]);
  });

  it('is true only where the daemon’s version is at or past the release', () => {
    const answer = runningOn({ version: '4.110.0' }, machines);
    expect(answer.map(entry => [entry.machine, entry.has])).toEqual([
      ['laptop', true],
      ['workstation', false],
      ['phone', false],
    ]);
  });

  it('treats a version it cannot compare as not running it', () => {
    expect(
      runningOn({ version: '4.110.0' }, [{ daemonId: phone.daemonId, machine: 'm', version: 'garbage' }])[0]?.has,
    ).toBe(false);
  });

  it('is set on every merged card from every paired machine’s version', () => {
    const shipped = boardTask('F1', {
      shippedIn: { version: '4.110.0', tag: 'v4.110.0', at: '2026-08-01T10:00:00.000Z' },
    });
    const model = mergeBoard(
      [data(laptop, 'laptop', [shipped], '4.110.0'), data(workstation, 'workstation', [], '4.100.0')],
      NO_BOARD_FILTERS,
    );
    expect(model.cards[0]?.runningOn.map(entry => [entry.machine, entry.has])).toEqual([
      ['laptop', true],
      ['workstation', false],
    ]);
  });
});

describe('filters and the URL', () => {
  const full: BoardFilters = {
    project: PROJECT,
    machine: laptop.daemonId,
    ferret: CHILD,
    kind: 'bug',
    pr: 'ci_red',
    state: 'all',
    activity: 'blocked',
    mine: true,
    agents: true,
    lane: 'Review/CI',
    created: { preset: '7d', from: null, to: null },
    touched: { preset: null, from: '2026-10-01', to: '2026-10-30' },
  };

  it('round-trips every filter through the query string', () => {
    expect(parseBoardFilters(boardFiltersToSearch(full).toString())).toEqual(full);
    expect(parseBoardFilters(boardFiltersToSearch(NO_BOARD_FILTERS))).toEqual(NO_BOARD_FILTERS);
  });

  it('leaves the defaults out, so the plain board has a plain URL', () => {
    expect(boardFiltersToSearch(NO_BOARD_FILTERS).toString()).toBe('');
    expect(boardFiltersToSearch({ ...NO_BOARD_FILTERS, mine: true }).toString()).toBe('mine=1');
    expect(boardFiltersToSearch({ ...NO_BOARD_FILTERS, agents: true }).toString()).toBe('agents=1');
    expect(parseBoardFilters('agents=1').agents).toBe(true);
    expect(parseBoardFilters('agents=0').agents).toBe(false);
  });

  it('reads a link that says nothing about private cards as this device’s choice, and a link that says wins', () => {
    const on = { agents: true };
    expect(parseBoardFilters('', on).agents).toBe(true);
    expect(parseBoardFilters('agents=0', on).agents).toBe(false);
    expect(parseBoardFilters('agents=1', { agents: false }).agents).toBe(true);
    expect(parseBoardFilters('agents=junk', on).agents).toBe(true);
  });

  it('writes the private choice only where it differs from the device’s, and round-trips under either default', () => {
    for (const defaults of [{ agents: false }, { agents: true }]) {
      for (const agents of [false, true]) {
        const filters = { ...NO_BOARD_FILTERS, agents };
        const search = boardFiltersToSearch(filters, defaults);
        expect(search.has('agents')).toBe(agents !== defaults.agents);
        expect(parseBoardFilters(search, defaults)).toEqual(filters);
      }
    }
    expect(boardFiltersToSearch({ ...NO_BOARD_FILTERS, agents: false }, { agents: true }).toString()).toBe('agents=0');
  });

  it('writes a lane and each date range in the URL, a preset or a custom range but never both', () => {
    const search = boardFiltersToSearch({
      ...NO_BOARD_FILTERS,
      lane: 'review',
      created: { preset: 'today', from: null, to: null },
      touched: { preset: null, from: '2026-10-01', to: null },
    });
    expect(search.toString()).toBe('lane=review&created=today&touchedFrom=2026-10-01');
    expect(parseBoardFilters(search)).toMatchObject({
      lane: 'review',
      created: { preset: 'today', from: null, to: null },
      touched: { preset: null, from: '2026-10-01', to: null },
    });
  });

  it('reads a preset over a custom range, and drops a date it cannot read', () => {
    const preset = parseBoardFilters('created=30d&createdFrom=2026-10-01');
    expect(preset.created).toEqual({ preset: '30d', from: null, to: null });
    const bad = parseBoardFilters('createdFrom=2026-02-31&createdTo=yesterday&touched=1y&touchedTo=2026-10-30');
    expect(bad.created).toEqual(NO_DATE_RANGE);
    expect(bad.touched).toEqual({ preset: null, from: null, to: '2026-10-30' });
    expect(parseBoardFilters('lane=%20').lane).toBeNull();
  });

  it('drops a value it does not know instead of failing', () => {
    expect(
      parseBoardFilters('?kind=nonsense&pr=maybe&state=weird&activity=x&project=not-a-uuid&mine=0&machine=%20'),
    ).toEqual(NO_BOARD_FILTERS);
    expect(parseBoardFilters(new URLSearchParams('mine=true')).mine).toBe(true);
  });

  it('sends the daemon’s part of the query only, and shares one read between equal queries', () => {
    const query = toServerQuery(full);
    expect(query).toEqual({
      project: PROJECT,
      ferret: CHILD,
      kind: 'bug',
      pr: 'ci_red',
      state: 'all',
      activity: 'blocked',
      agents: true,
      laneIds: null,
      parent: null,
      ferrets: null,
      focus: null,
      limit: null,
    });
    expect(serverQueryKey(query)).toBe(serverQueryKey(toServerQuery({ ...full, machine: null, mine: false })));
    const lane = { kind: 'lane', project: PROJECT, lane: 'review', visibility: 'public' } as const;
    const params = findParams({ ...query, limit: 25 }, lane, 'cursor-1');
    expect(params.get('prState')).toBe('ci_red');
    expect(params.get('cursor')).toBe('cursor-1');
    expect(params.get('limit')).toBe('25');
    expect(params.get('lane')).toBe('review');
    expect(params.get('visibility')).toBe('public');
    expect(params.get('machine')).toBeNull();
    expect(findParams(toServerQuery(NO_BOARD_FILTERS), lane).get('state')).toBe('open');
  });

  it('sends the Ferret filter on every read of a view: the pages, the delta and the counts', () => {
    const query = { ...toServerQuery(NO_BOARD_FILTERS), ferret: CHILD, project: PROJECT };
    const lane = { kind: 'lane', project: PROJECT, lane: 'review', visibility: 'public' } as const;
    expect(findParams(query, lane).get('ferret')).toBe(CHILD);
    expect(findParams(query, { kind: 'parent', parent: 'F1' }).get('ferret')).toBe(CHILD);
    expect(changesParams(query, 4).get('ferret')).toBe(CHILD);
    expect(countsParams(query).get('ferret')).toBe(CHILD);
    expect(findParams(toServerQuery(NO_BOARD_FILTERS), lane).has('ferret')).toBe(false);
    expect(changesParams(toServerQuery(NO_BOARD_FILTERS), 4).has('ferret')).toBe(false);
  });

  it('shares no read between views that read different focus tasks', () => {
    const query = toServerQuery(NO_BOARD_FILTERS);
    expect(serverQueryKey({ ...query, ferrets: ['a'], focus: 'F1' })).not.toBe(
      serverQueryKey({ ...query, ferrets: ['a'], focus: 'F2' }),
    );
  });

  it('names a page by its unit, and a delta and the counts by their scope', () => {
    const open = toServerQuery(NO_BOARD_FILTERS);
    expect(unitKey({ kind: 'parent', parent: 'F1' })).not.toBe(unitKey({ kind: 'ferrets', ferrets: ['F1'] }));
    expect(findParams(open, { kind: 'parent', parent: 'F9' }).get('parent')).toBe('F9');
    expect(findParams(open, { kind: 'ferrets', ferrets: ['a', 'b'] }).get('ferrets')).toBe('a,b');
    expect(changesParams(open, 7).toString()).toBe(`visibility=public&since=7`);
    expect(changesParams({ ...open, project: PROJECT, agents: true }, 7).toString()).toBe(
      `project=${PROJECT}&visibility=all&since=7`,
    );
    expect(changesParams({ ...open, parent: 'F1' }, 3).toString()).toBe('parent=F1&since=3');
    expect(changesParams({ ...open, ferrets: ['a'] }, 3).toString()).toBe('ferrets=a&since=3');
    expect(countsParams({ ...open, project: PROJECT, kind: 'bug' }).toString()).toBe(
      `project=${PROJECT}&kind=bug&state=open`,
    );
  });
});

describe('taskMatchesQuery scopes', () => {
  const lanes = laneSetFor();
  const base = toServerQuery(NO_BOARD_FILTERS);

  it('keeps a task a ferrets scope names, by owner or assignee, and drops the rest', () => {
    const scope = { ...base, ferrets: [CHILD] };
    expect(taskMatchesQuery(boardTask('F1', { owner: CHILD }), lanes, scope)).toBe(true);
    expect(taskMatchesQuery(boardTask('F2', { assignee: CHILD }), lanes, scope)).toBe(true);
    expect(taskMatchesQuery(boardTask('F3', { owner: 'someone-else' }), lanes, scope)).toBe(false);
  });

  it('keeps a private task out of a lane view unless Show private is on, and in a parent or ferrets scope always', () => {
    const hidden = boardTask('F1', { askedBy: 'agent' });
    expect(taskMatchesQuery(hidden, lanes, base)).toBe(false);
    expect(taskMatchesQuery(hidden, lanes, { ...base, agents: true })).toBe(true);
    expect(taskMatchesQuery({ ...hidden, parent: { id: 'F9' } } as never, lanes, { ...base, parent: 'F9' })).toBe(true);
  });
});

describe('cardMatchesQuery', () => {
  const open = toServerQuery(NO_BOARD_FILTERS);
  const lanes = laneSetFor();

  it('keeps an open card and drops closed and dropped ones from the default board', () => {
    expect(taskMatchesQuery(boardTask('F1'), lanes, open)).toBe(true);
    expect(taskMatchesQuery(boardTask('F1', { laneId: 'closed' }), lanes, open)).toBe(false);
    expect(taskMatchesQuery(boardTask('F1', { laneId: 'closed' }), lanes, { ...open, state: 'closed' })).toBe(true);
    expect(taskMatchesQuery(boardTask('F1'), lanes, { ...open, state: 'all' })).toBe(true);
  });

  it('judges a card with no known lane set by whether it was dropped', () => {
    expect(taskMatchesQuery(boardTask('F1'), null, open)).toBe(true);
    expect(taskMatchesQuery(boardTask('F1'), null, { ...open, state: 'dropped' })).toBe(false);
  });

  it('matches project, ferret, kind, pr state and activity', () => {
    expect(taskMatchesQuery(boardTask('F1'), lanes, { ...open, project: OTHER_PROJECT })).toBe(false);
    expect(taskMatchesQuery(boardTask('F1', { assignee: CHILD }), lanes, { ...open, ferret: CHILD })).toBe(true);
    expect(taskMatchesQuery(boardTask('F1'), lanes, { ...open, ferret: CHILD })).toBe(false);
    expect(taskMatchesQuery(boardTask('B1', { kind: 'bug' }), lanes, { ...open, kind: 'feature' })).toBe(false);
    expect(taskMatchesQuery(boardTask('F1'), lanes, { ...open, pr: 'none' })).toBe(true);
    expect(taskMatchesQuery(boardTask('F1'), lanes, { ...open, pr: 'merged' })).toBe(false);
    expect(taskMatchesQuery(boardTask('F1', { activity: 'stale' }), lanes, { ...open, activity: 'stale' })).toBe(true);
    expect(taskMatchesQuery(boardTask('F1'), lanes, { ...open, activity: 'blocked' })).toBe(false);
  });
});

describe('checkMove', () => {
  const lanes = laneSetFor();

  it('lets a forward move go without a reason', () => {
    expect(checkMove(lanes, 'implement', 'review', undefined).ok).toBe(true);
  });

  it('requires a reason for a move back', () => {
    const refused = checkMove(lanes, 'review', 'implement', undefined);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.code).toBe('reason-required');
    expect(checkMove(lanes, 'review', 'implement', '   ').ok).toBe(false);
    expect(checkMove(lanes, 'review', 'implement', 'CI found a regression').ok).toBe(true);
  });

  it('refuses a lane the project does not have, and a project with no lanes', () => {
    const unknown = checkMove(lanes, 'implement', 'nowhere', 'x');
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error.code).toBe('unknown-lane');
    const none = checkMove(null, 'implement', 'review', undefined);
    expect(none.ok).toBe(false);
    if (!none.ok) expect(none.error.code).toBe('no-lane-set');
  });
});

describe('cardMatchesQuery on every pr and activity filter', () => {
  const open = toServerQuery(NO_BOARD_FILTERS);
  const lanes = laneSetFor();
  const pr = (extra: Record<string, unknown>) => ({
    url: 'https://github.com/ferretry/ferretry/pull/1',
    number: 1,
    repo: 'ferretry/ferretry',
    state: 'open',
    draft: false,
    checks: 'passing',
    mergedAt: null,
    mergeSha: null,
    releasedIn: null,
    polledAt: '2026-08-01T10:00:00.000Z',
    ...extra,
  });
  const merged = { state: 'merged', mergedAt: '2026-08-01T10:00:00.000Z', mergeSha: 'a'.repeat(40) };
  const withPr = (extra: Record<string, unknown>) =>
    boardTask('F1', { links: { prs: [pr(extra)], branch: null, commits: [], docs: [] } });

  it('reads draft, open, red, merged and released off the card’s pull requests', () => {
    expect(taskMatchesQuery(withPr({ draft: true }), lanes, { ...open, pr: 'draft' })).toBe(true);
    expect(taskMatchesQuery(withPr({}), lanes, { ...open, pr: 'draft' })).toBe(false);
    expect(taskMatchesQuery(withPr({}), lanes, { ...open, pr: 'open' })).toBe(true);
    expect(taskMatchesQuery(withPr({ checks: 'failing' }), lanes, { ...open, pr: 'ci_red' })).toBe(true);
    expect(taskMatchesQuery(withPr(merged), lanes, { ...open, pr: 'merged' })).toBe(true);
    expect(taskMatchesQuery(withPr({}), lanes, { ...open, pr: 'released' })).toBe(false);
    const shipped = boardTask('F1', { shippedIn: { version: '1.0.0', tag: 'v1.0.0', at: '2026-08-01T10:00:00.000Z' } });
    expect(taskMatchesQuery(shipped, lanes, { ...open, pr: 'released' })).toBe(true);
  });

  it('reads blocked off the card', () => {
    const blocked = boardTask('F1', { blockedBy: [{ id: 'F2' }] });
    expect(taskMatchesQuery(blocked, lanes, { ...open, activity: 'blocked' })).toBe(true);
  });
});

describe('lane and date filters', () => {
  const at = (month: number, day: number, hour = 12) => new Date(2026, month - 1, day, hour);
  const NOW = at(10, 30).getTime();
  const range = (extra: Partial<typeof NO_DATE_RANGE>) => ({ ...NO_DATE_RANGE, ...extra });

  it('holds everything for an empty range and nothing without an instant for a set one', () => {
    expect(inDateRange(NO_DATE_RANGE, null, NOW)).toBe(true);
    expect(inDateRange(range({ preset: '7d' }), null, NOW)).toBe(false);
    expect(inDateRange(range({ preset: '7d' }), 'not a date', NOW)).toBe(false);
  });

  it('counts a preset back from now: today since local midnight, 7d and 30d as rolling windows', () => {
    const today = range({ preset: 'today' });
    expect(inDateRange(today, at(10, 30, 0).toISOString(), NOW)).toBe(true);
    expect(inDateRange(today, at(10, 29, 23).toISOString(), NOW)).toBe(false);
    expect(inDateRange(today, at(10, 30, 13).toISOString(), NOW)).toBe(false);
    expect(inDateRange(range({ preset: '7d' }), at(10, 24, 0).toISOString(), NOW)).toBe(true);
    expect(inDateRange(range({ preset: '7d' }), at(10, 22, 0).toISOString(), NOW)).toBe(false);
    expect(inDateRange(range({ preset: '30d' }), at(10, 5, 0).toISOString(), NOW)).toBe(true);
    expect(inDateRange(range({ preset: '30d' }), at(9, 20, 0).toISOString(), NOW)).toBe(false);
  });

  it('takes a custom range as whole local days, both ends included, either end open', () => {
    const custom = range({ from: '2026-10-10', to: '2026-10-12' });
    expect(inDateRange(custom, at(10, 9, 23).toISOString(), NOW)).toBe(false);
    expect(inDateRange(custom, at(10, 10, 0).toISOString(), NOW)).toBe(true);
    expect(inDateRange(custom, at(10, 12, 23).toISOString(), NOW)).toBe(true);
    expect(inDateRange(custom, at(10, 13, 0).toISOString(), NOW)).toBe(false);
    expect(inDateRange(range({ from: '2026-10-10' }), at(12, 1).toISOString(), NOW)).toBe(true);
    expect(inDateRange(range({ to: '2026-10-10' }), at(10, 11).toISOString(), NOW)).toBe(false);
    expect(inDateRange(range({ to: '2026-10-10' }), at(1, 1).toISOString(), NOW)).toBe(true);
  });

  it('finds a lane by id, or by its name in the card’s own project, whatever the case', () => {
    const laneSet = laneSetFor();
    expect(inLane('review', { laneId: 'review' }, laneSet)).toBe(true);
    expect(inLane('review/ci', { laneId: 'review' }, laneSet)).toBe(true);
    expect(inLane('Review/CI', { laneId: 'implement' }, laneSet)).toBe(false);
    expect(inLane('Review/CI', { laneId: 'review' }, null)).toBe(false);
    expect(inLane('review', { laneId: 'review' }, null)).toBe(true);
  });

  it('narrows the merged board by lane, created and touched, in the Archive as on the board', () => {
    const tasks = [
      boardTask('F1', {
        laneId: 'review',
        createdAt: at(10, 29).toISOString(),
        lastTouchedAt: at(10, 30, 9).toISOString(),
      }),
      boardTask('F2', { laneId: 'review', createdAt: at(8, 1).toISOString(), lastTouchedAt: at(8, 2).toISOString() }),
      boardTask('F3', { laneId: 'implement', createdAt: at(10, 29).toISOString(), lastTouchedAt: null }),
    ];
    const ids = (filters: Partial<BoardFilters>) =>
      mergeBoard([data(laptop, 'laptop', tasks)], { ...NO_BOARD_FILTERS, ...filters }, NOW).cards.map(c => c.task.id);
    expect(ids({ lane: 'Review/CI' })).toEqual(['F1', 'F2']);
    expect(ids({ created: range({ preset: '7d' }) })).toEqual(['F1', 'F3']);
    expect(ids({ touched: range({ preset: 'today' }) })).toEqual(['F1']);
    expect(ids({ touched: range({ from: '2026-08-02', to: '2026-08-02' }) })).toEqual(['F2']);
    expect(ids({ state: 'closed', lane: 'review', created: range({ preset: '30d' }) })).toEqual(['F1']);
  });
});
