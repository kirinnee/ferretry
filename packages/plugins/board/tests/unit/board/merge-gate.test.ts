import { describe, it } from 'bun:test';
import { type BoardProjectId, type Task, type LaneSet, type PrLink, PrLinkSchema } from '../../../contract/index.ts';
import should from 'should';
import { workBlock, workTask } from '../../support/work.ts';
import { BoardIndex } from '../../../daemon/lib/board/index.ts';
import { gateAfterReconcile, mergeGateOf } from '../../../daemon/lib/board/merge-gate.ts';
import { boardTask, lanes, MACHINE, NOW, PROJECT, withHistory } from './support.ts';

const PR = 'https://github.com/kirinnee/ferretry/pull/42';
const laneSets: ReadonlyMap<BoardProjectId, LaneSet> = new Map([[PROJECT as BoardProjectId, lanes()]]);

const prLink = (number: number, repo = 'kirinnee/ferretry'): PrLink =>
  PrLinkSchema.parse({
    url: `https://github.com/${repo}/pull/${String(number)}`,
    number,
    repo,
    state: 'open',
    draft: false,
    checks: 'passing',
    mergedAt: null,
    mergeSha: null,
    releasedIn: null,
    polledAt: NOW,
  });
const linking = (...prs: PrLink[]): Pick<Task, 'links'> => ({
  links: { prs, branch: null, commits: [], docs: [] },
});
const waitsOn = (id: string) => ({ dependsOn: [{ task: { id: id as Task['id'] }, until: 'shipped' as const }] });
const gate = (tasks: readonly Task[], unreadable: readonly string[] = []) =>
  mergeGateOf(PR, { index: new BoardIndex(tasks, MACHINE), laneSets, unreadable });

describe('mergeGateOf across repos', () => {
  const ZINC = 'https://github.com/AtomiCloud/zinc/pull/42';
  const ARGON = 'https://github.com/AtomiCloud/argon/pull/7';
  const orders = new Map([[PROJECT as string, ['atomicloud/zinc', 'atomicloud/argon']]]);
  const zinc = (extra: Partial<PrLink> = {}): PrLink => ({ ...prLink(42, 'AtomiCloud/zinc'), ...extra });
  const argon = (extra: Partial<PrLink> = {}): PrLink => ({ ...prLink(7, 'AtomiCloud/argon'), ...extra });
  const across = (url: string, tasks: readonly Task[], repoOrders: ReadonlyMap<string, readonly string[]> = orders) =>
    mergeGateOf(url, { index: new BoardIndex(tasks, MACHINE), laneSets, unreadable: [], repoOrders });
  const card = (...prs: PrLink[]) => [boardTask({ id: 'F20', ...linking(...prs) })];

  it('should make a later repo PR wait on the earlier repo PR while that one is open, naming it', () => {
    const answer = across(ARGON, card(zinc(), argon()));
    should(answer?.repoWaits).eql([{ card: { id: 'F20' }, pr: ARGON, first: ZINC }]);
    should(answer?.waits).eql([]);
  });

  it('should leave the earlier repo PR free to merge first', () => {
    should(across(ZINC, card(zinc(), argon()))?.repoWaits).eql([]);
  });

  it('should never wait on an earlier PR GitHub has not answered for, so a mistyped link cannot hold a PR forever', () => {
    const stuck = zinc({ state: 'unknown', polledAt: null });
    should(across(ARGON, card(stuck, argon()))?.repoWaits).eql([]);
    should(across(ARGON, card(zinc({ state: 'unknown' }), argon()))?.repoWaits).eql([]);
  });

  it('should not wait on an earlier PR that merged or was closed', () => {
    const merged = zinc({ state: 'merged', mergedAt: NOW, mergeSha: 'a'.repeat(40) });
    should(across(ARGON, card(merged, argon()))?.repoWaits).eql([]);
    should(across(ARGON, card(zinc({ state: 'closed' }), argon()))?.repoWaits).eql([]);
  });

  it('should never wait on a PR of the same repo, and not at all when the card has one PR', () => {
    should(across(ARGON, card(argon(), prLink(8, 'AtomiCloud/argon')))?.repoWaits).eql([]);
    should(across(ARGON, card(argon()))?.repoWaits).eql([]);
  });

  it('should tell repos the order does not name apart by name, so the answer is total', () => {
    const none = new Map<string, readonly string[]>();
    // argon < zinc by name, so zinc waits on argon and argon waits on nothing.
    should(across(ZINC, card(zinc(), argon()), none)?.repoWaits.length).equal(1);
    should(across(ARGON, card(zinc(), argon()), none)?.repoWaits).eql([]);
    // A gate asked with no orders at all reads the same way.
    should(
      mergeGateOf(ZINC, { index: new BoardIndex(card(zinc(), argon()), MACHINE), laneSets, unreadable: [] })?.repoWaits
        .length,
    ).equal(1);
  });

  it('should leave a dropped card out of it', () => {
    const dropped = [boardTask({ id: 'F20', dropped: { reason: 'gone', at: NOW }, ...linking(zinc(), argon()) })];
    should(across(ARGON, dropped)?.repoWaits).eql([]);
  });
});

