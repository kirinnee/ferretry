import { defineConfig, defineState, type Loosens } from '@ferretry/kernel/contract';
import { z } from 'zod';

export const KIRO = 'kiro';

/** The one host Kiro's official releases are served from; the only network this plugin may touch. */
export const KIRO_RELEASE_HOST = 'prod.download.cli.kiro.dev';

/**
 * A file written while Kiro had an `acp: true` switch still says `acp: …`: the key is dropped when the file is read (nothing is
 * converted, owner: no back-compat) and every other unknown key is still refused. Which route a ferret takes is now its runtime's
 * `channel` (docs/reply-streaming.md), so a person who had `acp: true` sets `channel: protocol` on the runtime instead.
 */
const withoutOldAcpFlag = (input: unknown): unknown => {
  if (typeof input !== 'object' || input === null || !('acp' in input)) return input;
  const { acp: _dropped, ...rest } = input as Record<string, unknown>;
  return rest;
};

export const HarnessConfigSchema = z.preprocess(
  withoutOldAcpFlag,
  z.strictObject({
    binary: z.string().min(1).optional(),
    permissionMode: z.enum(['auto', 'skip']).default('skip'),
    /** Kiro loads a folder's own hooks and MCP servers once its workspace is trusted: that is the owner's separate decision, never implied by the permission mode. */
    trustWorkspace: z.boolean().default(false),
    /**
     * Whose Kiro sign-in a ferret spends. `api-key` (default): a Kiro API-key login in Logins. `host`: the sign-in the owner made
     * once on this machine with `kiro-cli login` (Google, GitHub, AWS…) — shared in place, never copied, so Kiro has no login record
     * and exactly one runtime (the machine sign-in kind Antigravity also uses).
     */
    signIn: z.enum(['api-key', 'host']).default('api-key'),
    /** With `signIn: host`: the folder that holds `kiro-cli/` (the host's XDG data home). Absent: `<home>/.local/share`. */
    hostDataHome: z
      .string()
      .regex(/^\/(?:[A-Za-z0-9_. -]+\/)*[A-Za-z0-9_. -]+$/u)
      .optional(),
  }),
);
export type HarnessConfig = z.output<typeof HarnessConfigSchema>;
const loosens: Loosens<HarnessConfig> = (before, after) => [
  ...(before?.binary === after?.binary ? [] : ['agents now launch a different Kiro program']),
  ...(before?.permissionMode === 'auto' && (after?.permissionMode ?? 'skip') === 'skip'
    ? ['agents now skip Kiro permission prompts']
    : []),
  ...((before?.signIn ?? 'api-key') !== 'host' && after?.signIn === 'host'
    ? ['agents now spend this machine\u2019s own Kiro sign-in']
    : []),
  ...(after?.signIn === 'host' && before?.signIn === 'host' && before.hostDataHome !== after.hostDataHome
    ? ['agents now spend the Kiro sign-in kept in a different folder']
    : []),
  ...(before?.trustWorkspace !== true && after?.trustWorkspace === true
    ? ['agents now trust every folder they open in Kiro, so its own hooks and MCP servers run unasked']
    : []),
];
export const KIRO_CONFIG = defineConfig({
  file: 'harness-kiro.yaml',
  schema: HarnessConfigSchema,
  axis: 'configure',
  loosens,
});
export const KIRO_HOMES = defineState({ name: 'agentHomes', path: 'agent-homes/*', store: 'opaque', format: 1 });

/** A Kiro session id as `--resume-id` takes it: one plain token that can never read as a flag. */
export const KIRO_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;

export * from './sign-in.ts';
