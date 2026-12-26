import { describe, expect, test } from 'bun:test';
import {
  nameOfFerret,
  PROMPT_HOW_TO_RESOLVE,
  PROMPT_WHY,
  promptEntry,
  promptSubject,
  promptWait,
  questionStands,
  readPrompt,
  promptKey,
  promptRefOfKey,
} from '../../../../daemon/prompts/lib/prompt-wait.ts';

const permission = { id: '0123456789abcdef', tool: 'Bash', what: 'rm -rf build', question: 'Do you want to proceed?' };
const dialog = { id: 'fedcba9876543210', title: 'Make auto mode your default?' };

describe('what a ferret parked on a prompt is waiting on', () => {
  test('a permission prompt keeps the tool, what it is about and the question as its words, keyed by the prompt’s own id', () => {
    expect(promptWait({ turnState: 'needs-input', permissionRequest: permission })).toEqual({
      ref: { kind: 'permission', prompt: permission.id },
      words: 'Permission: Bash rm -rf build. Do you want to proceed?',
    });
  });

  test('a permission prompt that names nothing it is about is the tool alone', () => {
    const { what: _what, ...bare } = permission;
    expect(promptWait({ turnState: 'needs-input', permissionRequest: bare })?.words).toBe(
      'Permission: Bash. Do you want to proceed?',
    );
  });

  test('a harness dialog is read when there is no permission prompt', () => {
    expect(promptWait({ turnState: 'needs-input', dialog })).toEqual({
      ref: { kind: 'dialog', prompt: dialog.id },
      words: 'Dialog: Make auto mode your default?',
    });
  });

  test('the pane’s own words are the last resort, kept whole on one line and keyed by a digest of all of them', () => {
    const long = `Trust\nthis folder? ${'x'.repeat(400)}`;
    const wait = promptWait({ turnState: 'needs-input', prompt: long });
    expect(wait?.ref.kind).toBe('prompt');
    expect(wait?.ref.prompt).toMatch(/^[0-9a-f]{32}$/u);
    expect(wait?.words).toHaveLength('Trust this folder? '.length + 400);
    expect(wait?.words).not.toContain('\n');
    expect(promptWait({ turnState: 'needs-input', prompt: 'Trust this folder?' })?.words).toBe('Trust this folder?');
  });

  test('two long prompts that share their first 239 characters are two different waits', () => {
    const prefix = 'x'.repeat(300);
    const first = promptWait({ turnState: 'needs-input', prompt: `${prefix} first` });
    const second = promptWait({ turnState: 'needs-input', prompt: `${prefix} second` });
    expect(first?.ref).not.toEqual(second?.ref);
    expect(promptKey(first!.ref)).not.toBe(promptKey(second!.ref));
  });

  test('whitespace alone does not make a prompt another prompt', () => {
    expect(promptWait({ turnState: 'needs-input', prompt: 'Trust   this\nfolder?' })?.ref).toEqual(
      promptWait({ turnState: 'needs-input', prompt: ' Trust this folder? ' })?.ref,
    );
  });

  test('a permission prompt wins over a dialog behind the same wait', () => {
    expect(promptWait({ turnState: 'needs-input', permissionRequest: permission, dialog })?.ref.kind).toBe(
      'permission',
    );
  });

  test('a ferret that is not parked on a prompt waits on nothing here: a question is its own card', () => {
    expect(promptWait(undefined)).toBeUndefined();
    expect(promptWait({ turnState: 'working', permissionRequest: permission })).toBeUndefined();
    expect(promptWait({ turnState: 'needs-input' })).toBeUndefined();
    expect(promptWait({ turnState: 'needs-input', prompt: '  ' })).toBeUndefined();
    expect(promptWait({ turnState: 'needs-input', permissionRequest: { id: 1 }, dialog: 'x' })).toBeUndefined();
  });
});

describe('what one look at a pane means for the card', () => {
  test('a parked pane is waiting', () => {
    expect(readPrompt({ turnState: 'needs-input', permissionRequest: permission }).kind).toBe('waiting');
  });

  test('a pane that is working, or at the owner’s turn, or parked on a question of its own, positively ended the wait', () => {
    expect(readPrompt({ turnState: 'working' })).toEqual({ kind: 'ended' });
    expect(readPrompt({ turnState: 'your-turn' })).toEqual({ kind: 'ended' });
    expect(readPrompt({ turnState: 'needs-input' })).toEqual({ kind: 'ended' });
  });

  test('nothing recorded or nothing readable is no evidence either way', () => {
    expect(readPrompt(undefined)).toEqual({ kind: 'unknown' });
    expect(readPrompt({})).toEqual({ kind: 'unknown' });
  });
});

