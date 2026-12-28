/**
 * WHETHER A PROJECT USES THE BOARD (`docs/board.md` § A project's board is on unless you turn it off). The owner's decision
 * (2026-12-27): "can you turn on board by default?". So a project's board is ON unless the owner switched it off. While a
 * board is off a start makes no task and the turn-end check is silent; a task a ferret holds anyway (the owner asked, or its
 * lead handed it one) works as it always did.
 *
 * - **No switch stored means on**, for a project. Unfiled (work outside any project) is off until the owner switches it on.
 * - **What the owner stored wins**, on and off. A switch that cannot be read is refused, and whoever asks counts that as off.
 * - **Only the owner switches it.** The route refuses a ferret; this service only records what it is told.
 * - **Work from before is not told off** ({@link BoardSwitchService.remindsOf}): a board that is on only by default reminds
 *   nobody of work that began before the default did.
 *
 * Pure except {@link BoardSwitchService}, which reads and writes through its store.
 */
import { type BoardProjectId, type BoardSwitch, UNFILED_PROJECT_ID } from '../../../contract/index.ts';
import type { BoardSwitchStore, DefaultOnMoment } from './ports.ts';
import { type ArchivedBoards, refuseArchived } from '../board/archived.ts';

/** Whether a board is on, as the turn-end check and a start ask it. */
export interface BoardSwitchReader {
  isOn(projectId: BoardProjectId): Promise<boolean>;
  takesStarts(projectId: BoardProjectId): Promise<boolean>;
}

/** One board's switch as the wire reads it; nobody switched it: on for a project, off for Unfiled. Pure. */
export function switchOf(stored: BoardSwitch | null, projectId: BoardProjectId): BoardSwitch {
  return stored ?? { projectId, on: projectId !== UNFILED_PROJECT_ID, setBy: 'default', setAt: null };
}

/** Whether any of these moments (when a ferret was started, when its task was made) is at or after `since`. One that cannot be read is not. */
const beganSince = (began: readonly (string | undefined)[], since: string): boolean =>
  began.some(at => at !== undefined && Date.parse(at) >= Date.parse(since));

export class BoardSwitchService implements BoardSwitchReader {
  constructor(
    private readonly store: BoardSwitchStore,
    private readonly clock: { now(): string },
    private readonly archived?: ArchivedBoards,
    private readonly defaultOn?: DefaultOnMoment,
  ) {}

  async read(projectId: BoardProjectId): Promise<BoardSwitch> {
    return switchOf(await this.store.read(projectId), projectId);
  }

  async isOn(projectId: BoardProjectId): Promise<boolean> {
    return (await this.read(projectId)).on;
  }

  /** Whether a start makes its own task here: the board is on, and its project is not archived (an archived one refuses every new task). */
  async takesStarts(projectId: BoardProjectId): Promise<boolean> {
    return (await this.isOn(projectId)) && (await this.archived?.(projectId)) === undefined;
  }

  /**
   * Whether the checks at the end of a turn may speak of work on this board. The owner switched it on: always. It is on by default: only
   * of work that began since that default (`began`: when the ferret was started, when its task was made), and never on an archived
   * project's board, which takes no task.
   */
  async remindsOf(projectId: BoardProjectId, began: readonly (string | undefined)[]): Promise<boolean> {
    const state = await this.read(projectId);
    if (!state.on || state.setBy === 'owner') return state.on;
    if ((await this.archived?.(projectId)) !== undefined) return false;
    return this.defaultOn === undefined || beganSince(began, await this.defaultOn.since());
  }

  /** The owner's switch. The caller has already refused anybody else. */
  async set(projectId: BoardProjectId, on: boolean): Promise<BoardSwitch> {
    await refuseArchived(this.archived, projectId);
    return await this.store.set(projectId, on, this.clock.now());
  }
}
