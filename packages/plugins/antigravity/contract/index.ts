import { defineConfig, defineState, type Loosens } from '@ferretry/kernel/contract';
import { z } from 'zod';

export const ANTIGRAVITY = 'antigravity';

/**
 * A file written while Antigravity still had an `acp` switch says `acp: …`: the key is dropped when the file is read (nothing is
 * converted; a ferret already created on ACP keeps its runner in its own record), and every other unknown key is still refused.
 * Which route a NEW ferret takes now comes from its runtime's `channel` (`runnerFor`), never from this file.
 */
const withoutOldAcpSwitch = (input: unknown): unknown => {
  if (typeof input !== 'object' || input === null || !('acp' in input)) return input;
  const { acp: _dropped, ...rest } = input as Record<string, unknown>;
  return rest;
};

export const HarnessConfigSchema = z.preprocess(
  withoutOldAcpSwitch,
  z.strictObject({
    binary: z.string().min(1).optional(),
    permissionMode: z.enum(['auto', 'skip']).default('skip'),
  }),
);
export type HarnessConfig = z.output<typeof HarnessConfigSchema>;
const loosens: Loosens<HarnessConfig> = (before, after) => [
  ...(before?.binary === after?.binary ? [] : ['agents now launch a different Antigravity program']),
  ...(before?.permissionMode === 'auto' && (after?.permissionMode ?? 'skip') === 'skip'
    ? ['agents now skip Antigravity permission prompts']
    : []),
];

/**
 * Where agy 1.5.32 keeps its sign-in token under its `$HOME` when there is no keyring (measured live, 2026-12-18): the `-unified`
 * file, read only while the empty marker {@link ANTIGRAVITY_UNIFIED_MARKER} exists beside `.gemini`. Only the names are known here:
 * no file's contents are ever read.
 */
export const ANTIGRAVITY_TOKEN_FILE = '.gemini/antigravity-cli/antigravity-oauth-token-unified';
export const ANTIGRAVITY_UNIFIED_MARKER = '.gemini/antigravity-unified-session';

export const ANTIGRAVITY_CONFIG = defineConfig({
  file: 'harness-antigravity.yaml',
  schema: HarnessConfigSchema,
  axis: 'configure',
  loosens,
});
export const ANTIGRAVITY_HOMES = defineState({ name: 'agentHomes', path: 'agent-homes/*', store: 'opaque', format: 1 });

/** The one host the pinned release is fetched from, and the bucket path every pinned URL sits under (`scripts/local/pin-agy.ts` refuses any other). */
export const ANTIGRAVITY_RELEASE_HOST = 'storage.googleapis.com';
export const ANTIGRAVITY_RELEASE_BUCKET = 'antigravity-public/antigravity-cli';

export * from './sign-in.ts';
export * from './usage.ts';
