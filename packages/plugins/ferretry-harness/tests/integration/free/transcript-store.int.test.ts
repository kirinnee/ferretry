import { describe, expect, test } from 'bun:test';
import { mkdirSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  readAnchor,
  readLastGood,
  readRaw,
  stateDir,
  transcriptPath,
  writeAnchor,
  writeTranscript,
  type SessionLayout,
} from '../../../agent/modes/free/adapters/transcript-store.ts';
import { cleanScratch, scratch } from '../../support/free/tmp.ts';

cleanScratch();

const OVER = 16 * 1024 * 1024 + 1;
const layout = (): SessionLayout => ({ dir: scratch() });
const message = { role: 'user' as const, content: 'hello' };

describe('the session files are read with a size cap, from the file that was measured', () => {
  test('transcript.json: missing, whole, and too big (only its size is known, nothing is read)', () => {
    const l = layout();
    expect(readRaw(l)).toEqual({ kind: 'missing' });
    const raw = writeTranscript(l, [message], false);
    expect(readRaw(l)).toEqual({ kind: 'raw', raw });
    truncateSync(transcriptPath(l), OVER);
    expect(readRaw(l)).toEqual({ kind: 'big', bytes: OVER });
  });

  test('a file that never ends is read as the size it had when measured, which is none', () => {
    const l = layout();
    symlinkSync('/dev/zero', transcriptPath(l));
    expect(readRaw(l)).toEqual({ kind: 'raw', raw: '' });
  });

  test('the last good copy: absent, read, and too big to read (treated as absent)', () => {
    const l = layout();
    expect(readLastGood(l)).toBeNull();
    writeTranscript(l, [message], true);
    expect(readLastGood(l)).toEqual([message]);
    truncateSync(join(stateDir(l), 'transcript.last_good.json'), OVER);
    expect(readLastGood(l)).toBeNull();
  });

  test('a last good copy that is not a transcript is absent', () => {
    const l = layout();
    mkdirSync(stateDir(l), { recursive: true });
    writeFileSync(join(stateDir(l), 'transcript.last_good.json'), '{"nope"');
    expect(readLastGood(l)).toBeNull();
  });

  test('the anchor: absent, read trimmed, empty is absent, and a file too big to be a digest is absent', () => {
    const l = layout();
    expect(readAnchor(l)).toBeNull();
    writeAnchor(l, 'abc123\n');
    expect(readAnchor(l)).toBe('abc123');
    writeAnchor(l, '\n');
    expect(readAnchor(l)).toBeNull();
    truncateSync(join(stateDir(l), 'anchor'), 5000);
    expect(readAnchor(l)).toBeNull();
  });
});
