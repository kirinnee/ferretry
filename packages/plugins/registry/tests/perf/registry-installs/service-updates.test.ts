import { beforeAll, describe, it } from 'bun:test';
import { callProblems, P90_CALLS } from '@ferretry/std/testing/gaps';
import should from 'should';
import type { DaemonIdentity } from '../../../daemon/lib/relay-wire/index.ts';
import { newIdentity, skillItem } from '../../support/registry-fixtures.ts';
import { GOVERNANCE, projectTarget, request, rig, STEP_UP } from '../../unit/registry-installs/service-support.ts';

// The speed half of the "see changes" cases in `tests/unit/registry-installs/service-updates.test.ts`: the diff of two
// wholly different 6000-line files is bounded. The unit file proves the answer (marked, truncated) without a clock.
// Judged as a p90 of 11 previews, each on a fresh rig with version 1 already applied (built outside the clock).
const BUDGET_MS = 20_000;

let alice: DaemonIdentity;
beforeAll(async () => {
  alice = await newIdentity();
});

const skillV = (version: number, content: string) =>
  skillItem(alice.daemonId, { itemVersion: version, files: [{ path: 'SKILL.md', content }] });

describe('see changes: the installing machine’s own bytes', () => {
  it('should bound the diff: two wholly different big files come back marked, not computed forever', async () => {
    const lines = (prefix: string) => Array.from({ length: 6000 }, (_, index) => `${prefix}${index}`).join('\n');
    const durations: number[] = [];
    for (let call = 0; call < P90_CALLS; call += 1) {
      const r = rig();
      const first = await r.service.preview('project', await request(alice, skillV(1, lines('a')), projectTarget()));
      await r.service.apply('project', { previewId: first.previewId, secretBindings: {} }, GOVERNANCE, STEP_UP);
      const started = performance.now();
      await r.service.preview('project', await request(alice, skillV(2, lines('b')), projectTarget()));
      durations.push(performance.now() - started);
    }
    should(callProblems(durations, BUDGET_MS)).deepEqual([]);
  });
});
