import { defineConfig, defineState, type Loosens } from '@ferretry/kernel/contract';
import { z } from 'zod';

export const DSH = 'dsh';

/** The one dsh release Ferretry runs (`@deepseek-ai/dsh`, a developer preview: its ACP surface may change between builds, so it is pinned exactly). */
export const DSH_VERSION = '0.2.2-rc.5';

/**
 * The Node release dsh runs on. dsh's native addon finds private Node internals by symbol, and the nixpkgs Node does not expose
 * them (every profile crashes at boot), so dsh gets the official nodejs.org build, pinned, and no other Node.
 */
export const DSH_NODE_VERSION = '24.23.0';
/** The only host the pinned Node release is served from; the only network this plugin may touch. */
export const DSH_NODE_HOST = 'nodejs.org';

/** The one variable a DeepSeek login carries; its value is only ever a `${secret:DEEPSEEK_API_KEY}` reference. */
export const DSH_API_KEY_VARIABLE = 'DEEPSEEK_API_KEY';

export const HarnessConfigSchema = z.strictObject({
  /** An absolute path to the Node that runs dsh, instead of the pinned one Ferretry installs. */
  node: z.string().min(1).optional(),
  /** An absolute path to dsh's `lib/bin.js`, instead of the pinned install's. */
  entry: z.string().min(1).optional(),
  /** `skip` takes the agent's one-time allow for every request (never an always-allow); `auto` asks a person each time. */
  permissionMode: z.enum(['auto', 'skip']).default('skip'),
});
export type HarnessConfig = z.output<typeof HarnessConfigSchema>;
const loosens: Loosens<HarnessConfig> = (before, after) => [
  ...(before?.node === after?.node && before?.entry === after?.entry
    ? []
    : ['agents now launch a different dsh program']),
  ...(before?.permissionMode === 'auto' && (after?.permissionMode ?? 'skip') === 'skip'
    ? ['agents now skip dsh permission prompts']
    : []),
];
export const DSH_CONFIG = defineConfig({
  file: 'harness-dsh.yaml',
  schema: HarnessConfigSchema,
  axis: 'configure',
  loosens,
});
export const DSH_HOMES = defineState({ name: 'agentHomes', path: 'agent-homes/*', store: 'opaque', format: 1 });

/** A dsh session id as `session/resume` takes it: one plain token. */
export const DSH_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
