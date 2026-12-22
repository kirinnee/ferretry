import { join } from 'node:path';

/** The repository this test file lives in: the gate under test is its own `release-guards.sh`. */
export const repository = join(import.meta.dir, '../..');

/** What one run of the gate said. */
export interface GateResult {
  readonly status: number;
  readonly err: string;
  readonly out: string;
}

/**
 * Runs the gate over a throwaway checkout WITHOUT blocking the test runner: the files that use it run their tests concurrently
 * (`describe.concurrent`), so the gate runs (each ~1.5 s of bash, yq and jq) overlap on the host's cores instead of queueing.
 * One fixture, one run: a run shared by several fixtures could credit one fixture's finding to another.
 */
export async function gate(directory: string): Promise<GateResult> {
  const child = Bun.spawn(['bash', join(repository, 'scripts/validate/release-guards.sh'), '--root', directory], {
    env: process.env,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { status, err, out };
}

/**
 * The gate's answer for a fixture that must be REFUSED, and that must say each sentence in `messages`: exit 1 alone would also
 * pass for a fixture refused by some other rule.
 */
export async function refusal(directory: string, messages: readonly string[]): Promise<GateResult> {
  if (messages.length === 0 || messages.some(message => message.length === 0)) {
    throw new Error('a refusal names the finding it expects');
  }
  const result = await gate(directory);
  for (const message of messages) {
    if (!result.err.includes(message)) {
      throw new Error(`the gate did not say "${message}" (exit ${String(result.status)}):\n${result.err}`);
    }
  }
  return result;
}
