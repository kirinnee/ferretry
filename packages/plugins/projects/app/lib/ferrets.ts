import { z } from 'zod';
import type { ProjectsClient } from './client.ts';
import { FerretTitleSourceSchema, ferretTask, ferretTitles } from '@ferretry/core-ferrets/contract';
import { type HoldingProject, projectHoldingFolder } from '../../contract/index.ts';

/**
 * WHAT THIS HALF READS OF FERRETS. Projects needs nothing from Ferrets (§2.3), so this is not a dependency: the project
 * page shows the ferrets working in a project and reads only these fields of the list. A daemon with Ferrets off answers
 * a refusal the page states, and the rest still draws. (Today's `GET /v1/sessions` is this route after the §1.4 rename.)
 * Starting a ferret is Ferrets' New ferret page alone: the project page links there (`start-href.ts`).

 */
const FERRETS_LIST_ROUTE = 'GET /v1/ferrets';

const FERRET_STATES = ['starting', 'working', 'idle', 'stopped'] as const;

const FerretRowSchema = z.looseObject({
  id: z.string().min(1),
  name: z.string(),
  harness: z.string(),
  /** Absent for a ferret on a linked machine: it is in no project here. */
  folder: z.string().optional(),
  state: z.enum(FERRET_STATES),
  stateAt: z.string(),
  /** The task the ferret was given (the title Home and the ferret list show), and who chose it. */
  title: z.string().optional(),
  titleSource: FerretTitleSourceSchema.optional(),
  /** A ferret that waits (for the machine, a person, a peer) says what for. */
  waiting: z.looseObject({ condition: z.string().optional() }).optional(),
});
export type FerretRow = z.infer<typeof FerretRowSchema>;

/**
 * A ferret's two names, by the rule the ferret list and Home use (one rule, in the Ferrets contract): the TASK big, the call name small.
 * `ferret` is null when there is nothing to put beside the title. ON A PROJECT'S OWN PAGE the rule's fallback (no task: the folder it
 * works in) would say the project's name again over every ferret, so there a ferret with no task has its CALL NAME big and nothing under it.
 */
export const ferretNames = (row: FerretRow): { readonly title: string; readonly ferret: string | null } => {
  const names = ferretTitles({
    id: row.id,
    name: row.name,
    folder: row.folder,
    title: row.title,
    titleSource: row.titleSource,
  } as Parameters<typeof ferretTitles>[0]);
  return names.ferret !== null && names.title !== ferretTask(row) ? { title: names.ferret, ferret: null } : names;
};

/**
 * The name "Needs you" uses in its words. Two ferrets with no task in one folder have the same title (the folder), so the call name goes
 * beside it there; a ferret with a task is told apart by the task.
 */
export const askName = (row: FerretRow): string => {
  const names = ferretNames(row);
  return names.ferret === null || ferretTask(row) !== '' ? names.title : `${names.title} (${names.ferret})`;
};

/** Why a ferret that is not stopped does not move yet, in the machine's own words; null when it does not wait. */
export const waitLine = (row: FerretRow): string | null => {
  const why = row.waiting?.condition?.trim() ?? '';
  if (row.state === 'stopped' || why === '') return null;
  return /waits? for|starts by itself/iu.test(why)
    ? `${why.charAt(0).toUpperCase()}${why.slice(1)}`
    : `Waiting: ${why}`;
};

export const readFerrets = async (client: ProjectsClient): Promise<readonly FerretRow[]> =>
  z.array(FerretRowSchema).parse(await client.call(FERRETS_LIST_ROUTE));

/**
 * The ferrets working in a project, most recently changed first. "In a project" is the daemon's own membership
 * (`projectHoldingFolder`, the one a start and an archive use): its home folder, its attached repositories (nested ones
 * included) and its managed worktree folders, so a ferret in a nested repo is the project's even though its folder is
 * not the project root.
 */
export const projectFerrets = (
  project: HoldingProject,
  projects: readonly HoldingProject[],
  ferrets: readonly FerretRow[],
): readonly FerretRow[] =>
  ferrets
    .filter(ferret => ferret.folder !== undefined && projectHoldingFolder(projects, ferret.folder)?.id === project.id)
    .toSorted((left, right) => (Date.parse(right.stateAt) || 0) - (Date.parse(left.stateAt) || 0));

/** Active means a ferret that is not stopped. */
export const activeProjectFerrets = (ferrets: readonly FerretRow[]): readonly FerretRow[] =>
  ferrets.filter(ferret => ferret.state !== 'stopped');
