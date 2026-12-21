import type { ContextEvent } from '@ferretry/plugin-conversation/contract';
import type { AnalyticsPricingRate, AnalyticsPricingRates } from '../../contract/index.ts';

/** The clock the fixtures run on: seconds from a fixed start, as the ISO instant a transcript writes. */
export const T0 = Date.UTC(2026, 11, 20, 9, 0, 0);
export const at = (seconds: number): string => new Date(T0 + seconds * 1_000).toISOString();

const rates = (patch: Partial<AnalyticsPricingRates>): AnalyticsPricingRates => ({
  input: 3_000_000,
  output: 15_000_000,
  cachedInput: 300_000,
  cacheWrite: null,
  cacheWrite5m: 3_750_000,
  cacheWrite1h: 6_000_000,
  reasoning: null,
  image: null,
  tool: null,
  ...patch,
});

const entry = (
  modelId: string,
  provider: AnalyticsPricingRate['provider'],
  patch: Partial<AnalyticsPricingRates>,
  window: { validFrom: string; validThrough: string | null } = {
    validFrom: '2026-01-01T00:00:00Z',
    validThrough: null,
  },
): AnalyticsPricingRate => ({
  pricingKey: `${provider}:${modelId}@${window.validFrom}`,
  modelId,
  aliases: [],
  provider,
  currency: 'USD',
  rates: rates(patch),
  source: { kind: 'manual' },
  verifiedAt: '2026-01-01T00:00:00Z',
  lastSyncedAt: null,
  ...window,
});

/** Invented prices (not any vendor's): enough to tell every part of a call's cost apart. */
export const CATALOG: readonly AnalyticsPricingRate[] = [
  entry('sonnet-x', 'anthropic', {}),
  entry('opus-x', 'anthropic', { input: 15_000_000, output: 75_000_000, cachedInput: 1_500_000 }),
  entry('gpt-x', 'openai', {
    input: 1_000_000,
    output: 8_000_000,
    cachedInput: 100_000,
    cacheWrite: 1_250_000,
    reasoning: 8_000_000,
  }),
  entry('gpt-noreason', 'openai', { reasoning: null }),
  entry('old-x', 'anthropic', {}, { validFrom: '2025-01-01T00:00:00Z', validThrough: '2025-12-31T00:00:00Z' }),
];

type Usage = Extract<ContextEvent, { kind: 'usage' }>;

const place = (seconds: number, offset: number) => ({ at: at(seconds), offset, length: 100 });

/** A model request as the Conversation read states it: `input` is the uncached part. */
export const usage = (seconds: number, extra: Partial<Usage> = {}): Usage => ({
  kind: 'usage',
  ...place(seconds, seconds * 1_000),
  model: 'sonnet-x',
  input: 100,
  output: 200,
  cacheRead: 9_000,
  cacheWrite: 0,
  cacheWrite5m: 0,
  cacheWrite1h: 0,
  reasoning: 0,
  contextTokens: 9_100,
  contextWindow: 200_000,
  ...(extra.cachePolicy === 'read-only' ? { sessionTotal: seconds * 1020 } : {}),
  ...extra,
});

export const message = (
  seconds: number,
  role: 'user' | 'assistant',
  bytes: number,
  harness = false,
): Extract<ContextEvent, { kind: 'message' }> => ({
  kind: 'message',
  ...place(seconds, seconds * 1_000),
  role,
  bytes,
  harness,
});

export const call = (
  seconds: number,
  callId: string,
  tool: string,
  target?: string,
  inputBytes = 80,
  key?: string,
  more: { file?: string; access?: 'url' | 'command' } = {},
): Extract<ContextEvent, { kind: 'tool-call' }> => ({
  kind: 'tool-call',
  ...place(seconds, seconds * 1_000),
  callId,
  tool,
  inputBytes,
  ...(target === undefined ? {} : { target }),
  ...(key === undefined ? {} : { key }),
  ...more,
});

export const result = (
  seconds: number,
  callId: string,
  bytes: number,
  isError = false,
): Extract<ContextEvent, { kind: 'tool-result' }> => ({
  kind: 'tool-result',
  ...place(seconds, seconds * 1_000),
  callId,
  bytes,
  isError,
});

export const turn = (
  seconds: number,
  state: 'started' | 'completed' | 'aborted',
): Extract<ContextEvent, { kind: 'turn' }> => ({ kind: 'turn', ...place(seconds, seconds * 1_000), state });

export const compaction = (
  seconds: number,
  extra: Partial<Extract<ContextEvent, { kind: 'compaction' }>> = {},
): Extract<ContextEvent, { kind: 'compaction' }> => ({
  kind: 'compaction',
  ...place(seconds, seconds * 1_000),
  ...extra,
});

export const settings = (
  seconds: number,
  extra: Partial<Extract<ContextEvent, { kind: 'settings' }>> = {},
): Extract<ContextEvent, { kind: 'settings' }> => ({ kind: 'settings', ...place(seconds, seconds * 1_000), ...extra });
