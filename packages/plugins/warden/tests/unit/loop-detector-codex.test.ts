import { expect, test } from 'bun:test';
import type { TranscriptEvent } from '@ferretry/plugin-conversation/contract';
import { codexOutcome } from '../../daemon/lib/codex-result.ts';
import { inspectToolLoop, type LoopStyle } from '../../daemon/lib/loop-detector.ts';
import { codexFailures, codexShell, failures, LOOP_NOW, loopIso } from '../support/loop-events.ts';

const inspect = (
  events: TranscriptEvent[],
  previous?: { cursor: string; hash: string },
  style: LoopStyle = 'shell-text',
) => inspectToolLoop(events, LOOP_NOW - 60000, LOOP_NOW, previous, style);

test('codexOutcome reads only the exact shell shape and drops the per-call header', () => {
  expect(codexOutcome(codexShell(1, 'boom', 1))).toEqual({ failed: true, body: 'exit 1\nboom\n' });
  expect(codexOutcome(codexShell(0, 'ok', 2))).toEqual({ failed: false, body: 'exit 0\nok\n' });
  expect(codexOutcome(codexShell(-1, 'x', 3)).failed).toBe(true);
  expect(codexOutcome('Wall time: 1 seconds\nProcess exited with code 2\nOutput:\nno chunk id')).toMatchObject({
    failed: true,
  });
  for (const text of [
    undefined,
    '',
    'Plan updated',
    'Chunk ID: a\nWall time: 1 seconds\nProcess running with session ID 7\nOutput:\n',
    'prefix\nChunk ID: a\nWall time: 1 seconds\nProcess exited with code 1\nOutput:\nx',
    'Process exited with code 1\nOutput:\nno wall time',
  ])
    expect(codexOutcome(text).failed).toBe(false);
  expect(codexOutcome(undefined).body).toBe('');
});
test('five Codex shell failures with a different chunk id and wall time each are one loop', () => {
  const read = inspect(codexFailures());
  expect(read).toMatchObject({
    kind: 'loop',
    continued: false,
    added: 5,
    latest: { firstId: 'c0', firstCallId: 'c0', cursor: 'c4', count: 5, since: loopIso(LOOP_NOW - 1000) },
  });
  if (read.kind !== 'loop') throw Error('missing loop');
  expect(read.latest.step).toContain('exec_command');
});
test('the same Codex events are no loop when read as Claude: no message id, no error flag', () => {
  expect(inspect(codexFailures(), undefined, 'flagged')).toEqual({ kind: 'unknown' });
});
test.each([4, 1, 0])('%i Codex failures are insufficient', count => {
  expect(inspect(codexFailures(count))).toEqual({ kind: 'clear' });
});
test('a success, another exit code, other output or other input ends a Codex run', () => {
  for (const next of [
    codexFailures(1, 'n', 'false', 'boom', 0),
    codexFailures(1, 'n', 'false', 'boom', 2),
    codexFailures(1, 'n', 'false', 'other'),
    codexFailures(1, 'n', 'true'),
  ])
    expect(inspect([...codexFailures(), ...next])).toEqual({ kind: 'clear' });
});
test('a Codex result with no text is judged on its content and an error flag still counts', () => {
  const events = codexFailures();
  for (const event of events)
    if (event.kind === 'tool-result') {
      event.result = { callId: event.result.callId, isError: true, content: { reason: 'denied' } };
    }
  expect(inspect(events)).toMatchObject({ kind: 'loop', latest: { count: 5 } });
  events.push(...codexFailures(1, 'n'));
  expect(inspect(events)).toEqual({ kind: 'clear' });
});
test('an unfinished Codex command, a clipped output or a stale loop gives no opinion', () => {
  expect(inspect(codexFailures().slice(0, -1))).toEqual({ kind: 'unknown' });
  const clipped = codexFailures(5, 'c', 'false', '…1200 tokens truncated…');
  expect(inspect(clipped)).toEqual({ kind: 'unknown' });
  expect(inspectToolLoop(codexFailures(), LOOP_NOW - 60000, LOOP_NOW + 61000, undefined, 'shell-text')).toEqual({
    kind: 'unknown',
  });
});
test('a Codex episode continues through a rolling tail and keeps its first call', () => {
  const events = codexFailures();
  const first = inspect(events);
  if (first.kind !== 'loop') throw Error('missing loop');
  const previous = { cursor: 'c4', hash: first.latest.hash };
  expect(inspect(events, previous)).toMatchObject({ kind: 'loop', continued: true, added: 0 });
  expect(inspect([...events.slice(-2), ...codexFailures(2, 'more')], previous)).toMatchObject({
    kind: 'loop',
    continued: true,
    added: 2,
  });
});
test('Claude evidence is unchanged by the Codex reading', () => {
  expect(inspectToolLoop(failures(), LOOP_NOW - 60000, LOOP_NOW)).toMatchObject({
    kind: 'loop',
    latest: { firstId: 'message-c0' },
  });
});
