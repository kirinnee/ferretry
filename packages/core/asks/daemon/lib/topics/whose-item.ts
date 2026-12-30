import { randomUUID } from 'node:crypto';
import type { Statement } from '@ferretry/kernel/worker-db';
import type { AskId } from '../../../contract/v2/index.ts';
import { REQUEST_ROW_SQL } from '../../../contract/v2/request-rows.ts';
import { planTaskAsks, putInChat } from '../chats/statements.ts';
import type { AsksStorePort } from '../store/ports.ts';
import type { Plan } from '../store/queries.ts';
import { idNumber, idText } from '../store/rows.ts';

export interface WhoseItemDeps {
  readonly store: Pick<AsksStorePort, 'rows' | 'commit'>;
  readonly publish: { changed(payload: { readonly ask: AskId }): void };
  /** The ferrets of a task: who holds it, then who works on it. */
  readonly ferretsOf: (task: string) => Promise<readonly string[]>;
  readonly sessions: { has(ferret: string): Promise<boolean> };
}

/** The open items the program raised about ONE task, those that name no ferret first, then the newest, with the ferret each is about. A Request is no item. */
export const planProgramsItems: Plan = {
  sql: `SELECT asks.id AS id, asks.about_ref AS ferret, json_extract(o.body_json, '$.links.tasks[0]') AS task
          FROM asks JOIN ask_objects o ON o.ask_id = asks.id
          WHERE asks.state = 'open' AND asks.kind = 'agenda' AND asks.raised_by = 'daemon' AND asks.from_ferret IS NULL
            AND asks.about_kind IN ('machine', 'ferret') AND NOT ${REQUEST_ROW_SQL}
            AND CASE WHEN json_valid(o.body_json) THEN json_array_length(o.body_json, '$.links.tasks') END = 1
          ORDER BY asks.about_kind = 'ferret', asks.id DESC LIMIT 100`,
  params: [],
};

/**
 * AN ITEM OF THE PROGRAM GOES WITH ITS TASK: it is about the ferret that leads the task, so that ferret's chat has it. One an older build raised names no
 * ferret, and a task may change hands while its question waits. Only whom it is about is written: no new item, no new version, no buzz. A task that no
 * known ferret leads leaves its item as it is, and so does a board that cannot say it now: it is asked again. Where nothing changed nothing is written
 * and nobody is told, so an open page reads nothing anew.
 */
export async function itemsToTheirFerrets(deps: WhoseItemDeps): Promise<number> {
  const items = await goAlong(deps, planProgramsItems, ({ id, ferret }, lead) => [
    {
      sql: "UPDATE asks SET about_kind = 'ferret', about_ref = ? WHERE id = ? AND state = 'open' AND about_ref IS ?",
      params: [lead, id, ferret],
      expectChanges: 1,
    },
  ]);
  // What a watch or a loop asks is about the TASK and stays so: only the chat it stands in is written.
  return items + (await goAlong(deps, planTaskAsks, ({ id }, lead) => putInChat(id, lead)));
}

/** The program just asked something about a task: its ferret's chat has it at once, and that ferret may show it on an item. The tick would come up to a minute later. */
export async function toItsChat(deps: WhoseItemDeps, ask: AskId, task: string): Promise<void> {
  await moveAlong(deps, { id: idNumber(ask), ferret: null, task }, ({ id }, lead) => putInChat(id, lead));
}

interface OfTask {
  readonly id: number;
  readonly ferret: string | null;
  readonly task: string;
}

async function goAlong(deps: WhoseItemDeps, plan: Plan, write: Move): Promise<number> {
  let moved = 0;
  for (const row of await deps.store.rows<OfTask>(plan)) if (await moveAlong(deps, row, write)) moved += 1;
  return moved;
}

type Move = (row: OfTask, lead: string) => readonly Statement[];

async function moveAlong(
  { store, publish, ferretsOf, sessions }: WhoseItemDeps,
  row: OfTask,
  write: Move,
): Promise<boolean> {
  const [lead] = await ferretsOf(row.task).catch(() => []);
  if (lead === undefined || lead === row.ferret || !(await sessions.has(lead).catch(() => false))) return false;
  const done = await store.commit({
    request: {
      caller: 'asks',
      requestId: `whose:${randomUUID()}`,
      digest: `${String(row.id)} ${lead}`,
      result: '{}',
    },
    statements: [...write(row, lead)],
    changes: [{ entity: 'ask', id: idText(row.id), tombstone: false }],
  });
  // Answered or moved in this very moment: the next look sees what it is now.
  if (!done.ok) return false;
  publish.changed({ ask: idText(row.id) });
  return true;
}
