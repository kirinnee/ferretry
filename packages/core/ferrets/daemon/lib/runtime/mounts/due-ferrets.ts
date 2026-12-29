import {
  ApiError,
  type ApiRequest,
  type CallContext,
  jsonResponse,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import {
  DeletingChoiceSchema,
  type DueFerretsView,
  type DueScope,
  DueScopeSchema,
  type FerretId,
  KeepFerretsSchema,
} from '../../../../contract/index.ts';
import { parseBody } from '../../http/body.ts';

export interface DueFerretsSubsystem {
  readonly list: (scope: DueScope) => Promise<DueFerretsView>;
  /** Every ferret of the scope as it is now. */
  readonly everyOne: (scope: DueScope) => Promise<readonly FerretId[]>;
  readonly set: (ferrets: readonly FerretId[], keep: boolean) => Promise<void>;
  /** The owner's yes on the item that asks; `false` when it is not the one that asks now. */
  readonly begin: (ask: string) => Promise<boolean>;
  readonly never: () => Promise<void>;
}

function scopeOf(request: ApiRequest): DueScope {
  const scope = DueScopeSchema.safeParse(request.query.get('scope')?.[0]);
  if (!scope.success) throw new ApiError(400, 'scope must be due or archived', 'invalid_scope');
  return scope.data;
}

/**
 * Which archived ferrets are due to be deleted, and the owner's Keep. Both presses answer the list after them, so what a second device pressed,
 * or a ferret that is gone already, is seen at once. TWO DOORS: Keep only ever saves something; letting go lets it be deleted, so the manifest
 * asks there for the right `fy purge` asks for. A ferret is refused at both.
 */
export function dueFerretsRoutes(subsystem: DueFerretsSubsystem): {
  readonly 'GET /v1/archived-ferrets': RouteHandler;
  readonly 'POST /v1/archived-ferrets/keep': RouteHandler;
  readonly 'POST /v1/archived-ferrets/let-go': RouteHandler;
  readonly 'POST /v1/archived-ferrets/deleting': RouteHandler;
} {
  const press = async (call: CallContext, keep: boolean) => {
    const { ferrets, scope } = await parseBody(call.request, KeepFerretsSchema);
    await subsystem.set(ferrets === 'all' ? await subsystem.everyOne(scope) : ferrets, keep);
    return jsonResponse(await subsystem.list(scope));
  };
  return {
    'GET /v1/archived-ferrets': async call => jsonResponse(await subsystem.list(scopeOf(call.request))),
    'POST /v1/archived-ferrets/keep': async call => await press(call, true),
    'POST /v1/archived-ferrets/let-go': async call => await press(call, false),
    'POST /v1/archived-ferrets/deleting': async call => {
      const said = await parseBody(call.request, DeletingChoiceSchema);
      if (said.choice === 'never') await subsystem.never();
      else if (!(await subsystem.begin(said.ask)))
        throw new ApiError(
          409,
          'This item does not ask any more, so nothing has begun. Open the newest one.',
          'ask_changed',
        );
      return jsonResponse(await subsystem.list('due'));
    },
  };
}
