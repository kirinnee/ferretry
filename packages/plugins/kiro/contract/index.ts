import { defineConfig, definePort, defineState, type Loosens } from '@ferretry/kernel/contract';
import { z } from 'zod';

export const KIRO = 'kiro';

/** The one host Kiro's official releases are served from; the only network this plugin may touch. */
export const KIRO_RELEASE_HOST = 'prod.download.cli.kiro.dev';

export const HarnessConfigSchema = z.strictObject({
  binary: z.string().min(1).optional(),
  permissionMode: z.enum(['auto', 'skip']).default('skip'),
  /** Kiro loads a folder's own hooks and MCP servers once its workspace is trusted: that is the owner's separate decision, never implied by the permission mode. */
  trustWorkspace: z.boolean().default(false),
  /**
   * Run Kiro as an ACP agent (`kiro-cli acp`) on the ACP runner instead of in a pane: a real chat transcript and native streaming, and
   * no terminal. OFF until an owner turns it on, because it was only ever run against fixtures (no Kiro is installed where it was
   * built) and because the ACP route cannot pass `--trust-workspace` either way: Kiro's documented ACP default trusts the folder.
   */
  acp: z.boolean().default(false),
});
export type HarnessConfig = z.output<typeof HarnessConfigSchema>;
const loosens: Loosens<HarnessConfig> = (before, after) => [
  ...(before?.binary === after?.binary ? [] : ['agents now launch a different Kiro program']),
  ...(before?.permissionMode === 'auto' && (after?.permissionMode ?? 'skip') === 'skip'
    ? ['agents now skip Kiro permission prompts']
    : []),
  ...(before?.trustWorkspace !== true && after?.trustWorkspace === true
    ? ['agents now trust every folder they open in Kiro, so its own hooks and MCP servers run unasked']
    : []),
  ...(before?.acp !== true && after?.acp === true
    ? ['agents now run Kiro over ACP, which trusts every folder they open (its own hooks and MCP servers run unasked)']
    : []),
];
export const KIRO_CONFIG = defineConfig({
  file: 'harness-kiro.yaml',
  schema: HarnessConfigSchema,
  axis: 'configure',
  loosens,
});
/** What Kiro tells other plugins: one read, so MCP can say whether a `kiro-cli chat` launch trusts the folder it opens. */
export interface KiroApi {
  /** Whether `trustWorkspace` is on in `harness-kiro.yaml`, so a chat launch carries `--trust-workspace`. */
  trustsWorkspace(): boolean;
}
export const KiroPort = definePort<KiroApi>('kiro');
export const KIRO_HOMES = defineState({ name: 'agentHomes', path: 'agent-homes/*', store: 'opaque', format: 1 });

/** A Kiro session id as `--resume-id` takes it: one plain token that can never read as a flag. */
export const KIRO_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;
