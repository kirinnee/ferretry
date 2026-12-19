import { describe, expect, test } from 'bun:test';
import {
  cleanTitle,
  deriveTitle,
  fileTitle,
  maskText,
  type ScrubText,
  scrubShown,
} from '../../../daemon/links/lib/conversation-title.ts';

/**
 * THE VAULT'S EPHEMERAL-INPUT MARK (E-170): where a value the daemon just typed was, the Vault writes
 * `[redacted:input <label>]` (the label is the agenda item, `!A7`, or a field's own words), and a secure copy leaves
 * `[sealed:<name>]`. The whole mark is the Vault's, never a word of a title: not its opening, not its label, not its bracket.
 *
 * Every value here is synthetic.
 */

const NO_VAULT: ScrubText = text => text;

const MARKS = [
  '[redacted:input !A7]',
  '[redacted:input Email address]',
  '[redacted:input Two factor code (backup)]',
  '[sealed:vercel_token]',
] as const;

describe('the Vault ephemeral-input mark is never part of a title', () => {
  for (const mark of MARKS) {
    test(`${mark} is dropped whole from every title path`, () => {
      const written = `Fix the checkout form ${mark} before the release`;
      for (const title of [
        scrubShown(written, NO_VAULT),
        cleanTitle(`Checkout ${mark} form`, NO_VAULT),
        cleanTitle(`Checkout ${mark} form`, NO_VAULT, 'owner'),
        deriveTitle(written, NO_VAULT),
        fileTitle({ firstMessage: written }, NO_VAULT),
        fileTitle({ name: `Checkout ${mark} form`, nameBy: 'owner' }, NO_VAULT),
      ]) {
        expect(title).toBeDefined();
        expect(title).not.toMatch(/redacted|sealed|input|[[\]]|!A7|vercel_token|Email address|Two factor|backup/iu);
      }
    });
  }

  test('the mark is gone from the masked text, and its neighbours keep their words', () => {
    expect(maskText('Use [redacted:input !A7] for login', NO_VAULT)).toBe('Use   for login');
    expect(cleanTitle('Checkout [redacted:input Email address] form', NO_VAULT)).toBe('Checkout form');
  });

  test('a title that is only the mark has nothing left to show', () => {
    expect(cleanTitle('[redacted:input !A7]', NO_VAULT)).toBeUndefined();
    expect(scrubShown('[sealed:vercel_token]', NO_VAULT)).toBe('');
  });

  test('ordinary text that merely looks similar is unchanged', () => {
    for (const text of [
      'Explain the input redacted in logs',
      'Read [redacted input] docs',
      'Support [sealed envelope] mail',
      'Array [input] length',
      'Why does [redacted:input fail',
      'Explain [redacted:input syntax and [fixture] before shipping',
      'Pack the [sealed:PACKAGING] list',
      'Pack the [sealed:Packaging_List] list',
    ]) {
      expect(cleanTitle(text, NO_VAULT)).toBe(text);
    }
  });
});
