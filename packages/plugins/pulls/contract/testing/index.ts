/**
 * `@ferretry/plugin-pulls/contract/testing` (§7.8): what a plugin that CONSUMES Pulls tests against, without booting it.
 *
 * `fakeCiRuns` is Warden's way to a `ciRuns` port: the test says, per target, which `read` or `unknown` answer comes back,
 * and every other target is `unknown` (as a head Pulls could not read would be). Answers are checked against the contract's
 * own schema when the fake is made, so a test cannot hand its consumer a shape the real port never gives. `ciRunsConformance`
 * is the suite the real port and this fake both pass.
 */
import { describe, expect, test } from 'bun:test';
import type { PullsApi } from '../branches.ts';
import { CiCheckTimingSchema, type CiRunsRead, type CiRunsTarget } from '../ci-read.ts';

/** One scripted answer: what `ciRuns` says when asked about `target` (a commit id in any case is the same commit). */
export interface FakeCiAnswer {
  readonly target: CiRunsTarget;
  readonly answer: CiRunsRead;
}

/** What a fake `ciRuns` was asked, in order. */
export interface FakeCiAsk {
  readonly project: string;
  readonly repo: { readonly owner: string; readonly name: string };
  readonly target: CiRunsTarget;
}

export interface FakeCiRuns {
  readonly port: Pick<PullsApi, 'ciRuns'>;
  readonly asked: readonly FakeCiAsk[];
}

const keyOf = (target: CiRunsTarget): string =>
  'pr' in target
    ? `pr:${target.pr}`
    : 'branch' in target
      ? `branch:${target.branch}`
      : `sha:${target.sha.toLowerCase()}`;

/** The reason an unscripted target is `unknown`. */
export const FAKE_CI_UNSCRIPTED = 'the fake has no answer for that target';

/** A `ciRuns` port that answers from a script. Throws at once for a `read` whose checks the contract would refuse. */
export function fakeCiRuns(answers: readonly FakeCiAnswer[]): FakeCiRuns {
  const scripted = new Map<string, CiRunsRead>();
  for (const { target, answer } of answers) {
    if (answer.kind === 'read') for (const check of answer.checks) CiCheckTimingSchema.parse(check);
    scripted.set(keyOf(target), answer);
  }
  const asked: FakeCiAsk[] = [];
  return {
    asked,
    port: {
      ciRuns: async (project, repo, target) => {
        asked.push({ project, repo, target });
        return scripted.get(keyOf(target)) ?? { kind: 'unknown', why: FAKE_CI_UNSCRIPTED };
      },
    },
  };
}

/** What every `ciRuns` keeps, whatever it answers for `ask`. */
export function ciRunsConformance(
  name: string,
  make: () => Promise<Pick<PullsApi, 'ciRuns'>> | Pick<PullsApi, 'ciRuns'>,
  ask: FakeCiAsk,
): void {
  describe(`ciRuns conformance: ${name}`, () => {
    test('an answer is a read of well-formed checks sorted by name, or unknown with a sentence', async () => {
      const read = await (await make()).ciRuns(ask.project, ask.repo, ask.target);
      if (read.kind === 'unknown') {
        expect(read.why.length).toBeGreaterThan(0);
        return;
      }
      const names = read.checks.map(check => check.name);
      expect(names).toEqual([...names].sort());
      for (const check of read.checks) expect(CiCheckTimingSchema.safeParse(check).success).toBe(true);
    });
  });
}
