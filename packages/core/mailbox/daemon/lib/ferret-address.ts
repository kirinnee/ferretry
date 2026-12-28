import { ferretOf } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext, decodeParameter, type RouteHandler } from '@ferretry/kernel/contract';
import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';

/** What a helper calls the ferret that started it, without knowing its name. */
const OWN_LEAD = 'lead';

/**
 * The sender's OWN lead, when a ferret writes to `lead`; `undefined` for every other word and for a person, who has none. A ferret that
 * happens to be CALLED lead never gets such a message unseen: with no lead of its own the sender is told so, and names that ferret by id.
 */
const ownLead = async (
  ferrets: Pick<FerretsApi, 'get'>,
  call: CallContext,
  reference: string,
): Promise<FerretId | undefined> => {
  if (reference.trim().replace(/^:/u, '').toLowerCase() !== OWN_LEAD) return undefined;
  const sender = ferretOf(call);
  if (sender === undefined) return undefined;
  const lead = (await ferrets.get(sender))?.parent;
  if (lead === undefined)
    throw new ApiError(
      404,
      'you have no lead: no ferret started you, so nothing was sent. A ferret that is called "lead" is reached by its id.',
      'no_lead',
    );
  return lead;
};

/**
 * A route that names a ferret in its path takes the id OR the callsign (`fy send joslin …`, as `fy stop joslin` does):
 * Ferrets owns the one rule that says which ferret a name is (`FerretsApi.resolve`), and this puts it in front of a handler,
 * so every conversation route reads an id and none of them re-decides what a name means.
 *
 *   - `lead`, written by a ferret, is that ferret's own lead ({@link ownLead}); an exact id still wins;
 *   - a reference that resolves is handed on as the ferret's id;
 *   - a name two ferrets hold on one footing is refused (409 `ambiguous_name`) with the candidates, never guessed between;
 *   - a reference that matches nothing goes on as it was, so the handler's own "no such ferret" answers it.
 */
export const addressedByCallsign =
  (ferrets: Pick<FerretsApi, 'get' | 'resolve'>, handler: RouteHandler): RouteHandler =>
  async call => {
    const raw = call.params.get('ferretId');
    const reference = raw === undefined ? undefined : decodeParameter(raw);
    if (reference === undefined || reference === '') return await handler(call);
    const address = await ferrets.resolve(reference);
    if (address.kind === 'ferret' && address.id === reference) return await handler(call);
    const lead = await ownLead(ferrets, call, reference);
    if (lead !== undefined) return await handler({ ...call, params: new Map(call.params).set('ferretId', lead) });
    if (address.kind === 'ambiguous') throw new ApiError(409, address.message, 'ambiguous_name');
    if (address.kind === 'unknown') return await handler(call);
    return await handler({ ...call, params: new Map(call.params).set('ferretId', address.id) });
  };
