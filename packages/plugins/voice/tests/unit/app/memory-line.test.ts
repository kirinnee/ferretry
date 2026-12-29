import { describe, expect, test } from 'bun:test';
import type { ReplyVoiceView, VoiceEngineView } from '../../../contract/index.ts';
import { replyMemory, speechMemory } from '../../../app/features/settings/memory-line.ts';
import { switchLabel } from '../../../app/features/settings/switch-label.ts';

/** The memory line speaks for the engine that REALLY runs, never for the one the picker would choose. */

const CHOICE: NonNullable<VoiceEngineView['choice']> = {
  selected: 'google',
  options: [
    { id: 'google', label: 'Large', description: 'd', credit: 'c', sizeBytes: 1 },
    { id: 'google-small', label: 'Small', description: 'd', credit: 'c', sizeBytes: 1 },
  ],
};

const view = (over: Partial<VoiceEngineView>): VoiceEngineView => ({
  state: 'ready',
  machine: 'ubuntu',
  label: 'Speech',
  sizeBytes: 1,
  doneBytes: 1,
  loaded: false,
  ...over,
});

describe('the speech memory line', () => {
  test('the fast engine runs although the Google model is picked: its measured figure, not about 2 GB', () => {
    const memory = speechMemory(
      view({
        choice: CHOICE,
        runtime: { kind: 'native', threads: 4, sentence: 'Fast voice.' },
        selfTest: { loadMs: 1, decodeMs: 1, memoryMb: 912.4 },
      }),
    );
    expect(memory.of).toBe('measured');
    expect(memory.words).toContain('912 MiB');
    expect(memory.words).not.toContain('about 2 GB');
  });

  test('the built-in engine runs with nothing measured yet: no figure is claimed', () => {
    const memory = speechMemory(view({ runtime: { kind: 'wasm', threads: 1, sentence: 'Slow voice, because x.' } }));
    expect(memory).toEqual({ of: 'unknown', words: 'uses memory' });
  });

  test('Google runs: the picked model’s own figure, as before', () => {
    const run = { kind: 'google', sentence: 'Fast voice.' } as const;
    expect(speechMemory(view({ choice: CHOICE, runtime: run })).words).toContain('about 2 GB');
    expect(speechMemory(view({ choice: { ...CHOICE, selected: 'google-small' }, runtime: run })).words).toContain(
      'about 1 GB',
    );
  });

  test('installing or failed: the plan is not known to the page, so no figure is claimed', () => {
    expect(speechMemory(view({ state: 'installing', choice: CHOICE }))).toEqual({
      of: 'unknown',
      words: 'uses memory',
    });
    expect(speechMemory(view({ state: 'failed', choice: CHOICE }))).toEqual({ of: 'unknown', words: 'uses memory' });
  });

  test('not installed: the plan is Google’s when the machine can run it, nobody’s figure when not', () => {
    expect(speechMemory(view({ state: 'not_installed', choice: CHOICE })).words).toContain('about 2 GB');
    expect(speechMemory(view({ state: 'not_installed' }))).toEqual({ of: 'unknown', words: 'uses memory' });
  });
});

describe('the reply voice memory line', () => {
  const reply = (over: Partial<ReplyVoiceView>): ReplyVoiceView => ({
    state: 'ready',
    machine: 'ubuntu',
    label: 'Voice',
    sizeBytes: 1,
    doneBytes: 1,
    loaded: false,
    ...over,
  });

  test('what its last test measured, when there is one', () => {
    const selfTest = { loadMs: 1, speakMs: 1, audioMs: 1, realTimeFactor: 1, memoryMb: 401 };
    expect(replyMemory(reply({ selfTest }))).toContain('401 MiB');
  });

  test('the estimate it was sized by, before any test', () => {
    expect(replyMemory(reply({ state: 'not_installed' }))).toContain('0.8 GB');
  });
});

describe('the switch button', () => {
  test('on the slow voice it fetches the fast voice; on the fast voice only what was picked', () => {
    expect(switchLabel('wasm', '700 MB')).toBe('Switch to the fast voice (700 MB)');
    expect(switchLabel('native', '700 MB')).toBe('Switch to the picked voice (700 MB)');
  });
});
