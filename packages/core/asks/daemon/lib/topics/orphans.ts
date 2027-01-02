import { randomUUID } from 'node:crypto';
import type { Statement } from '@ferretry/kernel/worker-db';
import { type AskId, AskRefusedError } from '../../../contract/v2/index.ts';
import type { AsksStorePort } from '../store/ports.ts';
import type { Plan } from '../store/queries.ts';
import { idText } from '../store/rows.ts';
import { insertMessage } from '../store/statements.ts';
import { numberOf } from './service-parts.ts';

/**
 * AN ITEM OR TOPIC THAT NAMES NO FERRET GETS ONE. An older build took what was typed in a ferret's terminal for a person's, and it stands in no ferret's
 * list: its answer reaches nobody. Only what was written by hand is looked at, never a Request and never a question of the program.
 *
 *  - A TOPIC goes to the one ferret whose items stand on it; where two have some, nobody is guessed.
 *  - AN ITEM goes to the lead of its topic, else to the ferret of the one task it names. Topics first: one that just got its ferret gives it on.
 *  - Given is as if the ferret had written it: it may change and finish it, and an answer reaches it. No new version, no buzz; one line says it. An answer that
 *    was given while nobody read it is kept, and goes to that ferret now: a ferret the owner picks is started for it, one that is found here hears it when it runs.
 *  - A ferret that ended, or that cannot be read, gets nothing; a stopped one does.
 */
export interface OrphansDeps {
  readonly store: Pick<AsksStorePort, 'rows' | 'commit'>;
  readonly publish: { changed(payload: { readonly ask: AskId }): void };
  readonly now: () => string;
  /** The ferrets of a task: who holds it, then who works on it. */
  readonly ferretsOf: (task: string) => Promise<readonly string[]>;
  /** What is known of a ferret; `undefined`: none such, or it cannot be read now. */
  readonly facts: (ferret: string) => Promise<{ readonly ended: boolean } | undefined>;
  readonly nameOf: (ferret: string) => Promise<string>;
  /** What the owner said on it while it had no ferret, as the one that gets it now is told of it (`AsksService.handedOver`). */
  readonly handedOver: (id: number, ferret: string, at: string, hold: boolean) => Promise<readonly HandedOver[]>;
}

/** A row of the outbox. */
export interface HandedOver {
  readonly effectId: string;
  readonly kind: string;
  readonly payload: string;
}

/** How far back an ANSWERED item with no result still gets its ferret: older ones are past caring for. */
const ANSWERED_DAYS = 14;
/** Written by hand, by nobody that is known, and no Request. */
const ORPHAN = `a.from_ferret IS NULL AND a.raised_by = 'human' AND NOT EXISTS (SELECT 1 FROM ask_requests r WHERE r.ask_id = a.id)`;

/** The open topics without a ferret on which the items of exactly one stand. */
const planTopicsAlone: Plan = {
  sql: `SELECT a.id AS id, min(i.from_ferret) AS lead, NULL AS task
          FROM asks a JOIN ask_objects o ON o.topic_id = a.id JOIN asks i ON i.id = o.ask_id
          WHERE ${ORPHAN} AND a.state = 'open' AND a.kind = 'topic' AND i.raised_by = 'agent' AND i.from_ferret IS NOT NULL
          GROUP BY a.id HAVING count(DISTINCT i.from_ferret) = 1 ORDER BY a.id DESC LIMIT 100`,
  params: [],
};

/** The one task it names; where it names two, nobody is guessed. */
const ONE_TASK = `CASE WHEN json_valid(o.body_json) AND json_array_length(o.body_json, '$.links.tasks') = 1 THEN json_extract(o.body_json, '$.links.tasks[0]') END`;
/** Only those that say a ferret: the others stay as they are and would fill the hundred before the older ones that do. */
const ITEMS = (state: string): string => `
  SELECT a.id AS id, t.from_ferret AS lead, ${ONE_TASK} AS task
    FROM asks a JOIN ask_objects o ON o.ask_id = a.id LEFT JOIN asks t ON t.id = o.topic_id
    WHERE ${ORPHAN} AND a.kind = 'agenda' AND ${state} AND (t.from_ferret IS NOT NULL OR ${ONE_TASK} IS NOT NULL) ORDER BY a.id DESC LIMIT 100`;
