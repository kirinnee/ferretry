import { ferretOf } from '@ferretry/core-gate/contract';
import { type CallContext, decodeParameter, jsonResponse, NoEffectError, queryValue } from '@ferretry/kernel/contract';
import { RuleActionSchema } from '../../../contract/rules.ts';
import { isOwner } from '../../../contract/v2/index.ts';
import { RuleRefusal, type RulesService } from '../rules/service.ts';
import { parseBody } from './body.ts';
import { actorId } from './ask-routes.ts';

/**
 * Whoever passes this line acts as the OWNER (reads any ferret's rules, removes or changes one). `actorId` answers `host` or `device:…` for a
 * person today, but this door does not lean on that: it refuses by itself when the id it is handed is anything else.
 */
export function ownerOnly(actor: string): void {
  if (!isOwner(actor)) throw new RuleRefusal('rules are read and changed by the ferret and the owner only', 403);
}

/**
 * `GET|POST /v1/ferrets/:ferretId/agenda-rules`: one ferret's rules (the owner's standing words it keeps; see `contract/rules.ts`).
 * Who acts comes from the credential only: a ferret reads and changes its OWN rules and nobody else's; the owner (host token or a
 * paired device) reads any ferret's and removes or changes one; another ferret is refused. The body never names the actor.
 */
export function ruleRoutes(service: RulesService) {
  const handle = async (call: CallContext, run: (ferret: string, by: 'ferret' | 'owner') => Promise<object>) => {
    try {
      const ferret = decodeParameter(call.params.get('ferretId') ?? '');
      if (ferret === undefined || ferret === '')
        throw new RuleRefusal('the ferret in the path is not a ferret id', 400);
      const caller = ferretOf(call);
      if (caller !== undefined) {
        if (caller !== ferret) throw new RuleRefusal('a ferret keeps its own rules only', 403);
        return jsonResponse(await run(ferret, 'ferret'));
      }
      ownerOnly(actorId(call));
      return jsonResponse(await run(ferret, 'owner'));
    } catch (error) {
      if (error instanceof RuleRefusal)
        throw new NoEffectError(
          error.status,
          error.message,
          error.code ?? (error.status === 403 ? 'forbidden' : 'refused'),
        );
      throw error;
    }
  };
  return {
    'GET /v1/ferrets/:ferretId/agenda-rules': async (call: CallContext) =>
      await handle(call, async ferret => await service.read(ferret, queryValue(call.request, 'all') === '1')),
    'POST /v1/ferrets/:ferretId/agenda-rules': async (call: CallContext) => {
      const body = await parseBody(call.request, RuleActionSchema);
      return await handle(call, async (ferret, by) => await service.act(ferret, by, body));
    },
  };
}
