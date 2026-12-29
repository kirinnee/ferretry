/**
 * B5-23 review, block 3: an install that runs on the machine keeps its progress honest and can be stopped.
 *
 *   - one failed status read is retried (the bar does not freeze on the last number);
 *   - three failed reads in a row clear the bar, say the page lost touch, and "Check again" reads from the top;
 *   - Cancel asks the machine to stop, and what the machine answers (a plain terminal sentence) is what is shown.
 *
 * It runs the real Voice mode settings over a fake machine; the poll is the real one, once a second.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { LiveVoiceSettingsProvider } from '../../../../../app/hooks/use-live-voice-settings.ts';
import { VoiceModeSettings } from '../../../../../app/features/settings/voice-mode-settings.tsx';
import { LiveVoiceSettingsStore } from '../../../../../app/lib/voice-chat/live-settings.ts';
import { daemonConnection } from '../../../../../app/shell-voice.ts';
import { interact, type Mounted, mount } from '../../../../support/app/dom.ts';
import { pageClock } from '../../../../support/app/page-clock.ts';

const { wait: clockWait } = pageClock();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const daemon = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'http://127.0.0.1:1', deviceId: 'token-a' });
const wait = (ms: number): Promise<void> => clockWait(ms);

type Read = Record<string, unknown> | Error;
const installing = { state: 'installing', sizeBytes: 100_000_000, doneBytes: 50_000_000 };
const ready = { state: 'ready', sizeBytes: 100_000_000, doneBytes: 100_000_000 };
const CANCELLED = 'You cancelled the install. Nothing half-downloaded was kept.';
const cancelled = {
  state: 'failed',
  sizeBytes: 100_000_000,
  doneBytes: 0,
  failure: { code: 'cancelled', sentence: CANCELLED },
};
const idle = { state: 'not_installed', sizeBytes: 100_000_000, doneBytes: 0 };

/** A machine whose speech engine and reply voice answer each read from a script (the last one repeats). */
function machine(script: { engine?: readonly Read[]; reply?: readonly Read[] }, cancelAnswer: Read = cancelled) {
  const posts: string[] = [];
  const next = (reads: readonly Read[], at: { n: number }): Read => reads[Math.min(at.n++, reads.length - 1)] ?? idle;
  const engineAt = { n: 0 };
  const replyAt = { n: 0 };
  const full = (label: string, read: Read): Read =>
    read instanceof Error ? read : { machine: 'Studio Mac', label, loaded: false, ...read };
  return {
    posts,
    createClient: async () =>
      ({
        request: async (
          path: string,
          schema: { parse: (value: unknown) => unknown },
          options?: { method?: string },
        ) => {
          if (options?.method === 'POST' && path.split('?')[0]?.endsWith('/cancel')) {
            posts.push(path);
            const done = full('x', cancelAnswer);
            if (done instanceof Error) throw done;
            return schema.parse(done);
          }
          if (path.split('?')[0] === '/v1/voice/engine') {
            const read = full('Parakeet', next(script.engine ?? [idle], engineAt));
            if (read instanceof Error) throw read;
            return schema.parse(read);
          }
          if (path.split('?')[0] === '/v1/voice/reply-voice') {
            const read = full('Kokoro 82M', next(script.reply ?? [idle], replyAt));
            if (read instanceof Error) throw read;
            return schema.parse(read);
          }
          throw new Error(`no ${path}`);
        },
      }) as never,
  };
}

const open = async (fake: ReturnType<typeof machine>) => {
  mounted = await mount(
    <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore(null)}>
      <VoiceModeSettings connection={daemon} createClient={fake.createClient} />
    </LiveVoiceSettingsProvider>,
  );
  await wait(30);
};
const q = (selector: string): Element | null => mounted?.container.querySelector(selector) ?? null;
const text = (): string => mounted?.container.textContent ?? '';
const press = async (selector: string): Promise<void> => {
  await interact(() => (q(selector) as HTMLElement).click());
  await wait(30);
};

