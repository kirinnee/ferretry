import {
  ApiError,
  type CallContext,
  decodeParameter,
  jsonResponse,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import {
  type SpeedupProvider,
  SpeedupProviderSchema,
  type SpeedupsView,
  type SpeedupTestResult,
} from '../../contract/index.ts';

/**
 * Speed-ups: whether each optional provider key is set, and a Test that proves one works. NEITHER ROUTE TAKES OR
 * RETURNS A KEY: a key goes in through the Vault's secret route. The status read is a NAME lookup (S168); the Test
 * asks the Vault's outbound holder to spend the key once and answers with a code and a fixed sentence.
 */
export interface SpeedupsSubsystem {
  view(): Promise<SpeedupsView>;
  test(provider: SpeedupProvider): Promise<SpeedupTestResult>;
}

function pathProvider(call: CallContext): SpeedupProvider {
  const parsed = SpeedupProviderSchema.safeParse(decodeParameter(call.params.get('provider') ?? ''));
  if (!parsed.success) throw new ApiError(404, 'there is no speed-up provider by that name', 'unknown_provider');
  return parsed.data;
}

export function speedupRoutes(speedups: SpeedupsSubsystem): {
  readonly 'GET /v1/speedups': RouteHandler;
  readonly 'POST /v1/speedups/:provider/test': RouteHandler;
} {
  return {
    'GET /v1/speedups': async () => jsonResponse(await speedups.view()),
    'POST /v1/speedups/:provider/test': async call => jsonResponse(await speedups.test(pathProvider(call))),
  };
}
