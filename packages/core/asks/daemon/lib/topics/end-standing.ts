/**
 * THE OWNER PUTS A FERRET'S ITEMS AWAY, when they stop it or clear the list. A question of its that is asked with another ferret's open one is not open, so
 * no list of open items holds it: it is ended here. From then on nothing said on the other item is told to the ferret, nothing starts it, and the question
 * never opens again by itself. The words stay in their tab on the other item, and the join can still be taken back.
 */
import type { AskRef } from '../../../contract/v2/index.ts';
import type { TopicsContext } from './context.ts';
import { committed } from './joining-items.ts';
import { numberOf } from './service-parts.ts';
import { heardUpTo, standsOf } from './standing-items.ts';
import { tidyFactOf } from './tidy.ts';

/** `false`: it does not stand with another one, or was answered in that moment, and the answer is told as ever. */
export async function endStanding(ctx: TopicsContext, ref: AskRef): Promise<boolean> {
  const id = numberOf(ref);
  return await committed(ctx, 'end-standing', async () => {
    const fact = await tidyFactOf(ctx, id);
    const stands = standsOf(fact);
    const ferret = (await ctx.deps.store.ask(id))?.from_ferret ?? undefined;
    if (fact === undefined || stands === undefined || ferret === undefined)
      return { statements: [], touched: [], result: false };
    const item = { id, ferret, heard: stands.heard, v: fact.v, done: false, tells: stands.tells === true };
    return { statements: heardUpTo(item, stands.heard, true), touched: [id], result: true };
  });
}
