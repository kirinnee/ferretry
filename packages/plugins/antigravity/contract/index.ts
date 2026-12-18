import { defineConfig, defineState, type Loosens } from '@ferretry/kernel/contract';
import { z } from 'zod';

export const ANTIGRAVITY = 'antigravity';
export const HarnessConfigSchema = z.strictObject({
  binary: z.string().min(1).optional(),
  permissionMode: z.enum(['auto', 'skip']).default('skip'),
  /**
   * Run NEW Antigravity ferrets as an ACP agent (`agy acp`) on the ACP runner instead of in a pane: a real chat transcript and
   * native streaming, and no terminal. OFF until an owner turns it on, because it has not been run live (the host Google account
   * answered every prompt with "Verification Required") and because an ACP ferret has no pane to sign in from. The choice is
   * made once per ferret, when it is created, and kept in its record: turning this on or off changes only ferrets created after.
   */
  acp: z.boolean().default(false),
});
export type HarnessConfig = z.output<typeof HarnessConfigSchema>;
const loosens: Loosens<HarnessConfig> = (before, after) => [
  ...(before?.binary === after?.binary ? [] : ['agents now launch a different Antigravity program']),
  ...(before?.permissionMode === 'auto' && (after?.permissionMode ?? 'skip') === 'skip'
    ? ['agents now skip Antigravity permission prompts']
    : []),
  ...(before?.acp !== true && after?.acp === true
    ? ['new Antigravity agents now run over ACP, which has not been run live and has no terminal to sign in from']
    : []),
];

/** Where agy keeps its sign-in token under its `$HOME` when there is no keyring (measured on agy 1.5.24). */
export const ANTIGRAVITY_TOKEN_FILE = '.gemini/antigravity-cli/antigravity-oauth-token';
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