describe('mergeGateOf', () => {
  it('should be free when no card links the PR', () => {
    should(gate([boardTask()])).eql({ pr: PR, unit: [], linking: [], waits: [], repoWaits: [], unreadable: [] });
  });

  it('should name the wait of a card linking the PR on a card not done yet', () => {
    // Arrange
    const tasks = [
      boardTask({ id: 'F18', laneId: 'implement' }),
      boardTask({ id: 'F20', ...linking(prLink(42)), ...waitsOn('F18') }),
    ];

    // Act
    const answer = gate(tasks);

    // Assert
    should(answer?.unit).eql([{ id: 'F20' }]);
    should(answer?.waits).eql([{ card: { id: 'F20' }, on: { id: 'F18' }, until: 'shipped' }]);
  });

  it.each([
    {
      name: 'a make task shown as Built with its build recorded',
      block: { stage: 'built', milestones: { builtAt: NOW } },
      waits: 0,
    },
    {
      name: 'a make task at the built stage with no milestone (the stage says it was built)',
      block: { stage: 'built' },
      waits: 0,
    },
    { name: 'a make task at the done stage with no milestone', block: { stage: 'done' }, waits: 0 },
    { name: 'a make task still working', block: { stage: 'work' }, waits: 1 },
    { name: 'a find-out that is done', block: { kind: 'find-out', stage: 'done' }, waits: 0 },
    { name: 'a find-out still working', block: { kind: 'find-out', stage: 'work' }, waits: 1 },
  ] as const)('should read the wait on $name from its Work facts', ({ block, waits }) => {
    const tasks = [workTask(block, { id: 'F18' }), boardTask({ id: 'F20', ...linking(prLink(42)), ...waitsOn('F18') })];
    should(gate(tasks)?.waits.length).equal(waits);
  });

  it('should match the PR whatever the case of its repository', () => {
    const tasks = [
      boardTask({ id: 'F18' }),
      boardTask({ id: 'F20', ...linking(prLink(42, 'KirinNee/Ferretry')), ...waitsOn('F18') }),
    ];
    should(gate(tasks)?.waits.length).equal(1);
  });

  it('should be free once the blocker ships', () => {
    const tasks = [
      boardTask({ id: 'F18', laneId: 'merged' }),
      boardTask({ id: 'F20', ...linking(prLink(42)), ...waitsOn('F18') }),
    ];
    should(gate(tasks)?.waits).eql([]);
  });

  it("should count a helper's wait: a sub-card with no PR ships in its lead's PR", () => {
    // Arrange
    const tasks = [
      boardTask({ id: 'F9' }),
      boardTask({ id: 'F1', ...linking(prLink(42)) }),
      boardTask({ id: 'F5', parent: { id: 'F1' }, ...waitsOn('F9') }),
      boardTask({ id: 'F6', parent: { id: 'F1' }, ...linking(prLink(43)), ...waitsOn('F9') }),
    ];

    // Act
    const answer = gate(tasks);

    // Assert — F6 ships in its own PR, so its wait is not this PR's.
    should(answer?.unit).eql([{ id: 'F1' }, { id: 'F5' }]);
    should(answer?.waits).eql([{ card: { id: 'F5' }, on: { id: 'F9' }, until: 'shipped' }]);
  });

  it('should never hold a PR on a card that ships in the same merge', () => {
    // Arrange — two tasks linking one PR, one waiting on the other (the link arrived after the claim queued it).
    const tasks = [
      boardTask({ id: 'F1', ...linking(prLink(42)) }),
      boardTask({ id: 'F2', ...linking(prLink(42), prLink(7)), ...waitsOn('F1') }),
      boardTask({ id: 'F3', parent: { id: 'F1' }, ...waitsOn('F1') }),
    ];

    // Act
    const answer = gate(tasks);

    // Assert
    should(answer?.waits).eql([]);
  });

  it('should list as linking only the OPEN tasks that link the PR: a closed child rides the unit and is not one', () => {
    const tasks = [
      boardTask({ id: 'F1', ...linking(prLink(42)) }),
      boardTask({ id: 'F2', parent: { id: 'F1' }, laneId: 'closed', ...linking(prLink(42)) }),
      boardTask({ id: 'F3', parent: { id: 'F1' } }),
    ];

    const answer = gate(tasks);

    should(answer?.unit).eql([{ id: 'F1' }, { id: 'F2' }, { id: 'F3' }]);
    should(answer?.linking).eql([{ id: 'F1' }]);
  });

  it('should keep a finished card in the unit, and leave a dropped one out', () => {
    // Arrange — a sub-card closes itself when its ferret finishes, while its lead's PR is still open.
    const tasks = [
      boardTask({ id: 'F18' }),
      boardTask({ id: 'F1', ...linking(prLink(42)) }),
      boardTask({ id: 'F2', parent: { id: 'F1' }, laneId: 'closed', ...waitsOn('F18') }),
      boardTask({ id: 'F21', dropped: { reason: 'gone', at: NOW }, ...linking(prLink(42)), ...waitsOn('F18') }),
    ];

    // Act
    const answer = gate(tasks);

    // Assert
    should(answer?.unit).eql([{ id: 'F1' }, { id: 'F2' }]);
    should(answer?.waits).eql([{ card: { id: 'F2' }, on: { id: 'F18' }, until: 'shipped' }]);
  });

  it("should hold every child PR on an umbrella lead's wait: the lead's area merges in them", () => {
    const tasks = [
      boardTask({ id: 'F18' }),
      boardTask({ id: 'F1', ...waitsOn('F18') }),
      boardTask({ id: 'F2', parent: { id: 'F1' }, ...linking(prLink(42)) }),
    ];
    should(gate(tasks)?.waits).eql([{ card: { id: 'F1' }, on: { id: 'F18' }, until: 'shipped' }]);
  });

  it('should keep the wait on a card of another machine that shares an id with a card in the unit', () => {
    // Arrange
    const tasks = [
      boardTask({
        id: 'F1',
        ...linking(prLink(42)),
        dependsOn: [{ task: { id: 'F1', machineId: 'machine-2' }, until: 'released' }],
      }),
    ];

    // Act
    const answer = gate(tasks);

    // Assert
    should(answer?.waits).eql([{ card: { id: 'F1' }, on: { id: 'F1', machineId: 'machine-2' }, until: 'released' }]);
  });

  for (const order of ['F1 first', 'F2 first'] as const) {
    it(`should count a helper of a card that shares its unit through another PR (${order})`, () => {
      // Arrange — F1 links 42; F2 links 42 and 43 (one unit); F3 is F2's PR-free helper, waiting on F9.
      const f1 = boardTask({ id: 'F1', ...linking(prLink(42)) });
      const f2 = boardTask({ id: 'F2', ...linking(prLink(42), prLink(43)) });
      const rest = [
        boardTask({ id: 'F9', laneId: 'implement' }),
        boardTask({ id: 'F3', parent: { id: 'F2' }, ...waitsOn('F9') }),
      ];
      const tasks = order === 'F1 first' ? [f1, f2, ...rest] : [f2, f1, ...rest];

      // Act
      const answer = mergeGateOf('https://github.com/kirinnee/ferretry/pull/43', {
        index: new BoardIndex(tasks, MACHINE),
        laneSets,
        unreadable: [],
      });

      // Assert
      should(answer?.waits).eql([{ card: { id: 'F3' }, on: { id: 'F9' }, until: 'shipped' }]);
    });
  }

  describe('the live clash order', () => {
    const at = (minute: number): string => `2026-10-30T10:${String(minute).padStart(2, '0')}:00.000Z`;
    /** A task claiming each path at its minute, in that order. */
    const claiming = (id: string, claims: readonly (readonly [string, number])[], rest: Partial<Task> = {}) =>
      boardTask({
        id: id as Task['id'],
        files: claims.map(([path]) => path),
        history: [
          {
            seq: 1,
            at: at(0),
            actor: { kind: 'ferret', name: 'lead', ferret: 'lead' },
            type: 'created',
            laneId: 'todo',
          },
          ...claims.map(([path, minute], n) => ({
            seq: n + 2,
            at: at(minute),
            actor: { kind: 'ferret' as const, name: 'lead', ferret: 'lead' },
            type: 'file-claimed' as const,
            path,
          })),
        ],
        ...rest,
      });
    const gateFor = (number: number, tasks: readonly Task[]) =>
      mergeGateOf(`https://github.com/kirinnee/ferretry/pull/${String(number)}`, {
        index: new BoardIndex(tasks, MACHINE),
        laneSets,
        unreadable: [],
      });

    it("should hold nothing for a unit the task's owner overrode the wait on, as for one it took out of its queue", () => {
      // Arrange — F3 claimed x.ts after F2, and the owner overrode its wait on F2 on purpose
      const tasks = [
        claiming('F2', [['x.ts', 1]], linking(prLink(42))),
        claiming('F3', [['x.ts', 2]], {
          ...linking(prLink(43)),
          dependsOn: [{ task: { id: 'F2' }, until: 'shipped', override: { by: 'owner', reason: 'go', at: at(3) } }],
        }),
      ];

      // Act / Assert
      should(gateFor(43, tasks)?.waits).eql([]);
      should(gateFor(43, [tasks[0] as Task, { ...(tasks[1] as Task), dependsOn: [] }])?.waits).eql([
        { card: { id: 'F3' }, on: { id: 'F2' }, until: 'shipped' },
      ]);
    });

    it('should hold the clash when the owner overrode a NON-ship wait (a sign-off is not a file-clash waiver)', () => {
      // Arrange — the same clash, the override sits on a legal-review wait
      const tasks = [
        claiming('F2', [['x.ts', 1]], linking(prLink(42))),
        claiming('F3', [['x.ts', 2]], {
          ...linking(prLink(43)),
          dependsOn: [
            { task: { id: 'F2' }, until: 'legal-review', override: { by: 'owner', reason: 'fine', at: at(3) } },
          ],
        }),
      ];

      // Act / Assert
      should(gateFor(43, tasks)?.waits).eql([{ card: { id: 'F3' }, on: { id: 'F2' }, until: 'shipped' }]);
    });

    it('should queue siblings that claimed before either had a PR, in claim order', () => {
      // Arrange — F2 and F3 sat under PR-free F1 when they claimed x.ts (F2 first); each opened its own PR later.
      const tasks = [
        boardTask({ id: 'F1' }),
        claiming('F2', [['x.ts', 1]], { parent: { id: 'F1' }, ...linking(prLink(42)) }),
        claiming('F3', [['x.ts', 2]], { parent: { id: 'F1' }, ...linking(prLink(43)) }),
      ];

      // Act / Assert
      should(gateFor(43, tasks)?.waits).eql([{ card: { id: 'F3' }, on: { id: 'F2' }, until: 'shipped' }]);
      should(gateFor(42, tasks)?.waits).eql([]);
    });

    it("should never hold two PRs on each other through an umbrella lead's claims", () => {
      // Arrange — PR-free F1 claimed x.ts first; its child F2 (PR 42) claimed z.ts last; F3 (PR 43) claimed z.ts, then x.ts.
      const tasks = [
        claiming('F1', [['x.ts', 1]], { laneId: 'implement' }),
        claiming('F2', [['z.ts', 4]], { parent: { id: 'F1' }, ...linking(prLink(42)) }),
        claiming(
          'F3',
          [
            ['z.ts', 2],
            ['x.ts', 3],
          ],
          linking(prLink(43)),
        ),
      ];

      // Act
      const forty2 = gateFor(42, tasks)?.waits ?? [];
      const forty3 = gateFor(43, tasks)?.waits ?? [];

      // Assert — exactly one of them waits, on the other.
      should(forty2).eql([]);
      should(forty3).eql([{ card: { id: 'F3' }, on: { id: 'F2' }, until: 'shipped' }]);
    });

    it("should not weigh the daemon's stale claim-time dependency", () => {
      // Arrange — F3 was queued behind F1 when it claimed, but F1 no longer claims anything that clashes.
      const f3 = claiming('F3', [['x.ts', 2]], { ...linking(prLink(43)), ...waitsOn('F1') });
      const stale = withHistory(f3, [
        ...f3.history,
        {
          seq: 3,
          at: at(2),
          actor: { kind: 'daemon' as const },
          type: 'depended' as const,
          task: { id: 'F1' as Task['id'] },
          until: 'shipped' as const,
        },
      ]);

      // Act / Assert
      should(gateFor(43, [boardTask({ id: 'F1', laneId: 'implement' }), stale])?.waits).eql([]);
    });

    it('should let a lead waive a wait by removing it on purpose', () => {
      // Arrange
      const f3 = claiming('F3', [['x.ts', 2]], linking(prLink(43)));
      const waiving = withHistory(f3, [
        ...f3.history,
        {
          seq: 3,
          at: at(3),
          actor: { kind: 'ferret' as const, name: 'lead', ferret: 'lead' },
          type: 'undepended' as const,
          task: { id: 'F2' as Task['id'] },
          reason: 'F3 goes first',
        },
      ]);

      // Act / Assert
      should(gateFor(43, [claiming('F2', [['x.ts', 1]], linking(prLink(42))), waiving])?.waits).eql([]);
    });

    it('should keep an older claim old when the same path is claimed again in another spelling', () => {
      // Arrange — F1 claimed x.ts first, then also ./x.ts after F2 claimed x.ts.
      const tasks = [
        claiming(
          'F1',
          [
            ['x.ts', 1],
            ['./x.ts', 3],
          ],
          linking(prLink(42)),
        ),
        claiming('F2', [['x.ts', 2]], linking(prLink(43))),
      ];

      // Act / Assert
      should(gateFor(42, tasks)?.waits).eql([]);
      should(gateFor(43, tasks)?.waits).eql([{ card: { id: 'F2' }, on: { id: 'F1' }, until: 'shipped' }]);
    });

    it('should never circle three PRs through an umbrella and a tied claim', () => {
      // Arrange — PR-free F9 claimed at minute 1; its children F1 (PR 42) at 3 and F3 (PR 43) at 2; F2 (PR 44) at 1.
      const tasks = [
        claiming('F9', [['x.ts', 1]], { laneId: 'implement' }),
        claiming('F1', [['x.ts', 3]], { parent: { id: 'F9' }, ...linking(prLink(42)) }),
        claiming('F3', [['x.ts', 2]], { parent: { id: 'F9' }, ...linking(prLink(43)) }),
        claiming('F2', [['x.ts', 1]], linking(prLink(44))),
      ];

      // Act
      const waiting = [42, 43, 44].filter(number => (gateFor(number, tasks)?.waits.length ?? 0) > 0);

      // Assert — the earliest of them is free, so the queue always moves.
      should(waiting.length).be.below(3);
      should(gateFor(44, tasks)?.waits).eql([]);
    });

    for (const child of ['dropped', 'shipped'] as const) {
      it(`should hold a PR on an umbrella lead whose only child unit was ${child}`, () => {
        // Arrange — PR-free F1 claimed x.ts first; its only child F2 has a PR but was dropped, or already shipped.
        const f2 =
          child === 'dropped'
            ? boardTask({
                id: 'F2',
                parent: { id: 'F1' },
                dropped: { reason: 'gone', at: NOW },
                ...linking(prLink(42)),
              })
            : boardTask({ id: 'F2', parent: { id: 'F1' }, laneId: 'merged', ...linking(prLink(42)) });
        const tasks = [
          claiming('F1', [['x.ts', 1]], { laneId: 'implement' }),
          f2,
          claiming('F3', [['x.ts', 2]], linking(prLink(43))),
        ];

        // Act / Assert
        should(gateFor(43, tasks)?.waits).eql([{ card: { id: 'F3' }, on: { id: 'F1' }, until: 'shipped' }]);
      });
    }

    it("should keep an umbrella lead's claim on a live grandchild's PR when the child between them was dropped", () => {
      // Arrange — F9 (PR 43) claimed x.ts first; PR-free F1 claimed it next; F2 under F1 was dropped; F3 under F2 ships PR 42.
      const tasks = [
        claiming('F9', [['x.ts', 1]], linking(prLink(43))),
        claiming('F1', [['x.ts', 2]], { laneId: 'implement' }),
        boardTask({ id: 'F2', parent: { id: 'F1' }, dropped: { reason: 'gone', at: NOW } }),
        claiming('F3', [['z.ts', 3]], { parent: { id: 'F2' }, ...linking(prLink(42)) }),
      ];

      // Act / Assert
      should(gateFor(42, tasks)?.waits).eql([{ card: { id: 'F1' }, on: { id: 'F9' }, until: 'shipped' }]);
    });

    it.each(['failed', 'dropped', 'superseded'] as const)(
      'should not hold a PR on a Work task that ended unbuilt (%s), while a dependent of it still waits',
      stage => {
        // Arrange — F2 (PR 42) claimed x.ts first and will never ship; F3 (PR 43) claimed it next.
        const ended = claiming('F2', [['x.ts', 1]], { work: workBlock({ stage }), ...linking(prLink(42)) });
        const tasks = [ended, claiming('F3', [['x.ts', 2]], linking(prLink(43)))];

        // Act / Assert
        should(gateFor(43, tasks)?.waits).eql([]);
        // what DEPENDS on the ended task is unchanged: it waits for work that never ships
        const dependent = boardTask({ id: 'F4', ...linking(prLink(44)), ...waitsOn('F2') });
        should(gateFor(44, [ended, dependent])?.waits).eql([
          { card: { id: 'F4' }, on: { id: 'F2' }, until: 'shipped' },
        ]);
      },
    );

    it('should still hold a PR on a Work task that is still working', () => {
      for (const stage of ['work'] as const) {
        const tasks = [
          claiming('F2', [['x.ts', 1]], { work: workBlock({ stage }), ...linking(prLink(42)) }),
          claiming('F3', [['x.ts', 2]], linking(prLink(43))),
        ];
        should(gateFor(43, tasks)?.waits).eql([{ card: { id: 'F3' }, on: { id: 'F2' }, until: 'shipped' }]);
      }
    });

    it('should not hold a PR on a unit that already shipped', () => {
      const tasks = [
        claiming('F2', [['x.ts', 1]], { laneId: 'merged', ...linking(prLink(42)) }),
        claiming('F3', [['x.ts', 2]], linking(prLink(43))),
      ];
      should(gateFor(43, tasks)?.waits).eql([]);
    });
  });

  it('should name the cards it could not read', () => {
    should(gate([], ['F7'])?.unreadable).eql(['F7']);
  });

  it('should answer null for something that is not a PR URL', () => {
    should(mergeGateOf('F12', { index: new BoardIndex([], MACHINE), laneSets, unreadable: [] })).be.null();
  });
});

