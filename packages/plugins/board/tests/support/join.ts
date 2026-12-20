/** Full, schema-checked snapshots used by W4's unit and SQLite/CLI probes. */
import { CardSchema, workSpecOf, type Task, type WorkBlock } from '../../contract/index.ts';
import { BoardIndex } from '../../daemon/lib/board/graph.ts';
import type { JoinBoard, JoinTrains } from '../../daemon/lib/work/join.ts';
import { WorkJoinRead } from '../../daemon/lib/work/join-read.ts';
import { UNIT_READ_STAGES } from '../../daemon/lib/work/units.ts';
import { MACHINE, PROJECT, oldQuickLanes } from './board.ts';
import { workTask } from './work.ts';

export const JOIN_AT = '2026-12-20T10:00:00.000Z';
export const joinTask = (id: string, work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task =>
  CardSchema.parse(
    workTask(
      {
        triage: {
          kind: 'make',
          size: 'small',
          clarity: {
            answers: {
              doneCheckable: true,
              placeKnown: true,
              approachKnown: true,
              inputsReachable: true,
              noBlockingUnknowns: true,
              easyToUndo: true,
            },
            goalUnclear: false,
          },
          assumptions: [],
          discovery: null,
          risk: { level: 'low', tags: [] },
          emergency: false,
        },
        spec: workSpecOf({
          version: 1,
          markdown: '## Goal\nThe shaped goal\n',
          approved: { via: 'owner', by: 'owner', at: JOIN_AT },
        }),
        ...work,
      },
      { id, files: ['src/a.ts'], ...over },
    ),
  );

export const joinGreen = (id: string, over: Partial<Task> = {}): Task =>
  joinTask(
    id,
    {},
    {
      links: {
        branch: null,
        commits: [],
        docs: [],
        prs: [
          {
            url: `https://github.com/example/work/pull/${id.slice(1)}`,
            repo: 'example/work',
            number: Number(id.slice(1)),
            state: 'open',
            draft: false,
            checks: 'passing',
            checksRevision: 'b'.repeat(40),
            polledAt: JOIN_AT,
            mergedAt: null,
            mergeSha: null,
            releasedIn: null,
          },
        ],
      },
      ...over,
    },
  );
export const joinBoard = (tasks: readonly Task[], over: Partial<JoinBoard> = {}): JoinBoard => ({
  index: new BoardIndex(tasks, MACHINE),
  laneSets: new Map([[PROJECT, oldQuickLanes()]]),
  repoOrders: new Map(),
  unitIds: new Set(
    tasks
      .filter(task => task.dropped === null && task.work !== undefined && UNIT_READ_STAGES.includes(task.work.stage))
      .map(task => task.id),
  ),
  unreadable: [],
  ...over,
});
export const noJoinTrains: JoinTrains = async () => ({ unreadable: [], positions: new Map() });
export const joinReader = (tasks: readonly Task[], trains: JoinTrains = noJoinTrains) =>
  new WorkJoinRead({
    board: async () => joinBoard(tasks),
    running: async () => new Set(),
    roles: async () => [],
    now: () => JOIN_AT,
    standing: async () => 'owner',
    trains,
  });
