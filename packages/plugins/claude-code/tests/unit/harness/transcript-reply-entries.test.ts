import { describe, expect, it } from 'bun:test';
import { parseReplyEntries } from '../../../daemon/lib/harness/transcript.ts';

const bytes = (...lines: string[]): Uint8Array => new TextEncoder().encode(lines.join('\n'));
const user = (at: string, text: string, flags: Record<string, unknown> = {}): string =>
  JSON.stringify({ type: 'user', uuid: `u-${at}`, timestamp: at, ...flags, message: { content: text } });
const assistant = (at: string, text: string): string =>
  JSON.stringify({ type: 'assistant', uuid: `a-${at}`, timestamp: at, message: { content: [{ type: 'text', text }] } });

describe('the entries a reply draft counts a turn by', () => {
  it('keeps a person’s message and the assistant’s, in order, and drops what is not an entry', () => {
    const entries = parseReplyEntries(
      bytes(
        'a cut first line of a window {"type":"user"',
        '',
        '"just a string"',
        JSON.stringify({ type: 'user', timestamp: '2026-12-17T10:00:00.000Z', message: { content: 'no id' } }),
        user('2026-12-17T10:00:01.000Z', 'go'),
        assistant('2026-12-17T10:00:02.000Z', 'done'),
      ),
    );
    expect(entries.map(entry => [entry.role, entry.text])).toEqual([
      ['user', 'go'],
      ['assistant', 'done'],
    ]);
  });

  it('leaves out a user record the harness wrote, so it never starts a turn', () => {
    const entries = parseReplyEntries(
      bytes(
        user('2026-12-17T10:00:00.000Z', 'go'),
        user('2026-12-17T10:00:01.000Z', 'summary', { isCompactSummary: true }),
        user('2026-12-17T10:00:02.000Z', 'meta', { isMeta: true }),
        user('2026-12-17T10:00:03.000Z', 'side', { isSidechain: true }),
        user('2026-12-17T10:00:04.000Z', 'view', { isVisibleInTranscriptOnly: true }),
        user('2026-12-17T10:00:05.000Z', 'task', { origin: { kind: 'task-notification' } }),
        user('2026-12-17T10:00:06.000Z', 'typed', { origin: { kind: 'human' } }),
        // A compaction summary is written on the user side only: an assistant record is never dropped by these flags.
        JSON.stringify({ ...JSON.parse(assistant('2026-12-17T10:00:07.000Z', 'answer')), isMeta: true }),
      ),
    );
    expect(entries.map(entry => entry.text)).toEqual(['go', 'typed', 'answer']);
  });
});
