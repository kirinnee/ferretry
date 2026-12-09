import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { HandsFree, KeepOpenBanner } from '../../../app/components/voice-mode-phone.tsx';
import type { VoiceStreamHandle } from '../../../app/lib/stream/voice-stream.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/**
 * Voice mode with the phone put down: the screen held awake while it is on and let go on End, "Data used" matching the stream's
 * own byte counters (kept across a reopened stream), the pocket view after a quiet spell on a touch screen (a tap wakes it, End
 * ends), no pocket on a desktop, and the notice once the page has been hidden.
 */

let mounted: Mounted | null = null;
const realMatchMedia = window.matchMedia;
const visibility = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
let wake = { requests: 0, held: 0 };

beforeEach(() => {
  wake = { requests: 0, held: 0 };
  Object.defineProperty(navigator, 'wakeLock', {
    configurable: true,
    value: {
      request: async () => {
        wake.requests += 1;
        wake.held += 1;
        return {
          release: async () => {
            wake.held -= 1;
          },
          addEventListener: () => undefined,
        };
      },
    },
  });
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  window.matchMedia = realMatchMedia;
  Reflect.deleteProperty(navigator, 'wakeLock');
  if (visibility !== undefined) Object.defineProperty(document, 'visibilityState', visibility);
  else Reflect.deleteProperty(document, 'visibilityState');
});

const touchScreen = (fine: boolean) => {
  window.matchMedia = ((query: string) => ({ matches: fine && query === '(pointer: fine)' })) as never;
};
const streamOf = (sent: number, received: number): VoiceStreamHandle =>
  ({ bytesSent: () => sent, bytesReceived: () => received }) as unknown as VoiceStreamHandle;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('HandsFree: the screen wake lock', () => {
  test('is held while voice mode is on and released when it ends', async () => {
    touchScreen(false);
    mounted = await mount(<HandsFree end={() => undefined} state="listening" stream={null} />);
    await interact(() => sleep(5));
    expect(wake).toEqual({ requests: 1, held: 1 });
    await mounted.unmount();
    mounted = null;
    await sleep(5);
    expect(wake.held).toBe(0);
  });

  test('a browser without a wake lock draws and works the same', async () => {
    Reflect.deleteProperty(navigator, 'wakeLock');
    touchScreen(false);
    mounted = await mount(<HandsFree end={() => undefined} state="listening" stream={streamOf(1, 1)} />);
    expect(mounted.container.querySelector('[data-voice-mode-data-used]')).not.toBeNull();
  });
});

describe('HandsFree: data used', () => {
  test('says what the stream moved, sent plus received', async () => {
    touchScreen(true);
    mounted = await mount(
      <HandsFree end={() => undefined} state="listening" stream={streamOf(4_000_000, 8_345_678)} />,
    );
    expect(mounted.container.querySelector('[data-voice-mode-data-used]')?.textContent).toBe('Data used: 12 MB');
  });

  test('a reopened stream adds to the session, it does not start the count again', async () => {
    touchScreen(true);
    mounted = await mount(<HandsFree end={() => undefined} state="listening" stream={streamOf(500_000, 700_000)} />);
    expect(mounted.container.textContent).toContain('Data used: 1.2 MB');
    await mounted.render(<HandsFree end={() => undefined} state="listening" stream={streamOf(1_000_000, 2_000_000)} />);
    expect(mounted.container.textContent).toContain('Data used: 4.2 MB');
  });

  test('says nothing before a stream is open (the phone engine has none)', async () => {
    touchScreen(true);
    mounted = await mount(<HandsFree end={() => undefined} state="listening" stream={null} />);
    expect(mounted.container.querySelector('[data-voice-mode-data-used]')).toBeNull();
  });
});

describe('HandsFree: the pocket view', () => {
  test('after a quiet spell on a touch screen: black, the state in a word, one End; a tap elsewhere wakes it', async () => {
    touchScreen(false);
    mounted = await mount(<HandsFree end={() => undefined} pocketAfterMs={30} state="hearing" stream={null} />);
    expect(document.querySelector('[data-voice-mode-pocket]')).toBeNull();
    await interact(() => sleep(60));
    expect(document.querySelector('[data-voice-mode-pocket]')).not.toBeNull();
    expect(document.querySelector('[data-pocket-state]')?.textContent).toBe('Hearing');
    expect(document.querySelectorAll('[data-pocket-end]').length).toBe(1);
    // The press itself does not dismiss it (the click that follows would land beneath); the view's own click does.
    const view = document.querySelector('[data-voice-mode-pocket]') as HTMLElement;
    await interact(() => {
      view.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      view.dispatchEvent(new Event('touchstart', { bubbles: true }));
    });
    expect(document.querySelector('[data-voice-mode-pocket]')).not.toBeNull();
    await interact(() => {
      view.click();
    });
    expect(document.querySelector('[data-voice-mode-pocket]')).toBeNull();
    // ...and it comes back after another quiet spell.
    await interact(() => sleep(60));
    expect(document.querySelector('[data-voice-mode-pocket]')).not.toBeNull();
  });

  test('End ends voice mode, and touching End first does not dismiss the view out from under the click', async () => {
    touchScreen(false);
    let ended = 0;
    mounted = await mount(<HandsFree end={() => (ended += 1)} pocketAfterMs={30} state="listening" stream={null} />);
    await interact(() => sleep(60));
    const end = document.querySelector('[data-pocket-end]') as HTMLElement;
    await interact(() => {
      end.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(document.querySelector('[data-voice-mode-pocket]')).not.toBeNull();
    await interact(() => {
      end.click();
    });
    expect(ended).toBe(1);
  });

  test('never on a desktop (pointer: fine)', async () => {
    touchScreen(true);
    mounted = await mount(<HandsFree end={() => undefined} pocketAfterMs={20} state="listening" stream={null} />);
    await interact(() => sleep(60));
    expect(document.querySelector('[data-voice-mode-pocket]')).toBeNull();
  });

  test('leaves with voice mode: the view is gone when the panel is', async () => {
    touchScreen(false);
    mounted = await mount(<HandsFree end={() => undefined} pocketAfterMs={20} state="listening" stream={null} />);
    await interact(() => sleep(50));
    expect(document.querySelector('[data-voice-mode-pocket]')).not.toBeNull();
    await mounted.unmount();
    mounted = null;
    expect(document.querySelector('[data-voice-mode-pocket]')).toBeNull();
  });
});

describe('KeepOpenBanner', () => {
  test('says nothing until the page has been hidden, then says to keep Ferretry open until dismissed', async () => {
    mounted = await mount(<KeepOpenBanner />);
    const { container } = mounted;
    expect(container.textContent).toBe('');
    await interact(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(mounted.container.textContent).toContain('Keep Ferretry open while talking');
    await interact(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(mounted.container.textContent).toContain('Keep Ferretry open while talking');
    await interact(() => {
      (container.querySelector('button') as HTMLElement).click();
    });
    expect(mounted.container.textContent).toBe('');
  });
});
