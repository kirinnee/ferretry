/**
 * One project's tools are changed by one actor at a time: install, update, undo and removal all go through
 * `ToolsService.change`, which holds that project's lock. A caller that changes several tools at once (a bundle) does all of
 * it inside one change, and can put the project back exactly as it was. Slow work (fetching, building) is done BEFORE a
 * change; inside it there are only the compares, the writes and the switch.
 */
import type {
  ProjectToolsFile,
  SkillFile,
  ToolAddAnswer,
  ToolAddRequest,
  ToolHeldAnswer,
  ToolMovedAnswer,
  ToolPackage,
  ToolPin,
  ToolRemoveAnswer,
} from '../../contract/index.ts';
import type { KnownProject } from './ports.ts';

/** An update resolved before the change that applies it (`ToolUpdates.prepare`). Hand it on as it is. */
export interface PreparedUpdate {
  readonly tool: string;
  readonly pin: ToolPin;
}

/** A project's tools as they were. Plain data, safe to write down (no secret value is in it, only pointers). */
export interface ToolsSnapshot {
  /** The project's whole install file; `null`: it had none. */
  readonly project: ProjectToolsFile | null;
  /** By the names asked for: the stored package and its skill, or `null` when none was stored. */
  readonly packages: Readonly<
    Record<string, { readonly manifest: ToolPackage; readonly skill: readonly SkillFile[] } | null>
  >;
}

export interface AddOptions {
  /**
   * The names given are the only ones: a slot with none is left out of the install (never a made-up default name), and a
   * required one with none refuses the add. For a caller whose approval listed each name.
   */
  readonly exactSecrets?: true;
}

/** What a change may do. Each call writes on its own, one at a time; none may be used after the change has ended. */
export interface ToolsChange {
  add(request: Omit<ToolAddRequest, 'project'>, options?: AddOptions): Promise<ToolAddAnswer | ToolHeldAnswer>;
  update(step: PreparedUpdate): Promise<ToolMovedAnswer | ToolHeldAnswer>;
  undo(tool: string): Promise<ToolMovedAnswer | ToolHeldAnswer>;
  remove(tool: string, install: string): Promise<ToolRemoveAnswer | ToolHeldAnswer>;
  /** The project's install file as it is now, with the packages of `names` (name what the change will add or remove). */
  snapshot(names: readonly string[]): Promise<ToolsSnapshot>;
  /**
   * Puts the file (installs, pins and the undo step) and those packages back exactly. It writes with the authority of the
   * call it runs in, like every change: with no person's call (at boot) a write that loosens is HELD for the owner and
   * this throws, naming why. The project stays unchangeable until the owner has decided.
   */
  restore(snapshot: ToolsSnapshot): Promise<void>;
}

export type ChangeProject = <T>(project: string, work: (tx: ToolsChange) => Promise<T>) => Promise<T>;

/** The write halves of update and undo, which live with the rest of them in `ToolUpdates`. */
export interface ToolMoves {
  apply(project: KnownProject, step: PreparedUpdate): Promise<ToolMovedAnswer | ToolHeldAnswer>;
  back(project: KnownProject, tool: string): Promise<ToolMovedAnswer | ToolHeldAnswer>;
}
