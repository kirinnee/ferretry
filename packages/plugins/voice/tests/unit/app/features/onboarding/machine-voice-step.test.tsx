/**
 * NEW MACHINE SETUP › "Voice on this machine" (B5-23, B5-26): the machine's own step. It is the Voice mode set-up drawn inside
 * a daemon step, with a Done and a Skip in the footer, and the phone's own voice among the reply voices.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import type { StepAct, StepHost } from '@ferretry/kernel/contract';
import { MACHINE_VOICE_LINE, MachineVoiceStep } from '../../../../../app/features/onboarding/machine-voice-step.tsx';
import { LiveVoiceSettingsProvider } from '../../../../../app/hooks/use-live-voice-settings.ts';
import { LiveVoiceSettingsStore } from '../../../../../app/lib/voice-chat/live-settings.ts';
import manifest from '../../../../../manifest.ts';
import { daemonConnection } from '../../../../../app/shell-voice.ts';
import { interact, type Mounted, mount } from '../../../../support/app/dom.ts';

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const daemon = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'http://127.0.0.1:1', deviceId: 'token-a' });
const settle = (): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, 30)));

/** A machine with nothing installed, in the middle of installing speech (so the progress shows), or ready. */
const machine = (engine: 'not_installed' | 'installing' | 'ready') => {
  const view = (state: string, label: string, size: number, done: number) => ({
    state,
    machine: 'Studio Mac',
    label,
    sizeBytes: size,
    doneBytes: done,
    loaded: false,
  });
  return {
    createClient: async () =>
      ({
        request: async (path: string, schema: { parse: (value: unknown) => unknown }) =>
          schema.parse(
            path.startsWith('/v1/voice/reply-voice')
              ? view('not_installed', 'Kokoro 82M', 164_022_376, 0)
              : view(
                  engine,
                  'Parakeet TDT 0.6B v3',
                  698_905_830,
                  engine === 'ready' ? 698_905_830 : engine === 'installing' ? 349_452_915 : 0,
                ),
          ),
      }) as never,
  };
};

const host = () => {
  const calls: string[] = [];
  let act: StepAct | null = null;
  const step: StepHost = {
    phase: 'daemon',
    appliesTo: [],
    segment: {},
    remember: () => undefined,
    ready: () => void calls.push('ready'),
    skip: why => void calls.push(`skip:${why}`),
    notNeeded: () => undefined,
    commit: () => undefined,
    done: () => void calls.push('done'),
    busy: () => undefined,
    next: () => void calls.push('next'),
    back: () => undefined,
    act: next => {
      act = next;
    },
  };
  return { step, calls, act: () => act };
};

const view = async (engine: 'not_installed' | 'installing' | 'ready', h = host()) => {
  const store = new LiveVoiceSettingsStore(null);
  mounted = await mount(
    <LiveVoiceSettingsProvider store={store}>
      <MachineVoiceStep connection={daemon} step={h.step} createClient={machine(engine).createClient} />
    </LiveVoiceSettingsProvider>,
  );
  await settle();
  return { h, store };
};

describe('the machine voice step', () => {
  it('is declared as a daemon step of the Voice group that IS asked (an `asked: false` step is never drawn)', () => {
    expect(manifest.onboarding).toContainEqual({
      id: 'machine',
      title: 'Voice on this machine',
      order: 70,
      side: 'daemon',
      group: 'Voice',
      stepHost: true,
    });
  });

  it('says voice mode listens on the machine, and offers the install, the reply voices and no heading of the older section', async () => {
    const { h } = await view('not_installed');
    const text = mounted?.container.textContent ?? '';
    expect(text).toContain(MACHINE_VOICE_LINE);
    expect(text).toContain('Install on Studio Mac (699 MB)');
    expect(text).toContain("Phone's own voice");
    // The step's own line is the only introduction: the optional section's heading is not repeated.
    expect(mounted?.container.querySelector('.fy-vm-setup-head')).toBeNull();
    expect(h.calls).toContain('ready');
  });

  it('shows the progress of a speech download that is going on', async () => {
    await view('installing');
    const bar = mounted?.container.querySelector('[data-voice-engine-progress]');
    expect(bar?.getAttribute('aria-valuenow')).toBe('50');
    expect(mounted?.container.textContent).toContain('Downloading to Studio Mac');
  });

  it('RED→GREEN B5-23 (before: nowhere to Skip): the footer answers with Done and skips with Skip, and gives the footer back when it leaves', async () => {
    const { h } = await view('not_installed');
    const act = h.act();
    expect(act?.label).toBe('Next');
    expect(act?.quiet?.label).toBe('Skip for now');
    // The host's real moves: Skip is `skip('not-needed')` (record `skipped`, drop the page), Done is `next()` (record `done`, go on).
    act?.quiet?.onClick();
    expect(h.calls).toContain('skip:not-needed');
    expect(h.calls).not.toContain('next');
    expect(h.calls).not.toContain('done');
    act?.onClick();
    expect(h.calls).toContain('next');
    await mounted?.unmount();
    mounted = null;
    expect(h.act()).toBeNull();
  });

  it("the phone's own voice can be picked without installing anything, and is this device's choice", async () => {
    const { store } = await view('not_installed');
    const radio = Array.from(mounted?.container.querySelectorAll('input[type="radio"]') ?? []).find(input =>
      input.closest('label')?.textContent?.includes("Phone's own voice"),
    ) as HTMLInputElement;
    await interact(() => radio.click());
    expect(store.get().replyOnPhone).toBe(true);
    expect(mounted?.container.querySelector('[data-voice-phone-hear-it]')).not.toBeNull();
  });

  it('a host with no footer (no act) still draws the page', async () => {
    const h = host();
    const noFooter: StepHost = { ...h.step, act: undefined as never };
    mounted = await mount(
      <MachineVoiceStep connection={daemon} step={noFooter} createClient={machine('ready').createClient} />,
    );
    await settle();
    expect(mounted.container.querySelector('[data-voice-machine-step]')).not.toBeNull();
  });
});
