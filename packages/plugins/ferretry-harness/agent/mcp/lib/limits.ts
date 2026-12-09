import { APP_CALL_TIMEOUT_MS, MAX_APP_BYTES, MAX_APP_CALL_BYTES } from '../../../contract/index.ts';
import type { McpLimits } from './types.ts';

/** MCP Apps 2026-01-26 (app-initiated calls): 30 s per call, 10 MB per result (the contract owns both numbers). */
const DEFAULT_LIMITS: McpLimits = {
  appCallTimeoutMs: APP_CALL_TIMEOUT_MS,
  appCallMaxResultBytes: MAX_APP_CALL_BYTES,
  modelCallTimeoutMs: 120_000,
  connectTimeoutMs: 20_000,
  resourceTimeoutMs: 15_000,
  maxAppBytes: MAX_APP_BYTES,
  maxModelResultChars: 100_000,
  maxToolsPerServer: 500,
};

export const limitsOf = (override: Partial<McpLimits> | undefined): McpLimits => ({ ...DEFAULT_LIMITS, ...override });

/** A model tool name is `[A-Za-z0-9_-]{1,64}` on every wire this agent speaks. */
export const MAX_TOOL_NAME = 64;
export const MAX_DESCRIPTION_CHARS = 4_000;
