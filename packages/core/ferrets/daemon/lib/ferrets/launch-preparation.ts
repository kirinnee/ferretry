import type { ChildEnvironment, InstructionEntry } from '@ferretry/kernel/contract';
import { err, ok, type Result } from '@ferretry/std';
import {
  LaunchRefusal,
  type Harness,
  type LaunchPart,
  type LaunchPartSource,
  type LaunchSpec,
  type StartFailure,
} from '../../../contract/index.ts';
import type { issueToken } from '../tokens/tokens.ts';

/** A replacement's checked environment stays sealed until the runner spends it; no launch credential is rotated yet. */
export interface PreparedLaunch {
  readonly harness: Harness;
  readonly spec: LaunchSpec;
  readonly env: ChildEnvironment;
  readonly issued: ReturnType<typeof issueToken>;
  /** The Vault admitted a program for this handle's secrets (the launch referenced some): asked again at the final start. */
  readonly admitted?: true;
}

/** The program a launch runs, as the harness says NOW (its binary); `''` when it cannot say, which a program-limited secret fails closed on. */
export const harnessProgram = async (harness: Pick<Harness, 'discover'>): Promise<string> =>
  await harness.discover().then(
    found => (found.found ? found.binary : ''),
    () => '',
  );

export async function prepareLaunchHome(harness: Harness, spec: LaunchSpec): Promise<Result<void, StartFailure>> {
  try {
    await harness.prepareHome(spec);
    return ok(undefined);
  } catch (error) {
    return err({
      code: 'failed',
      reason:
        error instanceof LaunchRefusal
          ? error.message
          : `the ${spec.harness} harness could not prepare this ferret's home, so it was not started`,
    });
  }
}

/** Optional additions may fail; a required launch part's refusal stops the launch. */
export async function collectLaunchParts(
  sources: readonly LaunchPartSource[],
  base: Omit<LaunchSpec, 'parts'>,
): Promise<Result<readonly LaunchPart[], StartFailure>> {
  const answers = await Promise.all(
    sources.map(async source => {
      try {
        return { ok: true as const, parts: await source.parts(base) };
      } catch (error) {
        return { ok: false as const, required: source.required === true, error };
      }
    }),
  );
  const refused = answers.find(answer => !answer.ok && answer.required);
  if (refused !== undefined && !refused.ok)
    return err({
      code: 'failed',
      reason:
        refused.error instanceof LaunchRefusal
          ? refused.error.message
          : 'a part of this launch that must be checked could not be read, so the ferret was not started',
    });
  const first = answers.flatMap(answer => (answer.ok ? answer.parts : []));
  // A source whose words depend on a switch another source set answers again, now seeing what all of them said. It is only an
  // addition: when it fails it is skipped, like an optional source.
  const later = await Promise.all(
    sources.map(async (source, at) => {
      if (source.after === undefined || !answers[at]?.ok) return [];
      try {
        return await source.after(base, first);
      } catch {
        return [];
      }
    }),
  );
  return ok(
    instructionsOnce(answers.flatMap((answer, at) => [...(answer.ok ? answer.parts : []), ...(later[at] ?? [])])),
  );
}

/**
 * One copy of an instruction text: when two instruction parts hold the same words (a profile item whose text is also in the
 * Global lessons document, say), only the LAST stands, so the person's own rules keep their place at the end and nothing is
 * said twice. Compared by trimmed text; every other kind of part, and the order of the rest, is untouched.
 */
function instructionsOnce(parts: readonly LaunchPart[]): readonly LaunchPart[] {
  const text = (part: LaunchPart): string | undefined => (part.kind === 'instruction' ? part.text.trim() : undefined);
  return parts.filter((part, at) => {
    const own = text(part);
    return own === undefined || !parts.slice(at + 1).some(later => text(later) === own);
  });
}

/**
 * The plugins whose texts THIS ferret is not given (a mode of theirs is off for it), asked of every launch source that says so (`without`), and
 * the variants to judge again against. Empty (the usual case, and every source failing): `undefined`, so the texts are the ones judged at the boot.
 */
export async function withoutFor(
  ports: {
    launchParts(): readonly LaunchPartSource[];
    instructionVariants?():
      | { readonly variants: readonly InstructionEntry[]; readonly runs: readonly string[] }
      | undefined;
  },
  record: { readonly id: string; readonly role: string },
): Promise<
  | {
      readonly variants: readonly InstructionEntry[];
      readonly runs: readonly string[];
      readonly without: readonly string[];
    }
  | undefined
> {
  const known = ports.instructionVariants?.();
  if (known === undefined) return undefined;
  const answers = await Promise.all(
    ports
      .launchParts()
      .map(async source => (await source.without?.({ ferret: record.id, role: record.role }).catch(() => [])) ?? []),
  );
  const without = [...new Set(answers.flat())];
  return without.length === 0 ? undefined : { ...known, without };
}
