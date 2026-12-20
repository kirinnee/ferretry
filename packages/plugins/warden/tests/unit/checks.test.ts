import { expect, test } from 'bun:test';
import {
  compactionOpen,
  foldPace,
  graceUntilMs,
  hungAfterSeconds,
  notReadyReason,
  strongStamp,
  GRACE_AFTER_LAUNCH_SECONDS,
  GRACE_AFTER_COMPACTION_SECONDS,
  MAX_COMPACTION_GRACE_SECONDS,
  HUNG_FLOOR_SECONDS,
  HUNG_CEILING_SECONDS,
  MAX_PACE_GAP_SECONDS,
  MIN_PACE_SAMPLES,
  type PaceTrack,
} from '../../daemon/lib/checks.ts';
const NOW = Date.parse('2026-12-20T01:00:00Z'),
  at = (s: number) => new Date(NOW + s * 1000).toISOString();

test('only the newest valid transcript, token or counter stamp is a strong sign', () => {
  expect(strongStamp({})).toBeUndefined();
  expect(strongStamp({ lastTranscriptAt: at(10), lastTokenAdvanceAt: at(30), lastCounterAdvanceAt: at(20) })).toBe(
    at(30),
  );
  expect(strongStamp({ lastPaneChangeAt: at(50), lastSubprocessAt: at(60) })).toBeUndefined();
  expect(strongStamp({ lastTranscriptAt: 'invalid' })).toBeUndefined();
});
test('normal observed strong signs learn gaps within the same turn', () => {
  const first = foldPace(undefined, { lastTranscriptAt: at(0) }, 1),
    second = foldPace(first, { lastTranscriptAt: at(100) }, 1),
    third = foldPace(second, { lastTranscriptAt: at(300) }, 1);
  expect(first).toEqual({ turn: 1, lastStrongAt: at(0) });
  expect(second.pace).toEqual({ gapSeconds: 100, samples: 1 });
  expect(third.pace?.gapSeconds).toBeCloseTo(130);
  expect(third.pace?.samples).toBe(2);
});
test('a new turn retains pace but never learns the idle interval', () => {
  const previous: PaceTrack = { turn: 1, lastStrongAt: at(0), pace: { gapSeconds: 60, samples: 3 } };
  expect(foldPace(previous, { lastTranscriptAt: at(3600) }, 2)).toEqual({
    turn: 2,
    lastStrongAt: at(3600),
    pace: previous.pace,
  });
  expect(foldPace(previous, {}, 2)).toEqual({ turn: 2, pace: previous.pace });
});
test('missing, unchanged and backwards evidence cannot teach a gap', () => {
  const previous: PaceTrack = { turn: 1, lastStrongAt: at(100), pace: { gapSeconds: 60, samples: 3 } };
  expect(foldPace(previous, { lastTranscriptAt: at(100) }, 1)).toEqual(previous);
  expect(foldPace(previous, { lastTranscriptAt: at(40) }, 1)).toEqual(previous);
  expect(foldPace(previous, {}, 1)).toEqual(previous);
  expect(foldPace(undefined, {}, 1)).toEqual({ turn: 1 });
  expect(foldPace({ turn: 1 }, { lastTranscriptAt: at(5) }, 1)).toEqual({ turn: 1, lastStrongAt: at(5) });
});
test('an abnormal look breaks learning until a new strong sign establishes another baseline', () => {
  const previous: PaceTrack = { turn: 1, lastStrongAt: at(0), pace: { gapSeconds: 100, samples: 5 } };
  const blocked = foldPace(previous, { lastTranscriptAt: at(1000) }, 1, false);
  expect(blocked).toEqual({ turn: 1, skipThrough: at(1000), pace: previous.pace });
  expect(foldPace(blocked, {}, 1)).toEqual(blocked);
  expect(foldPace(blocked, { lastTranscriptAt: at(900) }, 1)).toEqual(blocked);
  expect(foldPace(blocked, { lastTranscriptAt: at(1000) }, 1)).toEqual(blocked);
  const fresh = foldPace(blocked, { lastTranscriptAt: at(2000) }, 1);
  expect(fresh).toEqual({ turn: 1, lastStrongAt: at(2000), pace: previous.pace });
  expect(foldPace(fresh, { lastTranscriptAt: at(2100) }, 1).pace).toEqual({ gapSeconds: 100, samples: 6 });
  expect(foldPace(undefined, {}, 1, false)).toEqual({ turn: 1 });
});
test('one three-hour gap after twenty short ones cannot teach more than twenty minutes or exceed the one-hour limit', () => {
  let track: PaceTrack | undefined;
  for (let i = 0; i <= 20; i++) track = foldPace(track, { lastTranscriptAt: at(i * 30) }, 1);
  const after = foldPace(track, { lastTranscriptAt: at(600 + 3 * 3600) }, 1);
  expect(after.pace!.gapSeconds).toBeLessThanOrEqual(MAX_PACE_GAP_SECONDS);
  expect(hungAfterSeconds(after.pace)!).toBeLessThanOrEqual(HUNG_CEILING_SECONDS);
  expect(after.pace!.samples).toBe(21);
});
test('only a learned pace contributes a limit, bounded by ten and sixty minutes', () => {
  const pace = (gapSeconds: number, samples = MIN_PACE_SAMPLES) => ({ gapSeconds, samples });
  expect(hungAfterSeconds(undefined)).toBeUndefined();
  expect(hungAfterSeconds(pace(60, 4))).toBeUndefined();
  expect(hungAfterSeconds(pace(30))).toBe(HUNG_FLOOR_SECONDS);
  expect(hungAfterSeconds(pace(900))).toBe(2700);
  expect(hungAfterSeconds(pace(10000))).toBe(HUNG_CEILING_SECONDS);
});
test('launch and compaction grace use the later deadline, with a hard cap on consecutive compaction reports', () => {
  expect(graceUntilMs({})).toBeUndefined();
  expect(graceUntilMs({ launchedAtMs: NOW })).toBe(NOW + GRACE_AFTER_LAUNCH_SECONDS * 1000);
  expect(graceUntilMs({ compactedAtMs: NOW, compactionBeganAtMs: NOW, compactionRunning: false })).toBe(
    NOW + GRACE_AFTER_COMPACTION_SECONDS * 1000,
  );
  expect(
    graceUntilMs({
      launchedAtMs: NOW,
      compactedAtMs: NOW + 120000,
      compactionBeganAtMs: NOW,
      compactionRunning: false,
    }),
  ).toBe(NOW + 240000);
  expect(graceUntilMs({ compactionBeganAtMs: NOW, compactedAtMs: NOW + 590000, compactionRunning: false })).toBe(
    NOW + MAX_COMPACTION_GRACE_SECONDS * 1000,
  );
});
test('readiness holds only inside the bounded compaction window, never for launch grace alone', () => {
  expect(compactionOpen({ nowMs: NOW })).toBe(false);
  expect(compactionOpen({ nowMs: NOW, launchedAtMs: NOW })).toBe(false);
  expect(
    compactionOpen({ nowMs: NOW + 60000, compactedAtMs: NOW, compactionBeganAtMs: NOW, compactionRunning: false }),
  ).toBe(true);
  expect(
    compactionOpen({ nowMs: NOW + 121000, compactedAtMs: NOW, compactionBeganAtMs: NOW, compactionRunning: false }),
  ).toBe(false);
  expect(
    compactionOpen({
      nowMs: NOW + 600000,
      compactedAtMs: NOW + 590000,
      compactionBeganAtMs: NOW,
      compactionRunning: false,
    }),
  ).toBe(false);
});
test('a prompt, dialog, permission or question refuses readiness before any ladder message', () => {
  expect(notReadyReason({})).toBeUndefined();
  expect(notReadyReason({ turnState: 'working' })).toBeUndefined();
  for (const input of [
    { turnState: 'needs-input' as const },
    { permissionRequest: {} },
    { dialog: {} },
    { prompt: 'Yes/No' },
  ])
    expect(notReadyReason(input)).toBe('it is waiting on a prompt, a dialog or a permission');
  expect(notReadyReason({ compacting: true })).toBe('it is compacting its conversation');
});
