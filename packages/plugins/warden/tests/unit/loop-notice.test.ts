import { expect, test } from 'bun:test';
import { buildLeadReport, causeDetail, leadMessage, leadOwnerNotice } from '../../daemon/lib/lead-report.ts';
import { parseWardenRuntimeState, type WardenRuntimeState } from '../../daemon/lib/state.ts';
import { WardenStateFileSchema } from '../../contract/wire.ts';
import { inspectToolLoop } from '../../daemon/lib/loop-detector.ts';
import { failures, LOOP_NOW, loopIso } from '../support/loop-events.ts';
const cause = {
  kind: 'tool_loop',
  episode: 'a'.repeat(64),
  step: 'Bash {"command":"[MASKED]"}',
  count: 5,
  since: '2026-12-20T01:00:00.000Z',
} as const;

test('a loop word is one true sentence with Pacific time and no action commands', () => {
  const report = buildLeadReport({ id: 'f', name: 'Fern' }, cause);
  const sentence =
    'Fern seems to repeat the same failing step: Bash {"command":"[MASKED]"}, 5 times since 17:00; Warden did nothing.';
  expect(leadMessage(report)).toBe(sentence);
  expect(report.options).toEqual([]);
  expect(leadOwnerNotice(report).why).toContain(sentence);
  expect(causeDetail(cause)).toBe(cause.episode);
  expect(causeDetail({ ...cause, count: 10 })).toBe(cause.episode);
});
test("unknown old loop fields leave today's remembered rules and other episodes readable beside current notes", () => {
  const read = inspectToolLoop(failures(), LOOP_NOW - 60000, LOOP_NOW);
  if (read.kind !== 'loop') throw Error('missing loop');
  const note = { ...read.latest, key: 'a'.repeat(64), generation: 1, turnId: 'turn', told: true };
  const blessings: WardenRuntimeState['blessings'] = {
    f: {
      sessionId: 'f',
      kinds: ['sus_thinking'],
      status: 'thinking',
      blessedAt: loopIso(LOOP_NOW),
      expiresAt: loopIso(LOOP_NOW),
      wardenId: 'w1',
    },
  };
  const today = {
    launches: { f: 1 },
    blessings,
    susSeen: ['f|silent'],
    recoveryRestarts: { f: ['2026-12-20T01:00:00.000Z'] },
    toolLoops: { f: { broken: true, call: 123 } },
    loopNotes: { f: note },
  };
  const parsed = parseWardenRuntimeState(today);
  expect(parsed.launches).toEqual({ f: 1 });
  expect(parsed.susSeen).toEqual(today.susSeen);
  expect(parsed.recoveryRestarts).toEqual(today.recoveryRestarts);
  expect(parsed.blessings).toEqual(today.blessings);
  expect(parsed.loopNotes?.f).toEqual(note);
  expect('toolLoops' in parsed).toBe(false);
  expect(WardenStateFileSchema.safeParse({ format: 1, ...today }).success).toBe(true);
});
test('current notification evidence is bounded and damaged current notes fail closed', () => {
  const read = inspectToolLoop(failures(), LOOP_NOW - 60000, LOOP_NOW);
  if (read.kind !== 'loop') throw Error('missing loop');
  const note = { ...read.latest, key: 'a'.repeat(64), generation: 1, turnId: 'turn', told: true };
  expect(parseWardenRuntimeState({ loopNotes: { f: note } }).loopNotes?.f).toEqual(note);
  expect(() => parseWardenRuntimeState({ loopNotes: { f: { ...note, step: 'x'.repeat(65) } } })).toThrow('loopNotes');
});
