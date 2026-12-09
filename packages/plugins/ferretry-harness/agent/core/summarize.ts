import type { ModelRequest, ProviderAdapter, StopReason, SummaryResult, Usage } from '../../contract/index.ts';

const NO_USAGE: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/**
 * `ModeDeps.summarize`: ONE non-streaming model call for a summary, through the same provider adapter (so the same retries as a
 * turn). It reads the stream to its end and returns the whole answer; a provider failure is thrown as the provider threw it.
 */
export async function summarizeWith(
  provider: ProviderAdapter,
  request: ModelRequest,
  signal: AbortSignal,
): Promise<SummaryResult> {
  let text = '';
  let finish: StopReason = 'end';
  let usage = NO_USAGE;
  for await (const event of provider.stream(request, signal)) {
    if (event.type === 'text') text += event.delta;
    else if (event.type === 'usage') usage = event.usage;
    else if (event.type === 'stop') finish = event.reason;
  }
  return { text, finish, usage };
}
