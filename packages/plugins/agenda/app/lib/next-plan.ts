/** THE ITEM FOR THE NEWER VERSION of a plan, and THE ITEM THAT ASKS for a yes to one: found among the open items the Board raised, by the key each was raised with. */

import type { AskRow } from '../../contract/index.ts';
import type { AgendaCall } from './agenda-call.ts';
import { ME_QUERY, readAsk, readAskPage } from './ask-find.ts';
import { type PlanAsk, planAskOf } from './plan-ask.ts';

export interface NextPlan extends PlanAsk {
  /** Its item, as the list has it. */
  readonly row: AskRow;
}

/** How many items are looked into: the newest first, and the newer version of a plan was raised a moment ago. */
const LOOKS = 8;

/** How the Board's items for a yes begin: only those are opened to read their key, which alone decides. */
const ASKS_FOR_A_YES = /^Approve the /u;

export const findAsking = async (client: AgendaCall, plan: PlanAsk): Promise<AskRow | undefined> => {
  const { page } = await readAskPage(client, ME_QUERY);
  for (const row of page.rows.filter(each => each.raiser === 'board' && ASKS_FOR_A_YES.test(each.title))) {
    const found = planAskOf(await readAsk(client, row.id));
    if (found?.kind === plan.kind && found.task === plan.task && found.version === plan.version) return row;
  }
  return undefined;
};

export const findNextPlan = async (client: AgendaCall, plan: PlanAsk): Promise<NextPlan | undefined> => {
  const { page } = await readAskPage(client, ME_QUERY);
  for (const row of page.rows.filter(each => each.raiser === 'board').slice(0, LOOKS)) {
    const found = planAskOf(await readAsk(client, row.id));
    if (found !== undefined && found.kind === plan.kind && found.task === plan.task && found.version > plan.version)
      return { ...found, row };
  }
  return undefined;
};
