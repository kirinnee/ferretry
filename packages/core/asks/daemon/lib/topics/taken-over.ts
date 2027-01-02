import { randomUUID } from 'node:crypto';
import type { Statement } from '@ferretry/kernel/worker-db';
import type { Plan } from '../store/queries.ts';
import { idText } from '../store/rows.ts';
import { insertMessage } from '../store/statements.ts';
import { replyAtSql } from '../replies.ts';
import { GIVEN, type OrphansDeps } from './orphans.ts';

/**
 * AN OPEN ITEM GOES TO THE FERRET THAT TOOK OVER ITS TASK. The one that asked is stopped and has the task no more, so an answer would only start it again
 * for nothing: the new one has the item in its list and hears the answer, and the page says in one line why.
 *
 *  - Only an item that names just this one task, and only when another ferret leads that task now.
 *  - Only a ferret that stays stopped: one that is being started again keeps what is its own.
 *  - Never a Request, never one the owner replied to and its ferret has not written on since (that one was told, `replies.ts`), and never one that holds the yes to a plan: that yes is kept under the name of its ferret.
 */
interface TakenOverDeps extends Omit<OrphansDeps, 'facts' | 'handedOver'> {
  readonly facts: (
    ferret: string,
  ) => Promise<{ readonly ended: boolean; readonly stoppedAt?: string | undefined } | undefined>;
}

/** How long a ferret has to be stopped: an update or a restart of the computer stops every one for a moment. */
export const STAYS_STOPPED_MS = 10 * 60_000;

const ITEMS = `FROM asks a JOIN ask_objects o ON o.ask_id = a.id
  WHERE a.state = 'open' AND a.kind = 'agenda' AND a.raised_by = 'agent' AND a.from_ferret IS NOT NULL AND o.answering IS NULL AND ${replyAtSql('a')} IS NULL
    AND CASE WHEN json_valid(o.body_json) THEN json_array_length(o.body_json, '$.links.tasks') END = 1
    AND NOT EXISTS (SELECT 1 FROM ask_requests r WHERE r.ask_id = a.id)
    AND NOT EXISTS (SELECT 1 FROM raise_keys k WHERE k.raiser = '#on' AND k.ask_id = a.id)`;
/** The ferrets with such an item. */
const planAskers: Plan = { sql: `SELECT DISTINCT a.from_ferret AS ferret ${ITEMS} LIMIT 500`, params: [] };
const planAskedBy = (ferret: string): Plan => ({
  sql: `SELECT a.id AS id, json_extract(o.body_json, '$.links.tasks[0]') AS task ${ITEMS} AND a.from_ferret = ? ORDER BY a.id LIMIT 200`,
  params: [ferret],
});

const handedOn = (id: number, from: string, to: string, line: string, at: string): readonly Statement[] => [
  {
    sql: `UPDATE asks SET from_ferret = ?, raiser = ? WHERE id = ? AND from_ferret = ? AND raised_by = 'agent' AND state = 'open' AND ${replyAtSql('asks')} IS NULL AND EXISTS (SELECT 1 FROM ask_objects o WHERE o.ask_id = asks.id AND o.answering IS NULL)`,
    params: [to, to, id, from],
    expectChanges: 1,
  },
  insertMessage(id, 'daemon', line, at),
];

/** One look. How many went on. */
export async function itemsGoWithTheirTask(deps: TakenOverDeps): Promise<number> {
  const { store, publish, now, ferretsOf, facts, nameOf } = deps;
  const factsOf = async (ferret: string) => await facts(ferret).catch(() => undefined);
  const name = async (ferret: string): Promise<string> => await nameOf(ferret).catch(() => ferret);
  let count = 0;
  for (const { ferret: from } of await store.rows<{ ferret: string }>(planAskers)) {
    const stopped = (await factsOf(from))?.stoppedAt;
    if (stopped === undefined || Date.parse(now()) - Date.parse(stopped) < STAYS_STOPPED_MS) continue;
    for (const { id, task } of await store.rows<{ id: number; task: string }>(planAskedBy(from))) {
      const its = await ferretsOf(task).catch((): readonly string[] => []);
      const [to] = its;
      if (to === undefined || its.includes(from) || (await factsOf(to))?.ended !== false) continue;
      const line = `${GIVEN}${await name(to)}: ${await name(from)} asked it and is stopped, and ${await name(to)} has its task now.`;
      const done = await store.commit({
        request: { caller: 'asks', requestId: `on:${randomUUID()}`, digest: `${String(id)} ${to}`, result: '{}' },
        statements: [...handedOn(id, from, to, line, now())],
        changes: [{ entity: 'ask', id: idText(id), tombstone: false }],
      });
      // Answered, rewritten or closed in this very moment: the next look sees what it is now.
      if (!done.ok) continue;
      publish.changed({ ask: idText(id) });
      count += 1;
    }
  }
  return count;
}
