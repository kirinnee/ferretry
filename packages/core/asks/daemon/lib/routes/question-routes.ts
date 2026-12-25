import { jsonResponse, NoEffectError, queryValue, type RouteHandler } from '@ferretry/kernel/contract';
import {
  type AgendaRead,
  type AskFindQuery,
  type AskRef,
  type AskRow,
  isOwner,
  OPEN_QUESTIONS_LIMIT,
  type OpenQuestion,
  type OpenQuestions,
  type Page,
} from '../../../contract/v2/index.ts';
import { actorId } from './ask-routes.ts';

export interface QuestionReads {
  find(query: AskFindQuery): Promise<Page<AskRow>>;
  readAgenda(ref: AskRef, options: { readonly existing: boolean }): Promise<AgendaRead | undefined>;
  /** The task a ferret works on; `null` for none, and while no plugin has tasks. */
  focusOf(ferret: string): Promise<{ readonly id: string } | null>;
}

/**
 * `GET /v1/questions[?ferret=<id>|?task=F12]`: the open agendas that wait on the owner, whole (`contract/v2/questions.ts`). A ferret's are those it
 * leads and those about the task it works on: a plugin asks about the task, not about the ferret.
 */
export function questionRoutes(reads: QuestionReads) {
  const about = async (ferret: string | undefined, task: string | undefined) => {
    if (ferret === undefined && task === undefined) return () => true;
    const works = ferret === undefined ? undefined : (await reads.focusOf(ferret).catch(() => null))?.id;
    const tasks = [task, works].filter(id => id !== undefined);
    return ({ read }: OpenQuestion): boolean =>
      (ferret !== undefined && read.lead === ferret) || read.agenda.links.tasks.some(id => tasks.includes(id));
  };
  return {
    'GET /v1/questions': (async call => {
      if (!isOwner(actorId(call))) throw new NoEffectError(404, 'not found', 'not-found');
      const matches = await about(queryValue(call.request, 'ferret'), queryValue(call.request, 'task'));
      const page = await reads.find({ type: ['agenda'], in: 'me', limit: OPEN_QUESTIONS_LIMIT });
      const found = await Promise.all(
        page.rows.map(async row => ({ at: row.at, read: await reads.readAgenda(row.id, { existing: false }) })),
      );
      const questions = found
        // One that was answered between the list and its read waits no more.
        .filter((each): each is OpenQuestion => each.read?.state === 'open')
        .filter(matches);
      return jsonResponse({ questions, more: page.next !== null } satisfies OpenQuestions);
    }) satisfies RouteHandler,
  } as const;
}
