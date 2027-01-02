import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_WRITING_PROMPT,
  isDefaultWritingPrompt,
  MAX_WRITING_PROMPT_CHARS,
  WRITING_CONFIG,
  WritingFileSchema,
  WritingWriteSchema,
  writingChangedMessage,
  writingInstruction,
  writingPromptFromFile,
} from '../../contract/index.ts';
import { isCarriedNote, partOfNote } from '@ferretry/plugin-conversation/contract';
import { fakeWritingDocument } from '../../contract/testing/index.ts';

describe('the writing prompt contract', () => {
  test('the default states the site style: short titles, answer first, one idea a line, Durian Markdown', () => {
    expect(DEFAULT_WRITING_PROMPT).toContain('2 to 6 words');
    expect(DEFAULT_WRITING_PROMPT).toContain('The answer comes first');
    expect(DEFAULT_WRITING_PROMPT).toContain('One idea per line');
    expect(DEFAULT_WRITING_PROMPT).toContain('Durian Markdown');
    expect(DEFAULT_WRITING_PROMPT).toContain('Leave out');
    expect(DEFAULT_WRITING_PROMPT.length).toBeLessThan(MAX_WRITING_PROMPT_CHARS);
  });

  test('a file with no prompt, or a blank one, means the default; any other text is the prompt', () => {
    expect(writingPromptFromFile(undefined)).toBe(DEFAULT_WRITING_PROMPT);
    expect(writingPromptFromFile({})).toBe(DEFAULT_WRITING_PROMPT);
    expect(writingPromptFromFile({ prompt: ' \n' })).toBe(DEFAULT_WRITING_PROMPT);
    expect(writingPromptFromFile({ prompt: 'Be brief.' })).toBe('Be brief.');
    expect(isDefaultWritingPrompt(undefined)).toBe(true);
    expect(isDefaultWritingPrompt({ prompt: '' })).toBe(true);
    expect(isDefaultWritingPrompt({ prompt: 'Be brief.' })).toBe(false);
  });

  test('the file takes one optional prompt and refuses an unknown key or an over-long prompt', () => {
    expect(WritingFileSchema.safeParse({}).success).toBe(true);
    expect(WritingFileSchema.safeParse({ prompt: 'x' }).success).toBe(true);
    expect(WritingFileSchema.safeParse({ prompt: 'x', other: 1 }).success).toBe(false);
    expect(WritingFileSchema.safeParse({ prompt: 'x'.repeat(MAX_WRITING_PROMPT_CHARS + 1) }).success).toBe(false);
    expect(WritingWriteSchema.safeParse({ text: 'x', etag: '' }).success).toBe(false);
  });

  test('the config is writing.yaml and nothing in it ever loosens', () => {
    expect(WRITING_CONFIG.file).toBe('writing.yaml');
    expect(WRITING_CONFIG.loosens({ prompt: 'a' }, { prompt: 'b' })).toEqual([]);
  });

  test('the launch instruction says a change is told to the ferret, names the command that prints the live prompt, then the prompt', () => {
    const text = writingInstruction('Be brief.', 'fy');
    expect(text).toContain('when it changes you are told');
    expect(text).toContain('`fy writing`');
    expect(text.endsWith('\n\nBe brief.')).toBe(true);
  });

  test('the notice to a running ferret is ONE paragraph that opens as Ferretry’s own and names where to read the prompt', () => {
    const text = writingChangedMessage('fy');
    expect(text.startsWith('Ferretry changed the writing prompt')).toBe(true);
    expect(text).toContain('`fy writing`');
    expect(text).not.toContain('\n');
    // The very words Conversation's owner-words test pins as Ferretry's notice (a plugin cannot import its consumer):
    // change one and change the other.
    // The Mailbox leaves it only as one of its known sentences, word for word (part Writing); a reworded notice here must be reworded there.
    expect([isCarriedNote(text), partOfNote(text)]).toEqual([true, 'Writing']);
    expect(text).toBe(
      'Ferretry changed the writing prompt the owner set. Before your next task title or spec, agenda ask, topic page or title, run `fy writing` and follow what it prints in place of the prompt you were given. No reply is needed; carry on with your work.',
    );
  });

  test('the testing fake is a default document that tests may override', () => {
    expect(fakeWritingDocument().isDefault).toBe(true);
    expect(fakeWritingDocument({ etag: 'x' }).etag).toBe('x');
  });
});
