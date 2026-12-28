import type { BoardProjectId, BoardSwitch } from '../../../contract/index.ts';
import type { ProjectInfo, RegisterProjectRequest } from '@ferretry/plugin-projects/contract';

/** Since when a project's board is on without anybody switching it. Never rejects. */
export interface DefaultOnMoment {
  since(): Promise<string>;
}

/** The owner's switch per project: what the owner chose, or nothing (`board-switch.ts` says what that means). A damaged document is refused. */
export interface BoardSwitchStore {
  /** `null` when nobody has switched this board. */
  read(projectId: BoardProjectId): Promise<BoardSwitch | null>;
  /** Records the owner's switch, `at` the instant it was thrown, and answers what is stored. */
  set(projectId: BoardProjectId, on: boolean, at: string): Promise<BoardSwitch>;
}

/** The registered projects (Projects, when it is on; none when it is off, so only the Unfiled board exists). */
export interface ProjectRegistry {
  projects(): Promise<readonly ProjectInfo[]>;
  /** The order the project's repos merge in (saved first, then found); empty for an id Projects does not know. */
  repoOrder(projectId: string): Promise<readonly string[]>;
}

/** Registers a folder, or answers with the project already registered for its path or its repository. Rejects when it cannot. */
export interface ProjectRegistrar {
  register(request: RegisterProjectRequest): Promise<ProjectInfo>;
}
