import { type ContextAnalysis, ContextAnalysisSchema, type ContextScope } from '../../../contract/index.ts';
import type { UsageClient } from '../../shell.ts';

/**
 * One read of `GET /v1/ferrets/:ferretId/context`. The scope and a recompute travel as query values; the answer is parsed
 * against the contract, so a daemon that sends another shape is an error the panel can say, never a half-drawn page.
 */
export const fetchContext = async (
  client: UsageClient,
  ferret: string,
  scope: ContextScope,
  fresh: boolean,
  signal?: AbortSignal,
): Promise<ContextAnalysis> =>
  ContextAnalysisSchema.parse(
    await client.call('GET /v1/ferrets/:ferretId/context', {
      params: { ferretId: ferret },
      query: { scope, ...(fresh ? { fresh: '1' } : {}) },
      // The panel reads on its own when it opens: an unlock prompt waits for something the person does.
      quiet: true,
      ...(signal === undefined ? {} : { signal }),
    }),
  );