describe('the card’s subject and the entry it is kept under on the Agenda', () => {
  test('the subject is the ferret’s NAME and what it waits on, one short line; the prompt’s own words are the context', () => {
    expect(promptSubject('Zelda', { kind: 'permission', prompt: 'a' })).toBe('Zelda is waiting for permission');
    expect(promptSubject('Zelda', { kind: 'dialog', prompt: 'a' })).toBe('Zelda is waiting for your choice');
    expect(promptSubject('Zelda', { kind: 'prompt', prompt: 'a' })).toBe('Zelda is waiting for your answer');
  });

  test('a callsign is said with a capital ("Derron", never "derron")', () => {
    expect(promptSubject('derron', { kind: 'dialog', prompt: 'a' })).toBe('Derron is waiting for your choice');
    expect(promptSubject('mary-jane', { kind: 'dialog', prompt: 'a' })).toBe('Mary-jane is waiting for your choice');
  });

  test('a ferret Ferrets says is unnamed (its name is its id) is no name: the roster’s name is dropped, so the card says "A ferret"', () => {
    expect(nameOfFerret({ name: 'mxkpfrbl-1dcb94eb', unnamed: true })).toBeUndefined();
    expect(nameOfFerret({ name: 'derron' })).toBe('derron');
    expect(nameOfFerret({})).toBeUndefined();
    const named = nameOfFerret({ name: 'mxkpfrbl-1dcb94eb', unnamed: true });
    expect(promptSubject(named, { kind: 'dialog', prompt: 'a' })).toBe('A ferret is waiting for your choice');
  });

  test('a long id cut to the 64 characters a name holds is no more a name than a short one', () => {
    for (const length of [64, 65, 100, 128]) {
      const id = 'a'.repeat(length);
      const named = nameOfFerret({ name: id.slice(0, 64), unnamed: true });
      expect(named).toBeUndefined();
      expect(promptSubject(named, { kind: 'dialog', prompt: 'a' })).toBe('A ferret is waiting for your choice');
    }
  });

  test('with no name to read the subject says "A ferret", never an id', () => {
    expect(promptSubject(undefined, { kind: 'dialog', prompt: 'a' })).toBe('A ferret is waiting for your choice');
    expect(promptSubject('  ', { kind: 'dialog', prompt: 'a' })).toBe('A ferret is waiting for your choice');
  });

  test('the why is one short sentence of what to do; how to resolve adds, never repeats, it (fy agenda prints both)', () => {
    expect(PROMPT_WHY).toBe('It cannot go on until it gets an answer.');
    expect(PROMPT_HOW_TO_RESOLVE).toBe('Open its chat and answer there. Then this closes by itself.');
    expect(PROMPT_WHY).not.toContain('waiting');
    expect(PROMPT_HOW_TO_RESOLVE).not.toContain(PROMPT_WHY.replace('.', ''));
    expect(PROMPT_HOW_TO_RESOLVE).not.toBe(PROMPT_WHY);
    expect(PROMPT_HOW_TO_RESOLVE.toLowerCase()).not.toContain('console');
  });

  test('the entry is the same for the same prompt, occurrence and ferret, and another for any other', () => {
    const ref = { kind: 'permission', prompt: permission.id } as const;
    expect(promptEntry('lead', ref, 1)).toMatch(/^p:permission:[0-9a-f]{40}$/u);
    expect(promptEntry('lead', ref, 1)).toBe(promptEntry('lead', ref, 1));
    expect(promptEntry('lead', ref, 2)).not.toBe(promptEntry('lead', ref, 1));
    expect(promptEntry('other', ref, 1)).not.toBe(promptEntry('lead', ref, 1));
    expect(promptEntry('lead', { kind: 'dialog', prompt: permission.id }, 1)).not.toBe(promptEntry('lead', ref, 1));
  });
});

describe('promptRefOfKey', () => {
  test('is the inverse of promptKey, whatever the prompt id holds', () => {
    for (const ref of [
      { kind: 'permission', prompt: '0123456789abcdef' },
      { kind: 'dialog', prompt: 'a:b:c' },
      { kind: 'prompt', prompt: 'ff00' },
    ] as const)
      expect(promptRefOfKey(promptKey(ref))).toEqual(ref);
  });

  test('is nothing for a key that names no wait', () => {
    for (const key of ['nonsense', 'unknown:x', 'permission:', ':x', '']) expect(promptRefOfKey(key)).toBeUndefined();
  });
});

describe('whether a structured question still stands', () => {
  const stored = { ok: true, value: { toolUseId: 'toolu_1' } } as const;
  const none = { ok: true, value: undefined } as const;

  test('is yes while one is stored and not stamped answered, no when none is stored or the stored one was answered', () => {
    expect(questionStands(stored, none)).toBe(true);
    expect(questionStands(stored, { ok: true, value: { toolUseId: 'toolu_0' } })).toBe(true);
    expect(questionStands(none, none)).toBe(false);
    expect(questionStands(none, stored)).toBe(false);
    // Answered but not yet cleared: it must not hide an unreadable dialog after it.
    expect(questionStands(stored, { ok: true, value: { toolUseId: 'toolu_1' } })).toBe(false);
  });

  test('is yes when either read failed: nothing is told twice on a guess', () => {
    expect(questionStands({ ok: false }, none)).toBe(true);
    expect(questionStands(none, { ok: false })).toBe(true);
  });
});