/** The open items without a ferret, each with the lead of its topic and the one task it names. */
const planItemsAlone: Plan = { sql: ITEMS("a.state = 'open'"), params: [] };
/** The same of those the owner answered since then, whose result nobody wrote. */
const planAnsweredAlone = (since: string): Plan => ({
  sql: ITEMS("a.state = 'answered' AND a.close_reason IS NULL AND o.action IS NOT 'got-it' AND a.closed_at >= ?"),
  params: [since],
});

interface Alone {
  readonly id: number;
  readonly lead: string | null;
  readonly task: string | null;
}

/** How the line begins that says why an item has the ferret it has. */
const GIVEN = 'Given to ';
/** That line, the last one where it was given twice. */
export const planGiven = (id: number): Plan => ({
  sql: `SELECT text FROM ask_messages WHERE ask_id = ? AND who = 'daemon' AND text LIKE '${GIVEN}%' ORDER BY seq DESC LIMIT 1`,
  params: [id],
});

/** As if that ferret had written it. */
const given = (id: number, ferret: string, name: string, at: string): readonly Statement[] => [
  {
    sql: "UPDATE asks SET from_ferret = ?, raised_by = 'agent', raiser = ? WHERE id = ? AND from_ferret IS NULL AND raised_by = 'human'",
    params: [ferret, ferret, id],
    expectChanges: 1,
  },
  insertMessage(id, 'daemon', `${GIVEN}${name}: it had no ferret.`, at),
];

/** The owner gives one to a ferret by hand. Given once: a second press, or one on an item that has its ferret by now, is refused and changes nothing. */
export async function giveOrphan(
  { store, publish, now, facts, nameOf, handedOver }: Omit<OrphansDeps, 'ferretsOf'>,
  ref: AskId,
  ferret: string,
  requestId: string,
): Promise<void> {
  const id = numberOf(ref);
  if ((await facts(ferret))?.ended !== false)
    throw new AskRefusedError('that ferret is not here any more: pick another one', 'invalid');
  const [alone] = await store.rows<{ id: number }>({
    sql: `SELECT a.id AS id FROM asks a WHERE a.id = ? AND a.kind = 'agenda' AND a.state IN ('open', 'answered') AND ${ORPHAN} LIMIT 1`,
    params: [id],
  });
  if (alone === undefined) throw new AskRefusedError('that item has its ferret, or is closed', 'closed');
  const at = now();
  const done = await store.commit({
    request: { caller: 'asks', requestId: `give:${requestId}`, digest: `${String(id)} ${ferret}`, result: '{}' },
    statements: [...given(id, ferret, await nameOf(ferret).catch(() => ferret), at)],
    changes: [{ entity: 'ask', id: ref, tombstone: false }],
    outbox: await handedOver(id, ferret, at, false),
  });
  if (!done.ok) throw new AskRefusedError('the item changed in this moment: look at it again', 'ask_changed');
  publish.changed({ ask: ref });
}

/** One look. `answered`: those the owner answered lately too. How many were given. */
export async function orphansToTheirFerrets(deps: OrphansDeps, answered: boolean): Promise<number> {
  const { store, publish, now, ferretsOf, facts, nameOf, handedOver } = deps;
  /** A ferret that may get it: known, and not ended for good. */
  const living = async (ferret: string | null | undefined): Promise<string | undefined> =>
    ferret != null && (await facts(ferret).catch(() => undefined))?.ended === false ? ferret : undefined;
  const since = new Date(Date.parse(now()) - ANSWERED_DAYS * 86_400_000).toISOString();
  let count = 0;
  for (const plan of [planTopicsAlone, planItemsAlone, ...(answered ? [planAnsweredAlone(since)] : [])])
    for (const { id, lead, task } of await store.rows<Alone>(plan)) {
      const ferret =
        (await living(lead)) ?? (task === null ? undefined : await living((await ferretsOf(task).catch(() => []))[0]));
      if (ferret === undefined) continue;
      const at = now();
      const done = await store.commit({
        request: {
          caller: 'asks',
          requestId: `given:${randomUUID()}`,
          digest: `${String(id)} ${ferret}`,
          result: '{}',
        },
        statements: [...given(id, ferret, await nameOf(ferret).catch(() => ferret), at)],
        changes: [{ entity: 'ask', id: idText(id), tombstone: false }],
        outbox: await handedOver(id, ferret, at, true),
      });
      // Given, or gone, in this very moment: the next look sees what it is now.
      if (!done.ok) continue;
      publish.changed({ ask: idText(id) });
      count += 1;
    }
  return count;
}
