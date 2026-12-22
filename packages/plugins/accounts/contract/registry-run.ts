import { z } from 'zod';

/**
 * `fy account run npm|docker` (W3-3a): a registry token from an api-key account, in that one program.
 *
 * The ferret names the program, the registry and the arguments, never a token; the answer is the program's masked output,
 * or a sentence saying why nothing ran. https://ferretry-secrets.pages.dev/sign-in/ "In a terminal".
 */
export const REGISTRY_TOOLS = ['npm', 'docker'] as const;
export const RegistryToolSchema = z.enum(REGISTRY_TOOLS);
export type RegistryTool = z.infer<typeof RegistryToolSchema>;

/** The registry a tool talks to when the ferret names none. */
export const DEFAULT_REGISTRY: Readonly<Record<RegistryTool, string>> = {
  npm: 'registry.npmjs.org',
  docker: 'index.docker.io',
};

/**
 * A run's time. ONE cap, as `fy tool run` has: a run answers inside one HTTP request, and the daemon's loopback listener
 * resets a request idle for 255 s (`packages/core/kernel/host/listener.ts`), so the most a caller may ask for stays under it.
 * The kernel's helper channel also refuses a deadline over 600 000 ms; this cap plus the channel's 5 s is far inside that.
 * npm keeps its own 120 s default; docker, whose images are large, runs for the cap unless asked for less.
 */
export const MAX_REGISTRY_RUN_MS = 240_000;
export const DEFAULT_REGISTRY_RUN_MS: Readonly<Record<RegistryTool, number>> = {
  npm: 120_000,
  docker: MAX_REGISTRY_RUN_MS,
};
/** The CLI waits this much longer than the run it asked for, so the daemon's answer (a timeout included) always arrives. */
export const REGISTRY_REQUEST_GRACE_MS = 10_000;

/** What a run that was stopped for its time tells: how long it ran and that its work may be unfinished, in plain words. */
export function registryTimeoutWords(tool: RegistryTool, ranMs: number): string {
  const minutes = Math.round(ranMs / 60_000);
  const unit = minutes === 1 ? 'minute' : 'minutes';
  const work = tool === 'docker' ? 'The push or pull' : 'What npm was doing';
  return `The run was stopped after ${String(minutes)} ${unit}. ${work} may be incomplete.`;
}

const HOST = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::[0-9]{1,5})?$/u;

export const RegistryRunRequestSchema = z.strictObject({
  tool: RegistryToolSchema,
  /** A registry host such as ghcr.io. It must be one of the account's sites; absent is the tool's own default. */
  registry: z.string().toLowerCase().regex(HOST, 'a registry host like ghcr.io').optional(),
  args: z.array(z.string().min(1).max(4_096)).max(60).readonly(),
  timeoutMs: z.number().int().min(1_000).max(MAX_REGISTRY_RUN_MS).optional(),
});
export type RegistryRunRequest = z.infer<typeof RegistryRunRequestSchema>;

/** What a run answers. Output is masked; there is no field that could hold a token. */
export const RegistryRunResultSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('ran'),
    outcome: z.enum(['exited', 'timeout', 'spawn_failed']),
    exitCode: z.number().int().optional(),
    stdout: z.string(),
    stderr: z.string(),
    truncated: z.boolean(),
    /** The account's label, so the ferret can say whose registry login it used. */
    account: z.string(),
  }),
  /** The owner has a request open for this run; call again after they answer. */
  z.strictObject({ status: z.literal('waiting'), request: z.string(), why: z.string() }),
  z.strictObject({ status: z.literal('refused'), why: z.string() }),
]);
export type RegistryRunResult = z.infer<typeof RegistryRunResultSchema>;
