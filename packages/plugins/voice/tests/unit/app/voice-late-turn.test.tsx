import { afterEach, describe, expect, test } from 'bun:test';
import { RouterProvider } from '@ferretry/app/testing';
import { ScreenHrefProvider } from '@ferretry/app';
import { CallBar } from '../../../app/features/call/call-bar.tsx';
import { createCallBoard } from '../../../app/features/call/call-board.ts';
import { BACKLOG_UNITS, backlogWatch } from '../../../app/lib/voice-mode/link-switch.ts';
import { NOT_SENT_SENTENCE, outcomeSentence } from '../../../app/lib/voice-mode/outcome-sentence.ts';
import { BEHIND_SENTENCE, statusSentence, type StatusInput } from '../../../app/lib/voice-mode/status-sentence.ts';
import { BEHIND_END_NOTICE } from '../../../app/lib/voice-mode/voice-mode-state.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { type Mounted, mount } from '../../support/app/dom.ts';

/**
 * A LATE TURN IS SAID OUT LOUD (the machine's engine is late with what the person said; the words are sent once it catches up):
 * the Talk button's sentence, the call bar's word, the failure's sentence, what ending the call says, and that a late machine is
 * never read as a bad connection.
 */
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const calm: StatusInput = {
  machine: 'desk',
  reconnecting: false,
  micState: { paused: false },
  pageVisible: true,
  speaking: false,
  machineVoice: false,
  echoPassed: false,
  interrupted: false,
  working: false,
  hearing: 'open',
  state: 'hearing',
  shown: 'hearing',
};

describe('the Talk button says a late turn will still be sent', () => {
  test('behind: "Still working on what you said. It will be sent. No need to repeat it."', () => {
    expect(statusSentence({ ...calm, behind: true })).toBe(BEHIND_SENTENCE);
    expect(BEHIND_SENTENCE).toBe('Still working on what you said. It will be sent. No need to repeat it.');
  });

  test('not behind: what it said before', () => {
    expect(statusSentence({ ...calm, behind: false })).toBe('Hearing you…');
    expect(statusSentence(calm)).toBe('Hearing you…');
  });

  test('a paused mic and a reconnect still come first', () => {
    expect(statusSentence({ ...calm, behind: true, reconnecting: true })).not.toBe(BEHIND_SENTENCE);
    expect(statusSentence({ ...calm, behind: true, micState: { paused: true } })).toContain('Mic paused');
  });
});

describe('a turn the machine was too late with is said out loud as not sent', () => {
  test.each(['engine_behind', 'engine_timeout'])('%s: "That was not sent. Please say it again."', code => {
    expect(outcomeSentence({ turn: 1, outcome: 'failed', code })).toBe(NOT_SENT_SENTENCE);
    expect(NOT_SENT_SENTENCE).toBe('That was not sent. Please say it again.');
  });

  test('another failure keeps its own sentence', () => {
    expect(outcomeSentence({ turn: 1, outcome: 'failed', code: 'engine_stopped' })).toBe(
      'The machine could not turn that into words. Try again.',
    );
  });
});

describe('a late machine is never a bad connection', () => {
  test('while the machine says it is behind, the backlog trigger does not run', () => {
    const watch = backlogWatch();
    const gap = { sent: BACKLOG_UNITS + 50, scanned: 0, idle: true };
    watch.observe({ nowMs: 0, ...gap });
    expect(watch.observe({ nowMs: 6_000, ...gap, behind: true })).toBe(false);
    // The clock starts again when the machine stops saying it: no half-spent wait carries over.
    expect(watch.observe({ nowMs: 7_000, ...gap })).toBe(false);
  });
});

describe('ending the call while the machine was late with the last words', () => {
  test('says they were not sent', () => {
    const store = createVoiceModeStore();
    store.start('f1', 'desk');
    store.setStatus('f1', { state: 'hearing', voice: 'none', sentence: BEHIND_SENTENCE, behind: true });
    store.end('f1');
    expect(store.get('f1').notice).toBe(BEHIND_END_NOTICE);
    expect(BEHIND_END_NOTICE).toBe('Your last words were not sent.');
  });

  test('says nothing extra when the machine was not behind', () => {
    const store = createVoiceModeStore();
    store.start('f1', 'desk');
    store.setStatus('f1', { state: 'hearing', voice: 'none', sentence: 'Hearing you…' });
    store.end('f1');
    expect(store.get('f1').notice).toBeNull();
  });

  test('an end that already has its own notice says it first, and what became of the last words after it', () => {
    const store = createVoiceModeStore();
    store.start('f1', 'desk');
    store.setStatus('f1', { state: 'hearing', voice: 'none', sentence: BEHIND_SENTENCE, behind: true });
    store.end('f1', 'The machine could not be reached.');
    expect(store.get('f1').notice).toBe('The machine could not be reached. Your last words were not sent.');
  });
});

describe('the call bar', () => {
  const bar = async (setup: (store: ReturnType<typeof createVoiceModeStore>) => void): Promise<string> => {
    const store = createVoiceModeStore();
    store.start('f1', 'desk');
    setup(store);
    const board = createCallBoard(store);
    mounted = await mount(
      <RouterProvider>
        <ScreenHrefProvider href={() => '/x'}>
          <CallBar board={board} call={{ ferretId: 'f1', daemon: 'desk', client: {} as never }} />
        </ScreenHrefProvider>
      </RouterProvider>,
    );
    return mounted.container.querySelector('.fy-call-bar__state')?.textContent ?? '';
  };

  test('says "Catching up" while the machine is late with a turn', async () => {
    const word = await bar(store =>
      store.setStatus('f1', { state: 'hearing', voice: 'none', sentence: BEHIND_SENTENCE, behind: true }),
    );
    expect(word).toBe('Catching up');
  });

  test('says what it said before when the machine is not late', async () => {
    const word = await bar(store => store.setStatus('f1', { state: 'hearing', voice: 'none', sentence: 'x' }));
    expect(word).toBe('Listening');
  });

  test('Muted and a paused mic come before it', async () => {
    const word = await bar(store => {
      store.setMuted('f1', true);
      store.setStatus('f1', { state: 'hearing', voice: 'none', sentence: 'x', behind: true });
    });
    expect(word).toBe('Muted');
  });
});
