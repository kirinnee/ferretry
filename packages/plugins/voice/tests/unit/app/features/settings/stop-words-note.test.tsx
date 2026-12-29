/**
 * A machine whose speech is ready but that lacks the model that hears "stop" at once says so in Settings, and offers it. It runs the real
 * Voice mode settings over a fake machine; the poll is the real one, once a second.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { LiveVoiceSettingsProvider } from '../../../../../app/hooks/use-live-voice-settings.ts';
import { VoiceModeSettings } from '../../../../../app/features/settings/voice-mode-settings.tsx';
import { LiveVoiceSettingsStore } from '../../../../../app/lib/voice-chat/live-settings.ts';
import { daemonConnection } from '../../../../../app/shell-voice.ts';
import { interact, type Mounted, mount } from '../../../../support/app/dom.ts';
import { pageClock } from '../../../../support/app/page-clock.ts';

const { wait } = pageClock();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

type Lacking = 'downloading' | 'missing' | 'failed' | 'moved' | 'no_disk' | undefined;
const daemon = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'http://127.0.0.1:1', deviceId: 'token-a' });
const engine = (state: Lacking) => ({
  machine: 'Studio Mac',
  label: 'Parakeet',
  loaded: false,
  state: 'ready',
  sizeBytes: 100_000_000,
  doneBytes: 100_000_000,
  ...(state === undefined ? {} : { stopWords: { state, sizeBytes: 6_038_918 } }),
});

/** A machine that answers each read, and each press, from the script (the last one repeats; `Error`: that read fails). */
const open = async (script: readonly (Lacking | Error)[]): Promise<string[]> => {
  const posts: string[] = [];
  let at = 0;
  const client = {
    request: async (path: string, schema: { parse: (value: unknown) => unknown }, options?: { method?: string }) => {
      if (options?.method === 'POST') posts.push(path);
      if (options?.method === 'DELETE') posts.push(`DELETE ${path.split('?')[0]}`);
      if (!path.startsWith('/v1/voice/engine')) throw new Error(`no ${path}`);
      const next = script[Math.min(at, script.length - 1)];
      at += 1;
      if (next instanceof Error) throw next;
      return schema.parse(engine(next));
    },
  };
  mounted = await mount(
    <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore(null)}>
      <VoiceModeSettings connection={daemon} createClient={async () => client as never} />
    </LiveVoiceSettingsProvider>,
  );
  await wait(30);
  return posts;
};
const note = (): Element | null => mounted?.container.querySelector('[data-voice-stop-words]') ?? null;
const state = (): string | null => note()?.getAttribute('data-voice-stop-words') ?? null;
const button = (): HTMLButtonElement | null =>
  mounted?.container.querySelector('[data-voice-stop-words-fetch]') ?? null;

describe('the stop words’ model on Settings › Voice', () => {
  it('a machine that has it says nothing', async () => {
    await open([undefined]);
    expect(mounted?.container.querySelector('[data-voice-engine-ready]')).not.toBeNull();
    expect(note()).toBeNull();
    expect(button()).toBeNull();
  });

  it('a failed download is an alert that says what still works; Try again downloads, and the note goes when it is there', async () => {
    const posts = await open(['failed', 'downloading', 'downloading', undefined]);
    expect(note()?.getAttribute('role')).toBe('alert');
    expect(note()?.textContent).toContain('could not be downloaded');
    expect(note()?.textContent).toContain('still works, only a little later');
    expect(button()?.textContent).toContain('Try again');
    await interact(() => button()?.click());
    await wait(30);
    expect(posts).toEqual(['/v1/voice/engine/stop-words?detail=1&waiting=1&stopWords=1']);
    expect(state()).toBe('downloading');
    expect(button()).toBeNull();
    await wait(1100);
    expect(state()).toBe('downloading');
    await wait(1100);
    expect(note()).toBeNull();
  }, 10_000);

  it('a download that fails again says so again', async () => {
    await open(['failed', 'downloading', 'failed']);
    await interact(() => button()?.click());
    await wait(1200);
    expect(state()).toBe('failed');
    expect(button()?.disabled).toBe(false);
  }, 10_000);

  it('a place that has moved does not blame the internet, and offers no press that cannot help', async () => {
    await open(['moved']);
    expect(note()?.textContent).toContain('An update of Ferretry will bring it');
    expect(note()?.textContent).not.toContain('internet');
    expect(button()).toBeNull();
  });

  it('a full disk is named, with a way to try again', async () => {
    await open(['no_disk']);
    expect(note()?.textContent).toContain('too little free space on Studio Mac');
    expect(note()?.textContent).not.toContain('internet');
    expect(button()?.textContent).toContain('Try again');
  });

  it('one that was never fetched is offered with its size', async () => {
    await open(['missing']);
    expect(note()?.textContent).toContain('is not on Studio Mac yet');
    expect(button()?.textContent).toContain('Download (6 MB)');
  });

  it('a machine that stops answering while it downloads: the page says so, and Check again goes on', async () => {
    await open(['downloading', new Error('a'), new Error('b'), new Error('c'), undefined]);
    await wait(3300);
    expect(state()).toBe('lost');
    expect(mounted?.container.querySelector('[data-voice-engine-lost]')).toBeNull();
    const again = [...(mounted?.container.querySelectorAll('button') ?? [])].find(b => b.textContent === 'Check again');
    await interact(() => again?.click());
    await wait(1200);
    expect(note()).toBeNull();
  }, 10_000);
});

describe('the row’s explanation', () => {
  it('says when the memory is given back: a minute after a call, ten after anything else', async () => {
    await open([undefined]);
    const info = mounted?.container.querySelector<HTMLButtonElement>(
      '[data-setting-row="Speech on this machine"] [data-setting-info]',
    );
    await interact(() => info?.click());
    expect(document.body.textContent).toContain(
      'lets go of it a minute after a call, and ten minutes after a dictation',
    );
  });
});

describe('Remove, under that line', () => {
  const find = (mark: string): HTMLButtonElement | null => mounted?.container.querySelector(`[${mark}]`) ?? null;

  it('says that it takes the speech, not the one model, and the first press only asks', async () => {
    const sent = await open(['failed']);
    expect(find('data-voice-remove="speech"')?.textContent).toContain('Remove speech from Studio Mac');
    await interact(() => find('data-voice-remove="speech"')?.click());
    expect(sent).toEqual([]);
    expect(find('data-voice-remove-ask="speech"')?.textContent).toContain('until you install it again (100 MB)');
    expect(document.activeElement).toBe(find('data-voice-remove-no="speech"'));
  });

  it('Keep it sends nothing and gives the button back', async () => {
    const sent = await open([undefined]);
    await interact(() => find('data-voice-remove="speech"')?.click());
    await interact(() => find('data-voice-remove-no="speech"')?.click());
    expect(sent).toEqual([]);
    expect(find('data-voice-remove-ask="speech"')).toBeNull();
    expect(document.activeElement).toBe(find('data-voice-remove="speech"'));
  });

  it('Remove speech removes it once', async () => {
    const sent = await open([undefined]);
    await interact(() => find('data-voice-remove="speech"')?.click());
    await interact(() => find('data-voice-remove-yes="speech"')?.click());
    await wait(30);
    expect(sent).toEqual(['DELETE /v1/voice/engine']);
    expect(find('data-voice-remove-ask="speech"')).toBeNull();
  });
});
