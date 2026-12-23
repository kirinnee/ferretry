import { describe, expect, test } from 'bun:test';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';

const STARTING = { state: 'loading', voice: 'none', sentence: 'Starting voice mode…', micStarting: true } as const;

describe('which ferrets are in voice mode', () => {
  test('a ferret starts off, and starting names the machine', () => {
    const store = createVoiceModeStore();
    expect(store.get('f1')).toEqual({
      active: false,
      machine: '',
      notice: null,
      session: '',
      muted: false,
      status: STARTING,
      replyMuted: false,
    });
    store.start('f1', 'desk');
    expect(store.get('f1')).toEqual({
      active: true,
      machine: 'desk',
      notice: null,
      session: expect.stringMatching(/^vm-[0-9a-f-]{36}$/u),
      muted: false,
      status: STARTING,
      replyMuted: false,
    });
    expect(store.get('f2').active).toBe(false);
  });

  test('ending with a sentence leaves it until it is dismissed, and the next start clears it', () => {
    const store = createVoiceModeStore();
    store.start('f1', 'desk');
    store.end('f1', 'Lost desk.');
    expect(store.get('f1')).toEqual({
      active: false,
      machine: 'desk',
      notice: 'Lost desk.',
      session: '',
      muted: false,
      status: STARTING,
      replyMuted: false,
    });
    store.dismiss('f1');
    expect(store.get('f1').notice).toBeNull();
    store.end('f1', 'again');
    store.start('f1', 'desk');
    expect(store.get('f1').notice).toBeNull();
  });

  test('ending a ferret that is not on says nothing and wakes nobody', () => {
    const store = createVoiceModeStore();
    let woken = 0;
    store.subscribe(() => {
      woken += 1;
    });
    store.end('f1');
    store.dismiss('f1');
    expect(woken).toBe(0);
    store.start('f1', 'desk');
    store.dismiss('f1'); // a running voice mode is not dismissed
    expect(store.get('f1').active).toBe(true);
    store.end('f1');
    expect(store.get('f1').active).toBe(false);
    expect(woken).toBe(2);
  });

  test('a listener stops hearing once it unsubscribes, and a snapshot is stable until something changes', () => {
    const store = createVoiceModeStore();
    let woken = 0;
    const off = store.subscribe(() => {
      woken += 1;
    });
    store.start('f1', 'desk');
    const first = store.get('f1');
    expect(store.get('f1')).toBe(first);
    off();
    store.end('f1');
    expect(woken).toBe(1);
  });
});

describe('V1: a voice-mode session', () => {
  test('is named once when voice mode starts, is kept while it runs (a reconnect reads the same name), and is new the next time', () => {
    let minted = 0;
    const store = createVoiceModeStore(() => {
      minted += 1;
      return `vm-session-${minted}`;
    });
    store.start('f1', 'desk');
    expect(store.get('f1').session).toBe('vm-session-1');
    // Nothing that happens inside the session renames it: not a re-render, not a reopened stream.
    expect(store.get('f1').session).toBe('vm-session-1');
    store.end('f1');
    expect(store.get('f1').session).toBe('');
    store.start('f1', 'desk');
    expect(store.get('f1').session).toBe('vm-session-2');
    expect(minted).toBe(2);
  });

  test('two ferrets are two sessions', () => {
    const store = createVoiceModeStore();
    store.start('f1', 'desk');
    store.start('f2', 'desk');
    expect(store.get('f1').session).not.toBe(store.get('f2').session);
  });

  test('the panel offers its machine voice for live lines, per ferret, and takes it back', () => {
    const store = createVoiceModeStore();
    const sink = { say: () => true, outdate: () => undefined, quiet: () => undefined };
    expect(store.live('f1')).toBeUndefined();
    store.attachLive('f1', sink);
    expect(store.live('f1')).toBe(sink);
    expect(store.live('f2')).toBeUndefined();
    store.attachLive('f1', null);
    expect(store.live('f1')).toBeUndefined();
  });
});

describe('voice mode has one engine: the machine', () => {
  test('the store has no phone engine to hand the loop to', () => {
    const store = createVoiceModeStore();
    store.start('f1', 'desk');
    expect(Object.keys(store.get('f1')).sort()).toEqual(
      ['active', 'machine', 'muted', 'notice', 'replyMuted', 'session', 'status'].sort(),
    );
    expect('fallBack' in store).toBe(false);
    expect('reopen' in store).toBe(false);
  });

  test('a notice can carry Retry (the machine could not be reached) and the next start clears it', () => {
    const store = createVoiceModeStore();
    store.start('f1', 'desk');
    store.end('f1', 'Your machine cannot be reached.', undefined, true);
    expect(store.get('f1')).toMatchObject({ active: false, notice: 'Your machine cannot be reached.', retry: true });
    store.end('f1', 'No retry here.');
    expect(store.get('f1').retry).toBeUndefined();
    store.start('f1', 'desk');
    expect(store.get('f1').retry).toBeUndefined();
  });

  test('ending a voice mode that is on leaves its sentence and forgets the rest', () => {
    const store = createVoiceModeStore();
    store.start('f1', 'desk');
    store.end('f1', 'The microphone could not be opened.');
    expect(store.get('f1')).toEqual({
      active: false,
      machine: 'desk',
      notice: 'The microphone could not be opened.',
      session: '',
      muted: false,
      status: STARTING,
      replyMuted: false,
    });
  });

  test("Mute is the person's and is kept for the whole voice mode (a reopened stream reads it); a new voice mode starts unmuted", () => {
    const store = createVoiceModeStore();
    store.setMuted('f1', true);
    expect(store.get('f1').muted).toBe(false); // not on: nothing to mute
    store.start('f1', 'desk');
    store.setMuted('f1', true);
    expect(store.get('f1').muted).toBe(true);
    let woken = 0;
    store.subscribe(() => {
      woken += 1;
    });
    store.setMuted('f1', true);
    expect(woken).toBe(0);
    store.end('f1');
    store.start('f1', 'desk');
    expect(store.get('f1').muted).toBe(false);
  });
});

describe('what the runner says it is doing', () => {
  test('a new voice mode starts as loading; the runner replaces it; a change only wakes listeners; ending forgets it', () => {
    const store = createVoiceModeStore();
    store.setStatus('f1', { state: 'listening', voice: 'none', sentence: 'x' });
    expect(store.get('f1').status).toEqual(STARTING); // not on: nothing to say
    store.start('f1', 'desk');
    expect(store.get('f1').status).toEqual(STARTING);
    store.setStatus('f1', { state: 'listening', voice: 'machine', sentence: 'Speaking.' });
    expect(store.get('f1').status).toEqual({ state: 'listening', voice: 'machine', sentence: 'Speaking.' });
    let woken = 0;
    store.subscribe(() => {
      woken += 1;
    });
    store.setStatus('f1', { state: 'listening', voice: 'machine', sentence: 'Speaking.' });
    expect(woken).toBe(0);
    store.end('f1');
    store.start('f1', 'desk');
    expect(store.get('f1').status).toEqual(STARTING);
  });
});
