/**
 * Reads the facts a tidy is decided on and hands them to `planTidy`. It writes nothing: the plan is applied by the
 * caller through the task drop and the ask close the ferret could have used itself. Copied from today's
 * `lib/tidy/service.ts`, reading Board (optional), Asks and Ferrets through their ports instead of the daemon's own.
 */
import type { AskRow, AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import type { BoardApi } from '@ferretry/plugin-board/contract';
import type { TidyPlan } from '../../contract/index.ts';
import { planTidy, type TidyAskFact, type TidyTaskFact } from './plan.ts';

/** What the service reads; `board` is `undefined` while the Board plugin is off. */
export interface TidyPorts {
  readonly ferrets: Pick<FerretsApi, 'get'>;
  readonly asks: Pick<AsksApiV2, 'find'>;
  readonly board: () => Pick<BoardApi, 'cards' | 'switchOf'> | undefined;
}

export type TidyPlanResult =
  | { readonly ok: true; readonly plan: TidyPlan }
  | { readonly ok: false; readonly message: string };

/** Board pages hold at most this many tasks (`MAX_BOARD_PAGE`); one ferret's open tasks are far fewer. */
const TASK_LIMIT = 500;
/** At most this many pages of open asks are read for task gates (200 rows each). */
const GATE_PAGES = 5;

const askFactOf = (ask: AskRow): TidyAskFact | undefined =>
  ask.state === 'open' || ask.state === 'answered'
    ? { id: ask.id, subject: ask.title, kind: ask.type, raisedBy: ask.raisedBy, state: ask.state }
    : undefined;

export class TidyService {
  constructor(private readonly ports: TidyPorts) {}

  async known(ferret: FerretId): Promise<boolean> {
    return (await this.ports.ferrets.get(ferret)) !== undefined;
  }

  /** The tasks an open ask the daemon raised waits on: a bounded walk of the open asks (a task ref is read as is, whatever its prefix). */
  private async gateRefs(): Promise<ReadonlySet<string>> {
    const refs = new Set<string>();
    let cursor: string | undefined;
    for (let pages = 0; pages < GATE_PAGES; pages++) {
      const page = await this.ports.asks.find({
        in: 'machine',
        state: ['open'],
        limit: 200,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const row of page.rows) if (row.raisedBy === 'daemon' && row.about.kind === 'task') refs.add(row.about.ref);
      if (page.next === null) break;
      cursor = page.next;
    }
    return refs;
  }

  async plan(ferret: FerretId): Promise<TidyPlanResult> {
    const board = this.ports.board();
    if (board === undefined) return { ok: false, message: 'the board is not running, so there is no task to read' };
    let own: readonly AskRow[];
    let tasks: Awaited<ReturnType<typeof board.cards>>;
    try {
      [own, tasks] = await Promise.all([
        this.ports.asks
          .find({ in: `ferret:${ferret}`, state: ['open', 'answered'], limit: 200 })
          .then(page => page.rows),
        board.cards({ ferret, state: 'open', limit: TASK_LIMIT }),
      ]);
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
    const self = await this.ports.ferrets.get(ferret);
    const facts: TidyTaskFact[] = tasks
      .filter(task => task.owner === ferret || task.assignee === ferret)
      .map(task => ({
        id: task.id,
        title: task.title,
        project: task.projectId,
        owner: task.owner,
        assignee: task.assignee,
        askedBy: task.askedBy ?? (task.origin === 'human' ? 'person' : 'agent'),
      }));
    const handlers = new Set(facts.map(task => task.assignee ?? task.owner).filter(id => id !== ferret));
    const live = new Set<string>();
    for (const id of handlers) {
      const handler = await this.ports.ferrets.get(id as FerretId);
      if (handler !== undefined && handler.state !== 'stopped') live.add(id);
    }
    const projects = [...new Set(facts.map(task => task.project))];
    const switches = await Promise.all(
      projects.map(async project => [project, await board.switchOf(project).catch(() => undefined)] as const),
    );
    const gated = await this.gateRefs();
    return {
      ok: true,
      plan: planTidy({
        ferret,
        helper: self?.role === 'helper',
        cards: facts,
        boardsOn: new Set(switches.filter(([, state]) => state?.on === true).map(([project]) => project)),
        liveFerrets: live,
        gateCards: new Set(facts.filter(task => gated.has(task.id)).map(task => task.id)),
        asks: own.flatMap(ask => askFactOf(ask) ?? []),
      }),
    };
  }
}
