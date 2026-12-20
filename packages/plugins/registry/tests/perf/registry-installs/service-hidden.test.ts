import { beforeAll, describe, expect, it } from 'bun:test';
import { callProblems, describeCalls, P90_CALLS, timeCalls } from '@ferretry/std/testing/gaps';
import should from 'should';
import type { DaemonIdentity } from '../../../daemon/lib/relay-wire/index.ts';
import { newIdentity, skillItem } from '../../support/registry-fixtures.ts';
import {
  GOVERNANCE,
  projectTarget,
  request,
  rig,
  ROOT,
  STEP_UP,
} from '../../unit/registry-installs/service-support.ts';

// The speed half of `tests/unit/registry-installs/service-hidden.test.ts`: a 1 MiB file on disk is answered in bounded
// time. The unit file runs the same shapes at a small size and proves the answer.
//
// One operation (rig, first preview, install, replacement, preview) costs 0.1-1 s on a 2 MiB text, so a p99 of 101 of them
// was ~7 minutes. Each shape runs the operation 11 times and is judged by its p90 (`callProblems`; owner rule 2026-12-17:
// never the max of one sample). The text is HALF the old 2 MiB and the bound HALF the old 15 s: the work is linear in the
// text (measured, see the pull request), so a half-size text under a half bound proves what the full one did. It cannot
// shrink further and keep a quadratic regression: one costing C at 2 MiB costs C/4 at 1 MiB against 7.5 s, so it fails
// from C > 30 s (was 15 s); the shapes this guards (tens of seconds to minutes) still fail.
const SIZE_FRACTION = 1 / 2;
const SIZE = 2 * 1024 * 1024 * SIZE_FRACTION;
const BOUND_MS = 15_000 * SIZE_FRACTION;
const CALLS = P90_CALLS;

let alice: DaemonIdentity;
beforeAll(async () => {
  alice = await newIdentity();
});

const FOLDER = `${ROOT}/.claude/skills/pdf-tools`;
const skillV = (version: number, content: string) =>
  skillItem(alice.daemonId, { itemVersion: version, files: [{ path: 'SKILL.md', content }] });

describe('a large file on disk is previewed in bounded time', () => {
  it.each([
    ['a 1 MiB single line', 'a'.repeat(SIZE)],
    ['1 MiB of short lines', 'ab\n'.repeat(SIZE / 3)],
    [
      '1 MiB of nested block openers',
      Array.from({ length: SIZE / 16 }, (_, depth) => `${' '.repeat(depth % 8)}pw: |`).join('\n'),
    ],
    ['1 MiB of repeated token prefixes', 'sk-'.repeat(SIZE / 3)],
  ])(
    'should answer %s on disk in bounded time, with no text drawn',
    async (label, text) => {
      // The timer covers the whole operation, as the original did: rig, first preview, install, replacement, preview.
      const { durations, last: preview } = await timeCalls(async () => {
        const r = rig();
        const first = await r.service.preview('project', await request(alice, skillV(1, '# one\n'), projectTarget()));
        await r.service.apply('project', { previewId: first.previewId, secretBindings: {} }, GOVERNANCE, STEP_UP);
        r.folders.folders.get(FOLDER)?.set('SKILL.md', text);
        return await r.service.preview(
          'project',
          await request(alice, skillV(2, '# two\n'), projectTarget(), { replaceEdited: true }),
        );
      }, CALLS);
      console.info(`${label}: ${describeCalls(durations, BOUND_MS)}`);
      expect(callProblems(durations, BOUND_MS)).toEqual([]);
      should(JSON.stringify(preview.changes)).not.match(/pw: \||sk-sk-/u);
    },
    120_000,
  );
});
