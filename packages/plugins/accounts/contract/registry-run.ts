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

const HOST = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::[0-9]{1,5})?$/u;

export const RegistryRunRequestSchema = z.strictObject({
  tool: RegistryToolSchema,
  /** A registry host such as ghcr.io. It must be one of the account's sites; absent is the tool's own default. */
  registry: z.string().toLowerCase().regex(HOST, 'a registry host like ghcr.io').optional(),
  args: z.array(z.string().min(1).max(4_096)).max(200).readonly(),
  timeoutMs: z.number().int().min(1_000).max(600_000).optional(),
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

/** The docker credential helper's call: the run's one-time nonce and the server docker asked about. */
export const RegistryCredentialRequestSchema = z.strictObject({
  nonce: z.string().min(16).max(128),
  serverUrl: z.string().min(1).max(512),
});
export type RegistryCredentialRequest = z.infer<typeof RegistryCredentialRequestSchema>;

/** The helper's answer in docker's own shape. Only the live nonce for that registry ever gets one. */
export const RegistryCredentialSchema = z.strictObject({
  ServerURL: z.string(),
  Username: z.string(),
  Secret: z.string(),
});
export type RegistryCredential = z.infer<typeof RegistryCredentialSchema>;