describe('the speech install keeps its progress honest', () => {
  it('one failed read is retried, and the page ends on what the machine says next', async () => {
    await open(machine({ engine: [installing, new Error('blip'), ready] }));
    expect(q('[data-voice-engine-progress]')?.getAttribute('aria-valuenow')).toBe('50');
    await wait(1100);
    // The read failed: still the machine's last numbers, not a frozen error, and still polling.
    expect(q('[data-voice-engine-progress]')).not.toBeNull();
    expect(q('[data-voice-engine-lost]')).toBeNull();
    await wait(1100);
    expect(q('[data-voice-engine-ready]')).not.toBeNull();
    expect(q('[data-voice-engine-progress]')).toBeNull();
  }, 10_000);

  it('a test that waits for memory says so in place of the bytes, for hearing and for the reply voice', async () => {
    const whole = { ...installing, doneBytes: 100_000_000 };
    await open(machine({ engine: [{ ...whole, waiting: true }, whole], reply: [{ ...whole, waiting: true }] }));
    const said = (): number => text().split('The test waits for memory another part of voice is using.').length - 1;
    expect(said()).toBe(2);
    await wait(1100);
    expect(said()).toBe(1);
    expect(text()).toContain('Downloading to Studio Mac: 100 MB of 100 MB.');
  }, 10_000);

  it('three failed reads in a row clear the bar and say it lost touch; Check again reads from the top', async () => {
    await open(machine({ engine: [installing, new Error('a'), new Error('b'), new Error('c'), ready] }));
    await wait(3300);
    expect(q('[data-voice-engine-lost]')?.textContent).toContain('Lost touch with Studio Mac');
    expect(q('[data-voice-engine-progress]')).toBeNull();
    await press('[data-voice-engine-recheck]');
    await wait(1100);
    expect(q('[data-voice-engine-lost]')).toBeNull();
    expect(q('[data-voice-engine-ready]')).not.toBeNull();
  }, 10_000);

  it('Cancel asks the machine to stop and shows its plain answer, with a way to try again', async () => {
    const fake = machine({ engine: [installing] });
    await open(fake);
    expect(q('[data-voice-engine-cancel]')?.textContent).toContain('Cancel install');
    await press('[data-voice-engine-cancel]');
    expect(fake.posts).toEqual(['/v1/voice/engine/cancel?detail=1&waiting=1&stopWords=1']);
    expect(text()).toContain(CANCELLED);
    expect(q('[data-voice-engine-state="failed"]')?.textContent).toBe('Cancelled');
    expect(q('[data-voice-engine-progress]')).toBeNull();
    expect(q('[data-voice-engine-cancel]')).toBeNull();
    expect(text()).toContain('Try again');
  });

  it('a Cancel the machine could not answer says so and leaves the install shown as it was', async () => {
    const fake = machine({ engine: [installing] }, new Error('the machine did not answer'));
    await open(fake);
    await press('[data-voice-engine-cancel]');
    expect(text()).toContain('the machine did not answer');
    expect(q('[data-voice-engine-cancel]')).not.toBeNull();
  });
});

describe('the reply voice install keeps its progress honest too', () => {
  it('one failed read is retried; three in a row say it lost touch', async () => {
    await open(machine({ reply: [installing, new Error('blip'), new Error('a'), new Error('b'), ready] }));
    expect(q('[data-voice-reply-progress]')?.getAttribute('aria-valuenow')).toBe('50');
    await wait(1100);
    expect(q('[data-voice-reply-progress]')).not.toBeNull();
    expect(q('[data-voice-reply-lost]')).toBeNull();
    await wait(2200);
    expect(q('[data-voice-reply-lost]')?.textContent).toContain('Lost touch with Studio Mac');
    expect(q('[data-voice-reply-progress]')).toBeNull();
    await press('[data-voice-reply-recheck]');
    await wait(1100);
    expect(q('[data-voice-reply-ready]')).not.toBeNull();
  }, 10_000);

  it('Cancel asks the machine to stop and shows its plain answer', async () => {
    const fake = machine({ reply: [installing] });
    await open(fake);
    await press('[data-voice-reply-cancel]');
    expect(fake.posts).toEqual(['/v1/voice/reply-voice/cancel?detail=1&waiting=1&pace=1']);
    expect(q('[data-voice-reply-failure="cancelled"]')?.textContent).toContain(CANCELLED);
    expect(q('[data-voice-reply-state="failed"]')?.textContent).toBe('Cancelled');
    expect(q('[data-voice-reply-progress]')).toBeNull();
  });
});
