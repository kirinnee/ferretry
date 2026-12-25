import { jsonResponse, NoEffectError, queryValue, type RouteHandler } from '@ferretry/kernel/contract';
import {
  type AgendaRead,
  type AskFindQuery,
  type AskRef,
  type AskRow,
  isOwner,
  oneOffProducerKey,
  OPEN_QUESTIONS_LIMIT,
  type OpenQuestion,
  type OpenQuestions,
  type Page,
} from '../../../contract/v2/index.ts';
import { actorId } from './ask-routes.ts';

export interface QuestionReads {
  /** `raiser`: whose raise keys a `key` in the query names. */
  find(query: AskFindQuery, raiser?: string): Promise<Page<AskRow>>;
  raiseKeyOf(ref: AskRef): Promise<string | undefined>;
  readAgenda(ref: AskRef, options: { readonly existing: boolean }): Promise<AgendaRead | undefined>;
  /** The ferrets of a task: who holds it and who works on it. */
  ferretsOf(task: string): Promise<readonly string[]>;
}

/**
 * `GET /v1/questions[?ferret=<id>|?task=F12]`: the open agendas that wait on the owner, whole (`contract/v2/questions.ts`). A ferret's are those it
 * leads and those about a task of its own: a plugin asks about the task, not about the ferret.
 */
export function questionRoutes(reads: QuestionReads) {
  const isOf = async ({ read }: OpenQuestion, ferret: string): Promise<boolean> => {
    if (read.lead === ferret) return true;
    const of = await Promise.all(read.agenda.links.tasks.map(async id => await reads.ferretsOf(id).catch(() => [])));
    return of.flat().includes(ferret);
  };
  /**
   * A sign-in, a code or a login that ended is an ask of its own AND a small agenda that only says so. Where the ask itself is drawn (it waits on the
   * owner on a ferret's board), the agenda would stand beside it as a second question whose "Got it" settles nothing, so it is left out. A NOTICE is
   * drawn nowhere while Agenda is off: its agenda is then the only place that says it, and stays. So does one whose ask cannot be looked up.
   */
  const isCopy = async (row: AskRow): Promise<boolean> => {
    const key = oneOffProducerKey(await reads.raiseKeyOf(row.id));
    if (key === undefined) return false;
    const [real] = (await reads.find({ key, in: 'me', limit: 1 }, row.raiser)).rows;
    return real !== undefined && real.type !== 'notice' && real.about.kind === 'ferret';
  };
  return {
    'GET /v1/questions': (async call => {
      if (!isOwner(actorId(call))) throw new NoEffectError(404, 'not found', 'not-found');
      const ferret = queryValue(call.request, 'ferret');
      const task = queryValue(call.request, 'task');
      const page = await reads.find({ type: ['agenda'], in: 'me', limit: OPEN_QUESTIONS_LIMIT });
      const found = await Promise.all(
        page.rows.map(async row => ({
          at: row.at,
          read: (await isCopy(row).catch(() => false))
            ? undefined
            : await reads.readAgenda(row.id, { existing: false }),
        })),
      );
      // One that was answered between the list and its read waits no more.
      const open = found.filter((each): each is OpenQuestion => each.read?.state === 'open');
      const asked = task === undefined ? open : open.filter(each => each.read.agenda.links.tasks.includes(task));
      const belongs = await Promise.all(asked.map(async each => ferret === undefined || (await isOf(each, ferret))));
      const questions = asked.filter((_, index) => belongs[index]);
      return jsonResponse({ questions, more: page.next !== null } satisfies OpenQuestions);
    }) satisfies RouteHandler,
  } as const;
}
