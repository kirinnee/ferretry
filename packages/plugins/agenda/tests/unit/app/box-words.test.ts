import { describe, expect, it } from 'bun:test';
import { boxHolds, boxWords, emptyBoxOf, tooLong, withWords } from '../../../app/lib/box-words.ts';
import { FORM_ANSWER_LIMIT } from '../../../app/lib/ask-answer.ts';

/** What stands in the message box goes with the answer that is pressed: how it is read, why it has to wait, and how it leaves the box. */
type Box = Parameters<typeof boxHolds>[0];
type Held = { readonly words: string } | { readonly wait: string };

const boxOf = (draft: string, held?: Held, more: object = {}) => {
  const now = { draft, files: held !== undefined, cleared: 0 };
  const box = {
    draft: () => now.draft,
    holdsMore: () => now.files,
    extras: () => held,
    clearExtras: () => {
      now.files = false;
      now.cleared += 1;
    },
    replaceDraft: (next: string) => {
      now.draft = next;
    },
    ...more,
  };
  return { now, box: box as unknown as Box };
};

describe('why what stands in the box cannot go now', () => {
  it('nothing holds an empty box, no box, or words alone', () => {
    expect(boxHolds(null, true)).toBeUndefined();
    expect(boxHolds(boxOf('').box, true)).toBeUndefined();
    expect(boxHolds(boxOf('the north bed').box, false)).toBeUndefined();
  });

  it('a file goes when the asker can open it, waits while it is on its way, and is named when nobody can take it', () => {
    expect(boxHolds(boxOf('', { words: '%attachment:a1' }).box, true)).toBeUndefined();
    expect(boxHolds(boxOf('', { wait: 'The photo is still on its way.' }).box, true)).toBe(
      'The photo is still on its way.',
    );
    expect(boxHolds(boxOf('', { words: '%attachment:a1' }).box, false)).toContain('takes no file and no place');
    // A box that holds a file and cannot say it in words.
    expect(boxHolds(boxOf('', { words: '' }, { extras: undefined }).box, true)).toContain('takes no file and no place');
  });

  it('what the person does not see is said before anything else', () => {
    const { box } = boxOf('hidden words', undefined, { unseen: () => 'Something stands in the box of the chat.' });
    expect(boxHolds(box, true)).toBe('Something stands in the box of the chat.');
  });
});

describe('the words of an answer', () => {
  it('what is typed, then each file by its token', () => {
    expect(boxWords(null, true)).toBe('');
    expect(boxWords(boxOf('  the north bed ').box, true)).toBe('the north bed');
    expect(boxWords(boxOf('look', { words: '%attachment:a1' }).box, true)).toBe('look\n\n%attachment:a1');
    expect(boxWords(boxOf('look', { words: '%attachment:a1' }).box, false)).toBe('look');
    expect(boxWords(boxOf('look', { wait: 'not yet' }).box, true)).toBe('look');
  });

  it('they leave the box with the answer, files too, and stay when something else was typed meanwhile', () => {
    const sent = boxOf('look', { words: '%attachment:a1' });
    emptyBoxOf(sent.box, true, 'look\n\n%attachment:a1');
    expect(sent.now).toEqual({ draft: '', files: false, cleared: 1 });

    const words = boxOf('look');
    emptyBoxOf(words.box, true, 'look');
    expect(words.now).toEqual({ draft: '', files: false, cleared: 0 });

    const typed = boxOf('look here');
    emptyBoxOf(typed.box, true, 'look');
    expect(typed.now.draft).toBe('look here');
    emptyBoxOf(typed.box, true, '');
    expect(typed.now.draft).toBe('look here');
    expect(() => emptyBoxOf(null, true, 'look')).not.toThrow();
  });

  it('too long says by how much and the way out of this box, and nothing is cut', () => {
    expect(tooLong('a'.repeat(FORM_ANSWER_LIMIT))).toBeUndefined();
    expect(tooLong('a'.repeat(FORM_ANSWER_LIMIT + 2))).toContain('2 characters too long');
    expect(tooLong('a'.repeat(FORM_ANSWER_LIMIT + 2))).toContain('take “Reply to” off');
    expect(tooLong('a'.repeat(FORM_ANSWER_LIMIT + 2), true)).toContain('send it as a message first');
  });
});

describe('a reply with the words in it', () => {
  it('words alone stay words, a pick takes them along, and what needs none is left as it is', () => {
    expect(withWords({ type: 'form', values: {} }, 'the north bed')).toEqual({ type: 'words', text: 'the north bed' });
    expect(withWords({ type: 'form', values: { bed: 'North' } }, 'by May')).toEqual({
      type: 'form',
      values: { bed: 'North' },
      text: 'by May',
    });
    expect(withWords({ type: 'form', values: {} }, '')).toEqual({ type: 'form', values: {} });
    expect(withWords({ type: 'words', text: 'mine' }, 'more')).toEqual({ type: 'words', text: 'mine' });
    const own = { type: 'choice', choice: 'change', text: 'smaller' } as Parameters<typeof withWords>[0];
    expect(withWords(own, 'more')).toBe(own);
    const pressed = { type: 'choice', choice: 'approve' } as Parameters<typeof withWords>[0];
    expect(withWords(pressed, 'by May')).toEqual({ ...pressed, text: 'by May' } as never);
  });
});
