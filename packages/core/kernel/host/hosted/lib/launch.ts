import { z } from 'zod';
import type {
  BuildHash,
  ProcessEpoch,
  ProcessIdentity,
  ProcessInstance,
  ProcessKind,
} from '../../../contract/bus/index.ts';
import type { PluginId } from '../../../contract/ids.ts';
import type { HostedKind } from './kinds.ts';
import type { Launched } from './hello.ts';

/**
 * How a hosted process is started: one argv, one sealed environment, and whether it runs in a slice. This is a PLAN
 * (pure); the adapter starts it. The process learns who it is from ONE environment variable the host wrote
 * ({@link HOSTED_ENVIRONMENT}); it repeats that in its hello, and the host checks the hello against what it launched.
 */
export const HOSTED_ENVIRONMENT = 'FYD_HOSTED';

const launchedSchema = z.strictObject({
  kind: z.string().min(1),
  owner: z.string().min(1),
  instance: z.string().min(1),
  epoch: z.number().int().positive(),
  build: z.string().regex(/^[0-9a-f]{64}$/u),
});

export function encodeLaunched(launched: Launched): string {
  const { kind, owner, instance, epoch } = launched.identity;
  return JSON.stringify({ kind, owner, instance, epoch, build: launched.build });
}

/** What a started process reads of the environment: its identity and build, or the sentence why it cannot start. */
export function decodeLaunched(
  text: string | undefined,
): { readonly ok: true; readonly launched: Launched } | { readonly ok: false; readonly sentence: string } {
  if (text === undefined)
    return { ok: false, sentence: 'This program is started by the daemon and has no identity to run as.' };
  let parsed: z.ZodSafeParseResult<z.infer<typeof launchedSchema>>;
  try {
    parsed = launchedSchema.safeParse(JSON.parse(text));
  } catch {
    return { ok: false, sentence: 'The identity the daemon gave this process could not be read.' };
  }
  if (!parsed.success) return { ok: false, sentence: 'The identity the daemon gave this process could not be read.' };
  const value = parsed.data;
  const identity: ProcessIdentity = {
    kind: value.kind as ProcessKind,
    owner: value.owner as PluginId,
    instance: value.instance as ProcessInstance,
    epoch: value.epoch as ProcessEpoch,
  };
  return { ok: true, launched: { identity, build: value.build as BuildHash } };
}

export type Confinement =
  /** Inside a transient systemd scope in its own slice, with the kind's limits. */
  | { readonly kind: 'scope'; readonly slice: string }
  /** Not confined, and the one sentence that says why (shown by the doctor). */
  | { readonly kind: 'none'; readonly sentence: string };

export interface LaunchInput {
  readonly kind: HostedKind;
  readonly launched: Launched;
  /** The program to start before the kind's word: `[<absolute fyd>]`, or `[bun, <fyd.ts>]` from source. */
  readonly executable: readonly string[];
  readonly product: string;
  readonly platform: NodeJS.Platform;
  /** Whether the user's systemd manager was PROVEN to take this scope (the adapter probes it); never assumed. */
  readonly userManager: boolean;
  /** The environment the child gets besides its identity: the host's sealed base, and on Linux the two manager names. */
  readonly environment: Readonly<Record<string, string>>;
}

export interface LaunchPlan {
  /** The exact hosted executable before the kind's word or any scope wrapper; used for independent hashing. */
  readonly executable: readonly string[];
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly confinement: Confinement;
}

/** A unit name may hold only letters, digits and `_`; the product's own spelling is made to fit. */
export const sliceName = (product: string, slice: string): string =>
  `${product.replace(/[^A-Za-z0-9_]/gu, '_')}_${slice}.slice`;

/** The `systemd-run` words that put `argv` in its scope: the slice, then the kind's four properties (S4's numbers). */
export function scopeCommand(input: Pick<LaunchInput, 'kind' | 'product'>): readonly string[] {
  const { kind } = input;
  return [
    'systemd-run',
    '--user',
    '--scope',
    '--quiet',
    '--collect',
    `--slice=${sliceName(input.product, kind.slice)}`,
    `--property=MemoryHigh=${kind.memoryHighBytes}`,
    `--property=MemoryMax=${kind.memoryMaxBytes}`,
    `--property=TasksMax=${kind.tasksMax}`,
    `--property=CPUWeight=${kind.cpuWeight}`,
    '--',
  ];
}

/** Why a process runs without a slice here. macOS is a stub on purpose: no launchd path is built yet. */
export function unconfinedSentence(platform: NodeJS.Platform): string {
  if (platform === 'linux')
    return "limits not enforced: the user's systemd manager did not take a scope, so the host runs without a memory cap.";
  if (platform === 'darwin')
    return 'limits not enforced: macOS has no slice here yet (a launchd path is not built), so the host runs without a memory cap.';
  return `limits not enforced: ${platform} has no slice support, so the host runs without a memory cap.`;
}

export function planLaunch(input: LaunchInput): LaunchPlan {
  const own = [...input.executable, input.kind.word];
  const env = { ...input.environment, [HOSTED_ENVIRONMENT]: encodeLaunched(input.launched) };
  if (input.platform === 'linux' && input.userManager)
    return {
      executable: [...input.executable],
      argv: [...scopeCommand(input), ...own],
      env,
      confinement: { kind: 'scope', slice: sliceName(input.product, input.kind.slice) },
    };
  return {
    executable: [...input.executable],
    argv: own,
    env,
    confinement: { kind: 'none', sentence: unconfinedSentence(input.platform) },
  };
}
