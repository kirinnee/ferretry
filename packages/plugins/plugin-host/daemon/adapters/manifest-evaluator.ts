import type { SpawnPort, SpawnResult } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';
import { z } from 'zod';
import { prepareManifest } from '../lib/manifest-source.ts';
import type { Evaluated, ManifestEvaluator } from '../lib/ports.ts';
import type { RuntimePrograms } from './programs.ts';

const AnswerSchema = z.union([
  z.strictObject({ ok: z.literal(true), manifest: z.unknown() }),
  z.strictObject({ ok: z.literal(false), error: z.string() }),
]);

/** The programs Bun is asked to run, as `kernel.spawn` names them in `permissions.spawn`. */
export const BUN = 'bun';
/** No installing anything from the network on a plugin's behalf, ever. */
export const BUN_FLAGS = ['--no-install', 'run'] as const;

/**
 * Reads `manifest.ts` as data: first PROVES the text holds only literals and the SDK's builders (so nothing the author
 * wrote can run), then hands the expression to a child process that evaluates it in a context with nothing but those
 * builders, under a time limit. The daemon never imports the plugin's file.
 */
export class BunManifestEvaluator implements ManifestEvaluator {
  constructor(
    private readonly spawn: SpawnPort,
    private readonly programs: RuntimePrograms,
  ) {}

  async evaluate(source: string): Promise<Evaluated> {
    const prepared = prepareManifest(source);
    if ('problem' in prepared) return { ok: false, error: prepared.problem };
    let result: SpawnResult;
    try {
      const { evaluate } = await this.programs.paths();
      result = await this.spawn.run(BUN, [...BUN_FLAGS, evaluate], {
        stdin: prepared.expression,
        timeout: seconds(10),
        maxBytes: 2 * 1024 * 1024,
        sealed: true,
      });
    } catch (error) {
      // Bun missing, or a limit refused: the owner reads this on the review, so it says what to do.
      return {
        ok: false,
        error: `the manifest reader could not run (is \`bun\` installed and on the daemon's PATH?): ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (result.exitCode !== 0)
      return {
        ok: false,
        error: `the manifest reader ended with ${result.exitCode === null ? (result.signal ?? 'a signal') : `exit ${String(result.exitCode)}`}`,
      };
    try {
      const answer = AnswerSchema.parse(JSON.parse(result.stdout.trim()));
      return answer.ok ? { ok: true, manifest: answer.manifest } : { ok: false, error: answer.error };
    } catch {
      return { ok: false, error: 'the manifest reader gave an answer that is not JSON' };
    }
  }
}
