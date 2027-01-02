import { ferretActor } from '@ferretry/core-gate/contract';
import type { CallContext, RouteHandler } from '@ferretry/kernel/contract';

/** The ferret in whose terminal a call was typed; `undefined` for a person, and where a ferret is behind the call already. */
export type TypedIn = (call: CallContext) => Promise<string | undefined>;

/**
 * WHAT IS WRITTEN FROM A FERRET'S TERMINAL, job or command IS THAT FERRET'S (docs/agenda.md), with its rules: the call goes on as the ferret's own, so
 * the item or topic has it behind it and every refusal it would get is given here too. An item that came from there as a person's would stand with no
 * ferret at all.
 */
export const asTypist = async (call: CallContext, typedIn: TypedIn | undefined): Promise<CallContext> => {
  const ferret = await typedIn?.(call);
  return ferret === undefined ? call : { ...call, actor: ferretActor(ferret) };
};

/**
 * These routes, each taken as the ferret's in whose terminal it was typed, but for the ones named in `asWas`: what only the owner does (an answer, a
 * tick) is taken there as from any shell.
 */
export function typedCalls<R extends Readonly<Record<string, RouteHandler>>>(
  routes: R,
  typedIn: TypedIn,
  asWas: readonly (keyof R & string)[] = [],
): R {
  return Object.fromEntries(
    Object.entries(routes).map(([key, handle]) => [
      key,
      asWas.includes(key) ? handle : ((async call => await handle(await asTypist(call, typedIn))) as RouteHandler),
    ]),
  ) as unknown as R;
}
