import type { Message, ModelInfo, Part, Tokens } from '../../../agent/modes/strict/model.ts';
import type { SummaryReply, SummaryRequest } from '../../../agent/modes/strict/compaction/compact.ts';

export const MODEL: ModelInfo = {
  apiId: 'claude-opus-5-5',
  providerId: 'anthropic',
  limit: { context: 200_000, output: 32_000 },
};

export const tokens = (input: number, output = 0, cacheRead = 0, cacheWrite = 0, reasoning = 0): Tokens => ({
  input,
  output,
  reasoning,
  cache: { read: cacheRead, write: cacheWrite },
});

export const text = (value: string): Part => ({ type: 'text', text: value });

/** A string that estimates to exactly `n` tokens (4 characters each). */
export const ofTokens = (n: number): string => 'x'.repeat(n * 4);

export const user = (id: string, body: string, agent = 'build'): Message => ({
  id,
  role: 'user',
  agent,
  parts: [text(body)],
});

export const tool = (callId: string, name: string, output: string, extra: { compactedAt?: number } = {}): Part => ({
  type: 'tool',
  tool: name,
  callId,
  input: { path: callId },
  state: { status: 'completed', output, ...extra },
});

export const assistant = (
  id: string,
  parts: readonly Part[],
  opts: { agent?: string; tokens?: Tokens; summary?: boolean } = {},
): Message => ({
  id,
  role: 'assistant',
  agent: opts.agent ?? 'build',
  parts,
  ...(opts.tokens === undefined ? {} : { tokens: opts.tokens }),
  ...(opts.summary === undefined ? {} : { summary: opts.summary }),
});

export const FILLED = '## Objective\n- keep going\n\n## Next Move\n1. (none)';

export interface FakeProvider {
  readonly requests: SummaryRequest[];
  readonly summarize: (request: SummaryRequest, signal: AbortSignal) => Promise<SummaryReply>;
}

/** A provider that answers each call with the next scripted step: a reply, or an Error to throw. */
export const fakeProvider = (
  script: readonly (SummaryReply | Error)[] = [{ text: FILLED, finish: 'stop' }],
): FakeProvider => {
  const requests: SummaryRequest[] = [];
  let call = 0;
  return {
    requests,
    summarize: request => {
      requests.push(request);
      const step = script[Math.min(call++, script.length - 1)];
      if (step === undefined) return Promise.reject(new Error('empty script'));
      return step instanceof Error ? Promise.reject(step) : Promise.resolve(step);
    },
  };
};

export const requestTokens = (request: SummaryRequest): number =>
  request.messages.reduce((sum, message) => sum + Math.round(message.content.length / 4), 0);

export const signal = (): AbortSignal => new AbortController().signal;
