import { describe, expect, it } from 'bun:test';
import {
  canSave,
  type EditState,
  editOffer,
  hasUnsaved,
  phaseWords,
  reduceEdit,
  startEdit,
  unsavedQuestion,
} from '../../../../app/features/files/file-edit-model.ts';

const V1 = 'a'.repeat(64);
const V2 = 'b'.repeat(64);
const fresh = (): EditState => startEdit('src/a.ts', 'one\n', V1);
const typed = (state: EditState, text: string): EditState => reduceEdit(state, { type: 'type', text });
const saving = (): EditState => reduceEdit(typed(fresh(), 'mine\n'), { type: 'save-start' });

describe('the edit state machine', () => {
  it('starts clean and unsaved-free; typing makes it dirty, typing back makes it clean again', () => {
    const state = fresh();
    expect(state.phase).toBe('clean');
    expect(hasUnsaved(state)).toBe(false);
    const dirty = typed(state, 'two\n');
    expect(dirty.phase).toBe('dirty');
    expect(hasUnsaved(dirty)).toBe(true);
    expect(typed(dirty, 'one\n').phase).toBe('clean');
  });

  it('saving sends the typed text, and a save that lands is "saved" with the new version', () => {
    const sent = saving();
    expect(sent.phase).toBe('saving');
    expect(sent.sent).toBe('mine\n');
    const done = reduceEdit(sent, { type: 'saved', version: V2 });
    expect(done).toMatchObject({ phase: 'saved', base: 'mine\n', version: V2, text: 'mine\n' });
    expect(hasUnsaved(done)).toBe(false);
    expect(typed(done, 'more\n').phase).toBe('dirty');
  });

  it('keeps what was typed while a save was on its way: it is dirty after, not lost', () => {
    const done = reduceEdit(typed(saving(), 'mine\nmore\n'), { type: 'saved', version: V2 });
    expect(done).toMatchObject({ phase: 'dirty', base: 'mine\n', text: 'mine\nmore\n' });
  });

  it('does not start a second save while one is on its way, nor a save with nothing to save', () => {
    expect(reduceEdit(saving(), { type: 'save-start' })).toEqual(saving());
    expect(canSave(fresh())).toBe(false);
    expect(reduceEdit(fresh(), { type: 'save-start' })).toEqual(fresh());
  });

  it('a conflict keeps the text and shows theirs; Use mine saves against THEIR version', () => {
    const theirs = { content: 'ferret\n', version: V2 };
    const conflict = reduceEdit(saving(), { type: 'changed', current: theirs });
    expect(conflict).toMatchObject({ phase: 'conflict', text: 'mine\n', theirs });
    expect(canSave(conflict)).toBe(false);
    const mine = reduceEdit(conflict, { type: 'use-mine' });
    expect(mine).toMatchObject({ phase: 'dirty', text: 'mine\n', version: V2, base: 'ferret\n' });
    expect(canSave(mine)).toBe(true);
  });

  it('Use theirs replaces the text with theirs and is clean; the typed text is dropped only by this choice', () => {
    const conflict = reduceEdit(saving(), { type: 'changed', current: { content: 'ferret\n', version: V2 } });
    const theirs = reduceEdit(conflict, { type: 'use-theirs' });
    expect(theirs).toMatchObject({ phase: 'clean', text: 'ferret\n', version: V2 });
  });

  it('Merge by hand keeps the merged text and saves it against their version', () => {
    const conflict = reduceEdit(saving(), { type: 'changed', current: { content: 'ferret\n', version: V2 } });
    expect(reduceEdit(conflict, { type: 'merged', text: 'mine and ferret\n' })).toMatchObject({
      phase: 'dirty',
      text: 'mine and ferret\n',
      version: V2,
      base: 'ferret\n',
    });
  });

  it('a conflict the daemon could not hand over waits for the file to be read, and typing in it is kept', () => {
    const waiting = reduceEdit(saving(), { type: 'changed', current: null });
    expect(waiting.theirs).toBeNull();
    expect(reduceEdit(waiting, { type: 'use-mine' })).toEqual(waiting);
    const read = reduceEdit(waiting, { type: 'theirs-read', current: { content: 'ferret\n', version: V2 } });
    expect(read.theirs).toEqual({ content: 'ferret\n', version: V2 });
    expect(typed(read, 'mine!\n').text).toBe('mine!\n');
  });

  it('a deleted file keeps the text and counts as unsaved even when the text equals what was read', () => {
    const gone = reduceEdit(saving(), { type: 'gone' });
    expect(gone).toMatchObject({ phase: 'gone', text: 'mine\n' });
    expect(hasUnsaved({ ...fresh(), phase: 'gone' })).toBe(true);
    expect(canSave(gone)).toBe(false);
  });

  it('a refusal and a lost connection keep the text, say why, and allow trying again', () => {
    for (const type of ['refused', 'offline'] as const) {
      const state = reduceEdit(saving(), { type, note: 'why' });
      expect(state).toMatchObject({ phase: type, text: 'mine\n', note: 'why' });
      expect(phaseWords(state)).toBe('why');
      expect(canSave(state)).toBe(true);
      expect(reduceEdit(state, { type: 'save-start' }).phase).toBe('saving');
    }
  });

  it('an answer that does not fit the phase changes nothing', () => {
    const clean = fresh();
    for (const event of [
      { type: 'saved', version: V2 },
      { type: 'changed', current: null },
      { type: 'gone' },
      { type: 'refused', note: 'x' },
      { type: 'offline', note: 'x' },
      { type: 'use-theirs' },
      { type: 'merged', text: 'x' },
    ] as const)
      expect(reduceEdit(clean, event)).toBe(clean);
  });
});

describe('what the file bar offers', () => {
  const file = { path: 'a.ts', size: 4, content: 'one\n' };
  it('offers Edit only when the daemon sent a version', () => {
    expect(editOffer({ ...file, version: V1 })).toEqual({ kind: 'edit', version: V1, content: 'one\n' });
    expect(editOffer(file)).toEqual({ kind: 'none' });
    expect(editOffer(null)).toEqual({ kind: 'none' });
  });
  it('gives the daemon reason for a file that stays read-only', () => {
    for (const readOnly of ['masked', 'not-text', 'too-large', 'linked'] as const) {
      const offer = editOffer({ ...file, readOnly });
      expect(offer.kind).toBe('read-only');
      if (offer.kind === 'read-only') expect(offer.why.length).toBeGreaterThan(10);
    }
    expect(editOffer({ ...file, redacted: true, version: V1 }).kind).toBe('read-only');
  });
});

describe('the words', () => {
  it('names every unsaved file in the question, five at most', () => {
    expect(unsavedQuestion(['a.ts']).message).toContain('a.ts has changes');
    const many = unsavedQuestion(['1', '2', '3', '4', '5', '6', '7']);
    expect(many.message).toContain('7 files');
    expect(many.message).toContain('and 2 more');
  });
});
