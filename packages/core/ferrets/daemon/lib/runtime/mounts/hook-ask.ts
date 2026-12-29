import {
  ApiError,
  type ApiResponse,
  type CallContext,
  jsonResponse,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import { type FerretId, type WorkRuleEvent, WorkRuleRequestSchema } from '../../../../contract/index.ts';
import { hookOutput } from '../../hook-signal/work-rule.ts';
import { parseBody } from '../../http/body.ts';

/**
 * What a harness's own hook ASKS about the ferret it runs in: `POST /v1/ferrets/hook-ask`. The rules of the report route beside it
 * hold: which ferret comes only from the credential, and the strict body carries one word, never a command or a message.
 *
 * The answer is the hook's own output, so the script prints it as it came. A script that gets anything but a `200` lets the
 * ferret go on: over the limit, the answer is therefore "nothing to say", never a refusal.
 */
export interface HookAskDeps {
  /** The ferret behind the call: its own credential's, never a body's. */
  readonly ferretOf: (call: CallContext) => FerretId | undefined;
  /** Whether the daemon holds this ferret. */
  readonly knows: (ferret: FerretId) => boolean;
  /** Whether this ferret's question is inside its rate limit (counts it when it is). */
  readonly admit: (ferret: FerretId) => boolean;
  /** What is said to it at that moment; `undefined`: nothing. */
  readonly word: (ferret: FerretId, event: WorkRuleEvent) => Promise<string | undefined>;
}

async function hookAsk(deps: HookAskDeps, call: CallContext): Promise<ApiResponse> {
  const ferret = deps.ferretOf(call);
  if (ferret === undefined) throw new ApiError(403, 'only a ferret asks for its own harness hook', 'not_a_ferret');
  const { event } = await parseBody(call.request, WorkRuleRequestSchema);
  if (!deps.knows(ferret)) throw new ApiError(404, 'the daemon holds no such ferret', 'not-found');
  return jsonResponse(hookOutput(event, deps.admit(ferret) ? await deps.word(ferret, event) : undefined));
}

/** `POST /v1/ferrets/hook-ask`, keyed for the manifest. */
export function hookAskRoutes(deps: HookAskDeps): { readonly 'POST /v1/ferrets/hook-ask': RouteHandler } {
  return { 'POST /v1/ferrets/hook-ask': async call => await hookAsk(deps, call) };
}
