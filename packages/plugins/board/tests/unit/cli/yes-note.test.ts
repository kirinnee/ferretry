import { expect, test } from 'bun:test';
import { CardActionRequestSchema } from '../../../contract/index.ts';
import { noteRequest, writeYesNote, yesNote } from '../../../cli/lib/yes-note.ts';

test('the request is one the daemon takes', () => {
  expect(CardActionRequestSchema.parse(noteRequest('why'))).toEqual({ action: 'note', text: 'why' });
});

test('a note that is too long is refused before the yes; the longest one still fits into one line of the story', async () => {
  expect(yesNote(undefined)).toBeUndefined();
  expect(yesNote('  ')).toBeUndefined();
  expect(() => yesNote('a'.repeat(1_949))).toThrow('no yes was given');
  const lines: string[] = [];
  const write = async (text: string): Promise<void> => void lines.push(text);
  expect(await writeYesNote(write, 'design version 9999', yesNote('a'.repeat(1_948)))).toBeUndefined();
  expect(await writeYesNote(write, 'spec version 1', undefined)).toBeUndefined();
  expect(lines).toHaveLength(1);
  expect(CardActionRequestSchema.safeParse(noteRequest(lines[0] ?? '')).success).toBe(true);
});

test('a story that takes no line is said, and is no failure of the yes', async () => {
  const fails = async (): Promise<void> => await Promise.reject(new Error('the daemon is away'));
  expect(await writeYesNote(fails, 'spec version 1', 'Fern read it')).toBe(
    'The yes stands, but its note could not be written: the daemon is away',
  );
});
