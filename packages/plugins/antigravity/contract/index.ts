import { defineConfig, defineState, type Loosens } from '@ferretry/kernel/contract';
import { z } from 'zod';

export const ANTIGRAVITY = 'antigravity';
export const HarnessConfigSchema = z.strictObject({
  binary: z.string().min(1).optional(),
  permissionMode: z.enum(['auto', 'skip']).default('skip'),
});
export type HarnessConfig = z.output<typeof HarnessConfigSchema>;
const loosens: Loosens<HarnessConfig> = (before, after) => [
  ...(before?.binary === after?.binary ? [] : ['agents now launch a different Antigravity program']),
  ...(before?.permissionMode === 'auto' && (after?.permissionMode ?? 'skip') === 'skip'
    ? ['agents now skip Antigravity permission prompts']
    : []),
];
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
