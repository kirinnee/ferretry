/**
 * The SPEED half of `../../unit/host/config-real-schema-boot.test.ts`: boot with a hand-written file of a REAL declared
 * kind at HALF the size cap, wrong for its own schema, answers within one hard bound. The kinds an agent may name are each
 * booted with their sweep text, and the real `mcp/<name>.yaml` with review round 7's shapes. The answers (the cap on
 * the issues) are checked on the way, and are unit's at a small size.
 *
 * A call costs a boot (hundreds of ms at the cap), so a p99 of 101 calls was ~37 minutes. Each shape is instead booted 11
 * times over one claimed home and judged by its p90 (`callProblems`). The fixture is half the cap and the bound is half
 * the old one (1500 ms): boot's read is linear in the text (measured, 7 shapes, medians of 5: 377 ms at the cap, 178 at
 * half, 82 at a quarter), so a half-size file under a half bound proves what the full one under 1500 ms did. It cannot
 * shrink further and keep the shapes this guards: a quadratic read costs C at the cap and C/4 at half against a bound of
 * 750, so it fails from C > 3 s (was 1.5 s); the shapes the old comment named (4–16 s at the cap) still fail.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { callProblems, describeCalls, P90_CALLS } from '@ferretry/std/testing/gaps';
import { CONFIG_FILE_MAX_BYTES } from '@ferretry/std/yaml';
import { declaredKinds, mcpReviewShapes, sweepTextOf } from '../../unit/host-config/real-schemas.ts';
import { bootsCappedCalls, cleanup, type Timed } from '../../unit/host/config-real-schema-world.ts';

/** The file is this fraction of the size cap; the bound is the old one times it (the read is linear in the text). */
const SIZE_FRACTION = 1 / 2;
const CAP = CONFIG_FILE_MAX_BYTES * SIZE_FRACTION;
/** A hard bound, far above one linear read: the shapes this guards took 4–16 s at the full cap (1500 ms there). */
const BOUND_MS = 1500 * SIZE_FRACTION;
/** Boots per shape: one costs hundreds of ms, so 11 and a p90 (`sorted[floor(11 * 0.9)]` drops the worst one). */
const CALLS = P90_CALLS;

afterEach(cleanup);

const timed: Timed = async act => {
  const started = performance.now();
  const value = await act();
  return { ms: performance.now() - started, value };
};

const judge = async (label: string, run: () => Promise<readonly number[]>): Promise<void> => {
  const durations = await run();
  console.info(`${label}: ${describeCalls(durations, BOUND_MS)}`);
  expect(callProblems(durations, BOUND_MS)).toEqual([]);
};

describe('boot with a real kind written wrong at half the size cap', () => {
  const kinds = declaredKinds().filter(kind => kind.agentMayName && kind.plugin !== 'kernel' && kind.plugin !== 'gate');

  for (const kind of kinds) {
    const [label, text] = sweepTextOf(kind, CAP);
    test(`T-0032 ${kind.path} (${label}): boot answers in under ${BOUND_MS} ms`, async () => {
      await judge(kind.path, () => bootsCappedCalls(kind, text, CALLS, timed));
    });
  }

  const mcp = declaredKinds().find(kind => kind.path === 'mcp/sweep.yaml');
  for (const [label, text] of mcpReviewShapes(CAP)) {
    test(`T-0032 mcp/<name>.yaml, ${label}: boot answers in under ${BOUND_MS} ms`, async () => {
      if (mcp === undefined) throw new Error('mcp/<name>.yaml is not declared');
      await judge(`mcp ${label}`, () => bootsCappedCalls(mcp, text, CALLS, timed));
    });
  }
});
