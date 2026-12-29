import { afterEach, describe, expect, test } from 'bun:test';
import type { VoiceEngineView } from '../../../contract/index.ts';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import { pageClock } from '../../support/app/page-clock.ts';

const { wait: clockWait } = pageClock();

/**
 * Talk on a machine with no speech: the sentence above the composer OFFERS the install (the same route Settings uses), shows
 * the machine's progress, and — when speech is ready — STARTS VOICE MODE by itself (r11 D2: Talk started the install and
 * "starts listening when it is ready"). Talk's own press starts the install; this notice never installs without a press.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const view = (patch: Partial<VoiceEngineView> = {}): VoiceEngineView => ({
  state: 'not_installed',
  machine: 'desk',
  label: 'Speech is not installed on desk',
  sizeBytes: 698_905_830,
  doneBytes: 0,
  loaded: false,
  ...patch,
});

const settle = (ms = 1_300): Promise<void> => clockWait(ms);

const rig = (answers: (route: string) => unknown) => {
  const calls: string[] = [];
  const client = {
    call: async (route: string) => {
      calls.push(route);
      return answers(route);
    },
    // A stream that opens and says nothing: voice mode, once started, stays on.
    socket: () => ({ send: () => undefined, close: () => undefined }),
  };
  const store = createVoiceModeStore();
  return { calls, client, store };
};

const show = async (
  r: ReturnType<typeof rig>,
  installing = false,
  sentence = 'Voice mode needs speech installed on desk.',
) => {
  mounted = await mount(
    <VoiceModeSlot
      client={r.client as never}
      createMic={() => ({ start: async () => undefined, setMuted: () => undefined, stop: () => undefined })}
      fallback={<i />}
      ferretId="f1"
      store={r.store}
      turn={undefined}
    />,
  );
  await interact(() =>
    r.store.end('f1', sentence, {
      machine: 'desk',
      sizeBytes: 698_905_830,
      installing,
    }),
  );
};
const text = (): string => mounted?.container.querySelector('[data-voice-mode-notice]')?.textContent ?? '';
const press = async (selector: string): Promise<void> =>
  await interact(() => (mounted?.container.querySelector(selector) as HTMLButtonElement | null)?.click());

describe('the install offer above the composer', () => {
  test('names the machine and the size on one button, and installs nothing until it is pressed', async () => {
    const r = rig(() => view());
    await show(r);
    expect(text()).toContain('Voice mode needs speech installed on desk.');
    expect(mounted?.container.querySelector('[data-voice-install]')?.textContent).toContain(
      'Install speech (699 MB) on desk',
    );
    expect(r.calls).toEqual([]);
  });

  test('pressing it is ONE install call, then progress, then voice mode STARTS BY ITSELF', async () => {
    let reads = 0;
    const r = rig(route => {
      if (route === 'POST /v1/voice/engine/install') return view({ state: 'installing', doneBytes: 100_000_000 });
      reads += 1;
      return reads < 2
        ? view({ state: 'installing', doneBytes: 300_000_000 })
        : view({ state: 'ready', doneBytes: 698_905_830 });
    });
    await show(r);
    await press('[data-voice-install]');
    await interact(() => Promise.resolve());
    expect(r.calls.filter(call => call.startsWith('POST'))).toEqual(['POST /v1/voice/engine/install']);
    expect(mounted?.container.querySelector('[data-voice-install-progress]')).not.toBeNull();
    expect(text()).toContain('Installing speech on desk');
    await settle(1_200);
    await settle(1_200);
    await settle(1_200);
    // Ready: no one has to press Talk again. Voice mode is on, on the machine the offer named, and the notice is gone.
    expect(r.store.get('f1')).toMatchObject({ active: true, machine: 'desk', notice: null });
    expect(r.calls.filter(call => call.startsWith('POST')).at(-1)).toBe('POST /v1/voice/warm'); // the models load at once here too
    expect(mounted?.container.querySelector('[data-voice-install]')).toBeNull();
    expect(mounted?.container.querySelector('[data-voice-mode-notice]')).toBeNull();
  });

  test('an install that is already going shows its progress at once', async () => {
    const r = rig(() => view({ state: 'installing', doneBytes: 349_452_915 }));
    await show(r, true);
    expect(mounted?.container.querySelector('[data-voice-install]')).toBeNull();
    expect(mounted?.container.querySelector('[data-voice-install-progress]')).not.toBeNull();
    await settle();
    expect(text()).toContain('349 MB of 699 MB');
  });

  test('an install whose test waits for memory says that, not a bar that stands still', async () => {
    const r = rig(() => view({ state: 'installing', doneBytes: 698_905_830, waiting: true }));
    await show(r, true);
    await settle();
    expect(text()).toContain('The test waits for memory another part of voice is using.');
    expect(text()).not.toContain('Installing speech on desk');
  });

  test('a refused install says why and offers Try again', async () => {
    const r = rig(() => {
      throw new Error('disk is full');
    });
    await show(r);
    await press('[data-voice-install]');
    await settle(50);
    expect(mounted?.container.querySelector('[data-voice-install-error]')?.textContent).toContain('disk is full');
    expect(mounted?.container.querySelector('[data-voice-install]')?.textContent).toContain('Try again');
  });

  test('a machine that stops answering while it installs says so and offers Try again', async () => {
    const r = rig(route => {
      if (route === 'POST /v1/voice/engine/install') return view({ state: 'installing', doneBytes: 1 });
      throw new Error('lost desk');
    });
    await show(r);
    await press('[data-voice-install]');
    await settle();
    expect(mounted?.container.querySelector('[data-voice-install-error]')?.textContent).toContain('lost desk');
    // Nobody knows whether the install goes on over there, so the first line claims neither.
    expect(text()).toContain('desk stopped answering while speech was installing.');
    expect(text()).not.toContain('Speech is not installed');
    expect(mounted?.container.querySelector('[data-voice-install]')?.textContent).toContain('Try again');
  });

  test('a machine that reports the install failed says its own sentence', async () => {
    const r = rig(() =>
      view({ state: 'failed', failure: { code: 'no_disk', sentence: 'The disk is full.' } as never }),
    );
    await show(r);
    await press('[data-voice-install]');
    await settle(50);
    expect(mounted?.container.querySelector('[data-voice-install-error]')?.textContent).toBe('The disk is full.');
  });

  test('an install that Talk started and that failed no longer says it is installing', async () => {
    const r = rig(() =>
      view({ state: 'failed', failure: { code: 'no_disk', sentence: 'The disk is full.' } as never }),
    );
    await show(r, true, 'Installing speech on desk…');
    await settle(1_200);
    expect(text()).toContain('Speech is not installed on desk.');
    expect(text()).toContain('The disk is full.');
    expect(text()).not.toContain('Installing');
  });

  test('Dismiss clears the notice', async () => {
    const r = rig(() => view());
    await show(r);
    await interact(() =>
      (
        mounted?.container.querySelector('.fy-voice-mode-notice__actions button:last-child') as HTMLButtonElement | null
      )?.click(),
    );
    expect(mounted?.container.querySelector('[data-voice-mode-notice]')).toBeNull();
  });
});