describe('gateAfterReconcile', () => {
  const index = new BoardIndex([], MACHINE);
  const answered = (unit: readonly string[]) => ({
    answer: {
      pr: PR,
      unit: unit.map(id => ({ id })),
      waits: [],
      repoWaits: [],
      unreadable: [],
    } as unknown as NonNullable<ReturnType<typeof gate>>,
    index,
  });

  it('should reconcile every task of the unit, then answer from a second read', async () => {
    const calls: string[] = [];
    const reads = [answered(['F1', 'F2']), answered(['F1', 'F2', 'F3'])];
    const read = async () => {
      calls.push('read');
      return reads.shift() ?? answered([]);
    };

    const got = await gateAfterReconcile(read, {
      reconcile: async (id, on) => {
        calls.push(id);
        should(on).equal(index);
      },
    });

    should(calls).eql(['read', 'F1', 'F2', 'read']);
    should(got.unit.map(task => task.id)).eql(['F1', 'F2', 'F3']);
  });

  it('should answer from one read when no stack keeper is wired', async () => {
    let reads = 0;
    const got = await gateAfterReconcile(async () => {
      reads += 1;
      return answered(['F1']);
    }, undefined);

    should(reads).equal(1);
    should(got.unit.map(task => task.id)).eql(['F1']);
  });

  it('should answer from one read when the PR ships no task', async () => {
    let reads = 0;
    let reconciled = 0;
    await gateAfterReconcile(
      async () => {
        reads += 1;
        return answered([]);
      },
      {
        reconcile: async () => {
          reconciled += 1;
        },
      },
    );

    should([reads, reconciled]).eql([1, 0]);
  });
});
