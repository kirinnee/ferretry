import { jsonResponse, NoEffectError, queryValue, type RouteHandler } from '@ferretry/kernel/contract';
import {
  type AgendaRead,
  type AskFindQuery,
  type AskFull,
  type AskRef,
  type AskRow,
  type FerretQuestions,
  isOwner,
  oneOffProducerKey,
  OPEN_QUESTIONS_LIMIT,
  type OpenQuestion,
  type OpenQuestions,
  type Page,
} from '../../../contract/v2/index.ts';
import { inBatches } from '../pace.ts';
import { isHeldChangeRow } from '../topics/held-change.ts';
import { actorId } from './ask-routes.ts';

/** How many rows of the list are read at the same time: a hundred at once keeps every other read on the machine waiting. */
const AT_ONCE = 6;

/** A ferret's own questions are looked up by its tasks; a ferret with more open tasks than this says there are more. */
const OWN_TASKS_AT_MOST = 40;

export interface QuestionReads {
  /** `raiser`: whose raise keys a `key` in the query names. */
  find(query: AskFindQuery, raiser?: string): Promise<Page<AskRow>>;
  show(ref: AskRef): Promise<AskFull | undefined>;
  readAgenda(ref: AskRef, options: { readonly existing: boolean }): Promise<AgendaRead | undefined>;
  /** The ferrets of a task: who holds it and who works on it. */
  ferretsOf(task: string): Promise<readonly string[]>;
  /** The open tasks of a ferret; `undefined` while nothing knows (no plugin has tasks), and then the machine's page is all there is. */
  tasksOf?(ferret: string): Promise<readonly string[] | undefined>;
}

/**
 * `GET /v1/questions[?ferret=<id>|?task=F12]`: the open agendas that wait on the owner, whole (`contract/v2/questions.ts`); the owner's, and a ferret's
 * own (`?ferret=` its own id). A ferret's are those it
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
   * drawn nowhere while Agenda is off: its agenda is then the only place that says it, and stays, with what the
   * notice says to do. So does one whose ask is gone or cannot be looked up. A HELD CHANGE has a box of its own (the kernel's), and an answer
   * anywhere else is refused: it is left out too.
   */
  const oneOffOf = async (row: AskRow): Promise<'drawn' | { readonly howTo?: string } | undefined> => {
    const raiseKey = (await reads.show(row.id))?.raiseKey;
    if (isHeldChangeRow({ raiser: row.raiser ?? '', raise_key: raiseKey ?? null })) return 'drawn';
    const key = oneOffProducerKey(raiseKey);
    if (key === undefined) return undefined;
    const [real] = (await reads.find({ key, limit: 1 }, row.raiser)).rows;
    if (real === undefined) return {};
    if (real.type !== 'notice' && real.waiting === 'owner' && real.about.kind === 'ferret') return 'drawn';
    const howTo = (await reads.show(real.id))?.howToResolve;
    return howTo === undefined ? {} : { howTo };
  };
  const questionOf = async (row: AskRow, strict: boolean) => {
    // For the owner an item whose one-off lookup fails stays (what is left of it is said again); for a ferret it is left out.
    let failed = false;
    const oneOff = await oneOffOf(row).catch(() => {
      failed = true;
      return undefined;
    });
    if (oneOff === 'drawn' || (strict && failed)) return undefined;
    const read = await reads.readAgenda(row.id, { existing: false });
    return read?.state === 'open' ? { at: row.at, read, ...oneOff } : undefined;
  };
  /** The rows to read: the machine's hundred that wait on the owner, or, for a ferret that has tasks, what waits on the owner about each of them. */
  const pageOf = async (caller: string, ferret: string | undefined): Promise<Page<AskRow>> => {
    const own =
      isOwner(caller) || ferret === undefined ? undefined : await reads.tasksOf?.(ferret).catch(() => undefined);
    if (own === undefined) return await reads.find({ type: ['agenda'], in: 'me', limit: OPEN_QUESTIONS_LIMIT });
    const seen = new Set<string>();
    const rows: AskRow[] = [];
    let more = false;
    for (const task of own.slice(0, OWN_TASKS_AT_MOST)) {
      const found = await reads.find({ type: ['agenda'], in: `task:${task}`, limit: OPEN_QUESTIONS_LIMIT });
      more ||= found.next !== null;
      for (const row of found.rows) {
        if (row.waiting !== 'owner' || seen.has(row.id)) continue;
        seen.add(row.id);
        rows.push(row);
      }
    }
    more ||= own.length > OWN_TASKS_AT_MOST || rows.length > OPEN_QUESTIONS_LIMIT;
    const taken = rows.slice(0, OPEN_QUESTIONS_LIMIT);
    return {
      v: 1,
      entity: 'ask',
      rows: taken,
      next: more ? 'more' : null,
      version: 0,
      indexedAt: new Date(0).toISOString(),
    };
  };
  return {
    'GET /v1/questions': (async call => {
      const ferret = queryValue(call.request, 'ferret');
      // The owner reads every question; a ferret reads only ITS OWN (`?ferret=<its own id>`): what `fy agenda all` tells it the owner was asked.
      const caller = actorId(call);
      if (!isOwner(caller) && (ferret === undefined || ferret !== caller))
        throw new NoEffectError(404, 'not found', 'not-found');
      const task = queryValue(call.request, 'task');
      // A ferret's own questions are looked up by ITS tasks, never cut out of the machine's first hundred: on a machine with more open items
      // than that, its own could stand behind them and the page would say nothing of it.
      const page = await pageOf(caller, ferret);
      // One that was answered between the list and its read waits no more.
      const open = (await inBatches(page.rows, AT_ONCE, row => questionOf(row, !isOwner(caller)))).filter(
        each => each !== undefined,
      );
      const asked = task === undefined ? open : open.filter(each => each.read.agenda.links.tasks.includes(task));
      const belongs = await inBatches(asked, AT_ONCE, async each => ferret === undefined || (await isOf(each, ferret)));
      const questions = asked.filter((_, index) => belongs[index]);
      // A ferret reads the title and the tasks of what the owner was asked about ITS tasks, never the question whole, and not what it raised itself.
      if (!isOwner(caller)) {
        // Only the tasks that are ITS OWN (the page says "your task"), and nothing that it raised itself.
        const cut = await inBatches(
          questions.filter(each => each.read.lead !== caller),
          AT_ONCE,
          async each => {
            const own: string[] = [];
            for (const task of each.read.agenda.links.tasks)
              if ((await reads.ferretsOf(task).catch((): readonly string[] => [])).includes(caller)) own.push(task);
            return { id: each.read.id, title: each.read.agenda.title, tasks: own };
          },
        );
        return jsonResponse({
          questions: cut.filter(each => each.tasks.length > 0),
          more: page.next !== null,
        } satisfies FerretQuestions);
      }
      return jsonResponse({ questions, more: page.next !== null } satisfies OpenQuestions);
    }) satisfies RouteHandler,
  } as const;
}
