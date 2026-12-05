import { defineConfig, defineState, type Loosens } from '@ferretry/kernel/contract';
import { z } from 'zod';

export const COPILOT = 'copilot';

/** The one host Copilot's pinned release is downloaded from (its npm platform package); the only network this plugin may touch. */
export const COPILOT_RELEASE_HOST = 'registry.npmjs.org';

/** The one variable a Copilot login carries; its value is only ever a `${secret:COPILOT_GITHUB_TOKEN}` reference. */
export const COPILOT_TOKEN_VARIABLE = 'COPILOT_GITHUB_TOKEN';

export const HarnessConfigSchema = z.strictObject({
  binary: z.string().min(1).optional(),
  permissionMode: z.enum(['auto', 'skip']).default('skip'),
});
export type HarnessConfig = z.output<typeof HarnessConfigSchema>;
const loosens: Loosens<HarnessConfig> = (before, after) => [
  ...(before?.binary === after?.binary ? [] : ['agents now launch a different Copilot program']),
  ...(before?.permissionMode === 'auto' && (after?.permissionMode ?? 'skip') === 'skip'
    ? ['agents now skip Copilot permission prompts']
    : []),
];
export const COPILOT_CONFIG = defineConfig({
  file: 'harness-copilot.yaml',
  schema: HarnessConfigSchema,
  axis: 'configure',
  loosens,
});
export const COPILOT_HOMES = defineState({ name: 'agentHomes', path: 'agent-homes/*', store: 'opaque', format: 1 });
/** The session a ferret's launch named with `--session-id`; the transcript is read only from that session's folder. */
export const COPILOT_SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
export const COPILOT_SESSIONS = defineState({
  name: 'sessions',
  path: 'sessions/*.json',
  store: 'json',
  format: 1,
  schema: z.strictObject({ format: z.literal(1), session: z.string().regex(COPILOT_SESSION_ID) }),
});
