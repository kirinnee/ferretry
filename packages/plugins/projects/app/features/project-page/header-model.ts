import type { ProjectInfo } from '../../../contract/index.ts';
import { relativeTime } from '../../lib/folders.ts';
import { projectLine } from '../../lib/project-line.ts';

/** `github-adelphi` -> `@adelphi`: the login a git account id carries. An id with no provider prefix is shown as it is. */
export const accountHandle = (id: string): string => {
  const at = id.indexOf('-');
  return at === -1 || at === id.length - 1 ? `@${id}` : `@${id.slice(at + 1)}`;
};

/** The facts under the project's name. */
export interface HeaderFacts {
  /** The accounts it uses, default first (the registry's order); empty when none is linked. */
  readonly accounts: readonly string[];
  /** The repositories (or the folder's last names), as the list names them. */
  readonly repos: string;
  /** How old the project's last sign of life is: "active 3h ago", else "created 2d ago". */
  readonly age: string;
}

export const headerFacts = (project: ProjectInfo, now: number): HeaderFacts => ({
  accounts: (project.accounts ?? []).map(accountHandle),
  repos: projectLine(project),
  age:
    project.lastActivity === undefined
      ? `created ${relativeTime(project.createdAt, now)}`
      : `active ${relativeTime(project.lastActivity, now)}`,
});
