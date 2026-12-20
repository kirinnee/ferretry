/**
 * One project's tools are changed by one actor at a time, all or nothing: install, update, undo and removal go through
 * `ToolsService.change`, which holds that project's lock and writes the project's one tools file once, at the end. A caller
 * that changes several tools at once (a bundle) does all of it in one change: a failure or a crash before the write leaves
 * the old tools, after it the new, and nothing is ever restored. Slow work (fetching, building) is done BEFORE a change.
 */
import type {
  ToolAddAnswer,
  ToolAddRequest,
  ToolApproval,
  ToolHeldAnswer,
  ToolInstall,
  ToolInstallApproval,
  ToolInstalls,
  ToolMovedAnswer,
  ToolPin,
  ToolRemoveAnswer,
} from '../../contract/index.ts';
import type { KnownProject } from './ports.ts';

/** An update resolved before the change that applies it (`ToolUpdates.prepare`). Hand it on as it is. */
export interface PreparedUpdate {
  readonly tool: string;
  readonly pin: ToolPin;
  /** What a person or an ask approved; when given, the change refuses a tool that is no longer as they saw it. */
  readonly approval?: ToolApproval;
}

export interface AddOptions {
  /** Bundle label: replace only after this draft removed all its installs, with no other holder. */
  readonly replace?: string;
  /** The first-install ask pins the package and skill; checked under the tool lock before writing. */
  readonly approve?: ToolInstallApproval;
  /**
   * The names given are the only ones: a slot with none is left out of the install (never a made-up default name), and a
   * required one with none refuses the add. For a caller whose approval listed each name.
   */
  readonly exactSecrets?: true;
  readonly registry?: ToolInstall['registry'];
  /**
   * Put an install back as it was read before (a caller undoing its own removal): its sign-in state and dates, not new
   * ones. The write is still the caller's, held by the same rules.
   */
  readonly keep?: Pick<ToolInstall, 'signIn' | 'addedAt' | 'signedInAt' | 'registry'>;
}

/**
 * What a change may do. Each call works on the change's one copy of the project's tools file and sees the calls before it;
 * nothing is written until the change ends. None may be used after that.
 */
export interface ToolsChange {
  add(request: Omit<ToolAddRequest, 'project'>, options?: AddOptions): Promise<ToolAddAnswer>;
  update(step: PreparedUpdate): Promise<ToolMovedAnswer>;
  undo(tool: string): Promise<ToolMovedAnswer>;
  remove(tool: string, install: string): Promise<ToolRemoveAnswer>;
  /** Choose or clear a default on the same staged file. */
  use(tool: string, install: string | undefined): Promise<void>;
}

/** `ToolsService.change`: `work`'s answer, or — when the one write is held for the owner — that instead. */
export type ChangeProject = <T>(project: string, work: (tx: ToolsChange) => Promise<T>) => Promise<T | ToolHeldAnswer>;

/** A tool's entry after an update or an undo, and what to do once the file that holds it is written. */
export interface Moved {
  readonly entry: ToolInstalls;
  readonly answer: ToolMovedAnswer;
  readonly written?: () => void;
}

/** The two moves, which live with the rest of update in `ToolUpdates`. Neither writes. */
export interface ToolMoves {
  apply(project: KnownProject, entry: ToolInstalls, step: PreparedUpdate): Promise<Moved>;
  back(project: KnownProject, tool: string, entry: ToolInstalls): Promise<Moved>;
}
