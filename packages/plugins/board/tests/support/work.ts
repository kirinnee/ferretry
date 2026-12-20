import { type Task, type WorkBlock } from '../../contract/index.ts';
import {
  actorOf,
  type BoardCaller,
  BoardService,
  type BoardServiceDependencies,
  type HelperDirectory,
  requireValidTask,
} from '../../daemon/lib/board/index.ts';
import { ProveService } from '../../daemon/lib/work/prove-service.ts';
import { WorkService } from '../../daemon/lib/work/stage-service.ts';
import { boardTask, type FakeLanes, MemoryBoardStore, world } from './board.ts';

/** A stored `work` block: a make task at `work`, no extras. */
export const workBlock = (overrides: Partial<WorkBlock> = {}): WorkBlock => ({
  kind: 'make',
  stage: 'work',
  ...overrides,
});

/** A task carrying a `work` block. */
export const workTask = (work: Partial<WorkBlock> = {}, overrides: Partial<Task> = {}): Task =>
  boardTask({ work: workBlock(work), ...overrides });

export const TOPIC = { ferret: 'lead', id: 'A7' } as const;

/** The Work service over the board's in-memory world: the tasks it holds, who is a helper, and the service it writes through. */
export const workWorld = (
  tasks: readonly Task[] = [],
  options: {
    readonly helpers?: HelperDirectory;
    readonly lanes?: FakeLanes;
    readonly moving?: BoardServiceDependencies['moving'];
    /** The archived boards (name of an archived project's board, else `undefined`): the board and Work both ask it. */
    readonly archived?: BoardServiceDependencies['archived'];
  } = {},
) => {
  const store = new MemoryBoardStore(tasks);
  const ports = world({ store, ...(options.lanes === undefined ? {} : { lanes: options.lanes }) });
  const board = new BoardService({
    ...ports,
    ...(options.helpers === undefined ? {} : { helpers: options.helpers }),
    ...(options.moving === undefined ? {} : { moving: options.moving }),
    ...(options.archived === undefined ? {} : { archived: options.archived }),
  });
  const workPorts = {
    store,
    lanes: ports.lanes,
    clock: ports.clock,
    names: ports.names,
    machineId: ports.machineId,
    ...(options.helpers === undefined ? {} : { helpers: options.helpers }),
    serial: ports.serial,
    ...(options.archived === undefined ? {} : { archived: options.archived }),
    valid: requireValidTask,
    actorOf: (caller: BoardCaller) => actorOf(caller, ports.names),
  };
  const work = new WorkService(workPorts, board);
  const prove = new ProveService(workPorts, board);
  return { store, ports, board, work, prove };
};
