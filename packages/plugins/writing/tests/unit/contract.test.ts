import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_WRITING_PROMPT,
  isDefaultWritingPrompt,
  MAX_WRITING_PROMPT_CHARS,
  WRITING_CONFIG,
  WritingFileSchema,
  WritingWriteSchema,
  saveTookEffect,
  writingChangedMessage,
  writingInstruction,
  writingPromptFromFile,
} from '../../contract/index.ts';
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

  test('the launch instruction says a change arrives as a message, names the command that prints the live prompt, then the prompt', () => {
    const text = writingInstruction('Be brief.', 'fy');
    expect(text).toContain('you are sent the new one in a message');
    expect(text).toContain('`fy writing`');
    expect(text.endsWith('\n\nBe brief.')).toBe(true);
  });

  test('the message to a running ferret carries the whole new prompt and says it replaces the old', () => {
    const text = writingChangedMessage('Be briefer.', 'fy');
    expect(text).toContain('replaces the one you were given');
    expect(text).toContain('`fy writing`');
    expect(text.endsWith('\n\nBe briefer.')).toBe(true);
  });

  test('a save took effect when its words (or the default, for a blank save) are the prompt now', () => {
    expect(saveTookEffect('Be brief.', { text: 'Be brief.', isDefault: false })).toBe(true);
    expect(saveTookEffect('Be brief.', { text: 'Old words.', isDefault: false })).toBe(false);
    expect(saveTookEffect('  ', { text: DEFAULT_WRITING_PROMPT, isDefault: true })).toBe(true);
    expect(saveTookEffect('', { text: 'Old words.', isDefault: false })).toBe(false);
  });

  test('the testing fake is a default document that tests may override', () => {
    expect(fakeWritingDocument().isDefault).toBe(true);
    expect(fakeWritingDocument({ etag: 'x' }).etag).toBe('x');
  });
});
