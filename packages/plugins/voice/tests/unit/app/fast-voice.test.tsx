/**
 * ONE PRESS TO THE FAST VOICE (lori, 2026-12-25): when hearing or the reply voice runs the slow engine and the fast one can run here,
 * Settings › Voice mode shows ONE row on top and the first Talk shows ONE notice above the composer; one press downloads both,
 * with one progress; a part that cannot switch is named and keeps working the slow way; nothing downloads without the press.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { ReplyVoiceView, VoiceEngineView } from '../../../contract/index.ts';
import { FastVoiceNotice, FastVoiceRow, fastVoiceOf } from '../../../app/features/settings/fast-voice.tsx';
import { ReplyVoiceRow, type ReplyVoiceState } from '../../../app/features/settings/reply-voice.tsx';
import { VOICE_FAST_OFFER_STORAGE_KEY } from '../../../app/lib/storage-names.ts';
import { interact, type Mounted, mount, must } from '../../support/app/dom.ts';

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  globalThis.localStorage?.removeItem(VOICE_FAST_OFFER_STORAGE_KEY);
});

const SLOW = { kind: 'wasm' as const, threads: 1, sentence: 'Hearing runs the slow way.', upgradeBytes: 699_000_000 };
const SLOW_REPLY = { ...SLOW, upgradeBytes: 164_000_000 };
const engineOf = (patch: Partial<VoiceEngineView> = {}): VoiceEngineView => ({
  state: 'ready',
  machine: 'desk',
  label: 'Parakeet',
  sizeBytes: 699_000_000,
  doneBytes: 699_000_000,
  loaded: false,
  runtime: SLOW,
  ...patch,
});
const replyOf = (patch: Partial<ReplyVoiceView> = {}): ReplyVoiceView => ({
  state: 'ready',
  machine: 'desk',
  label: 'Kokoro 82M',
  sizeBytes: 164_000_000,
  doneBytes: 164_000_000,
  loaded: false,
  runtime: SLOW_REPLY,
  ...patch,
});
const q = (selector: string): Element | null => mounted?.container.querySelector(selector) ?? null;
const text = (): string => mounted?.container.textContent ?? '';

describe('what a press would download', () => {
  test('both slow parts add up; a fast part adds nothing; a part not ready adds nothing', () => {
    expect(fastVoiceOf(engineOf(), replyOf()).totalBytes).toBe(863_000_000);
    expect(fastVoiceOf(engineOf(), replyOf({ runtime: { ...SLOW, kind: 'native' } })).totalBytes).toBe(699_000_000);
    expect(fastVoiceOf(engineOf({ state: 'installing' }), null).totalBytes).toBe(0);
    expect(
      fastVoiceOf(engineOf({ runtime: { ...SLOW, kind: 'native', upgradeBytes: undefined } }), null).totalBytes,
    ).toBe(0);
  });
});

describe('Settings: the one row', () => {
  const row = (engine: VoiceEngineView, reply: ReplyVoiceView | null, calls: string[], busy = false) => (
    <FastVoiceRow
      busy={busy}
      engine={engine}
      installEngine={() => void calls.push('engine')}
      installReply={() => void calls.push('reply')}
      reply={reply}
    />
  );

  test('slow hearing and a slow reply voice: the sentence with the size, and ONE button that presses both installs', async () => {
    const calls: string[] = [];
    mounted = await mount(row(engineOf(), replyOf(), calls));
    expect(text()).toContain('This computer uses the slow voice. The fast one is much faster (863 MB).');
    expect(mounted.container.querySelectorAll('[data-fast-voice-switch]')).toHaveLength(1);
    expect(calls, 'nothing is downloaded before the press').toEqual([]);
    await interact(() => (must(q('[data-fast-voice-switch]'), 'button') as HTMLButtonElement).click());
    expect(calls).toEqual(['engine', 'reply']);
  });

  test('only the slow part is pressed', async () => {
    const calls: string[] = [];
    mounted = await mount(
      row(engineOf({ runtime: { ...SLOW, kind: 'native', upgradeBytes: undefined } }), replyOf(), calls),
    );
    expect(text()).toContain('(164 MB)');
    await interact(() => (must(q('[data-fast-voice-switch]'), 'button') as HTMLButtonElement).click());
    expect(calls).toEqual(['reply']);
  });

  test('nothing is drawn when nothing is slow', async () => {
    mounted = await mount(row(engineOf({ runtime: { ...SLOW, kind: 'native', upgradeBytes: undefined } }), null, []));
    expect(q('[data-fast-voice]')).toBeNull();
  });

  test('while it downloads: one progress for both; after it, the fast voice is on', async () => {
    const calls: string[] = [];
    mounted = await mount(row(engineOf(), replyOf(), calls));
    await interact(() => (must(q('[data-fast-voice-switch]'), 'button') as HTMLButtonElement).click());
    await mounted.render(
      row(
        engineOf({ state: 'installing', doneBytes: 100_000_000, runtime: undefined }),
        replyOf({ state: 'installing', doneBytes: 64_000_000, runtime: undefined }),
        calls,
      ),
    );
    expect(text()).toContain('Downloading the fast voice: 164 MB of 863 MB.');
    expect(q('[data-fast-voice-progress]')?.getAttribute('aria-valuenow')).toBe('19');
    await mounted.render(
      row(
        engineOf({ state: 'installing', waiting: true, runtime: undefined }),
        replyOf({ state: 'installing', runtime: undefined }),
        calls,
      ),
    );
    expect(text()).toContain('The test waits for memory another part of voice is using.');
    expect(q('[data-fast-voice-switch]')).toBeNull();
    await mounted.render(
      row(
        engineOf({ runtime: { ...SLOW, kind: 'native', upgradeBytes: undefined } }),
        replyOf({ runtime: { ...SLOW, kind: 'native', upgradeBytes: undefined } }),
        calls,
      ),
    );
    expect(text()).toContain('The fast voice is on.');
  });

  test('a part that did not switch: one short sentence, the slow voice keeps working; the button says Try again', async () => {
    const calls: string[] = [];
    mounted = await mount(row(engineOf(), replyOf(), calls));
    await interact(() => (must(q('[data-fast-voice-switch]'), 'button') as HTMLButtonElement).click());
    await mounted.render(
      row(engineOf({ runtime: { ...SLOW, kind: 'native', upgradeBytes: undefined } }), replyOf(), calls),
    );
    expect(text()).toContain('Could not switch. The slow voice keeps working.');
    expect(q('[data-fast-voice-switch]')?.textContent).toContain('Try again');
  });

  test('the two single buttons of a slow part go away (the reply voice row keeps none for the slow engine)', async () => {
    const state: ReplyVoiceState = {
      view: replyOf(),
      busy: false,
      error: null,
      install: () => undefined,
      remove: () => undefined,
      cancel: () => undefined,
      lost: false,
      recheck: () => undefined,
    };
    mounted = await mount(<ReplyVoiceRow speechReady={false} state={state} />);
    expect(q('[data-voice-upgrade]')).toBeNull();
    await mounted.render(
      <ReplyVoiceRow
        speechReady={false}
        state={{ ...state, view: replyOf({ runtime: { ...SLOW, kind: 'native', upgradeBytes: 164_000_000 } }) }}
      />,
    );
    expect(q('[data-voice-upgrade]')?.textContent).toContain('Switch to the picked voice');
  });
});

describe('the notice above the composer', () => {
  const clientOf = (engine: VoiceEngineView, reply: ReplyVoiceView) => {
    const pressed: string[] = [];
    const client = {
      call: async (route: string) => {
        if (route === 'GET /v1/voice/engine') return engine;
        if (route === 'GET /v1/voice/reply-voice') return reply;
        if (route === 'POST /v1/voice/engine/install') {
          pressed.push('engine');
          return { ...engine, state: 'installing', doneBytes: 0, runtime: undefined };
        }
        if (route === 'POST /v1/voice/reply-voice/install') {
          pressed.push('reply');
          return { ...reply, state: 'installing', doneBytes: 0, runtime: undefined };
        }
        return {};
      },
      socket: () => ({ send: () => undefined, close: () => undefined }),
    };
    return { client: client as never, raw: client, pressed };
  };
  const settle = () => interact(() => new Promise<void>(resolve => setTimeout(resolve, 20)));

  test('with the slow voice: ONE notice with the size and the one button; nothing downloads before the press', async () => {
    const { client, pressed } = clientOf(engineOf(), replyOf());
    mounted = await mount(<FastVoiceNotice client={client} />);
    await settle();
    expect(mounted.container.querySelectorAll('[data-fast-voice-notice]')).toHaveLength(1);
    expect(text()).toContain('(863 MB)');
    expect(pressed).toEqual([]);
  });

  test('pressed during a call: both install, and it says the call goes on and hearing pauses for a moment', async () => {
    const { client, pressed } = clientOf(engineOf(), replyOf());
    mounted = await mount(<FastVoiceNotice client={client} />);
    await settle();
    await interact(() => (must(q('[data-fast-voice-switch]'), 'button') as HTMLButtonElement).click());
    await settle();
    expect(pressed).toEqual(['engine', 'reply']);
    expect(text()).toContain('Your call goes on. Hearing pauses for a moment when it switches.');
  });

  test('Not now puts it away for this computer, and it stays away on the next call; another size shows it again', async () => {
    const { client } = clientOf(engineOf(), replyOf());
    mounted = await mount(<FastVoiceNotice client={client} />);
    await settle();
    await interact(() => (must(q('[data-fast-voice-not-now]'), 'button') as HTMLButtonElement).click());
    expect(q('[data-fast-voice-notice]')).toBeNull();
    await mounted.unmount();
    mounted = await mount(<FastVoiceNotice client={client} />);
    await settle();
    expect(q('[data-fast-voice-notice]')).toBeNull();
    await mounted.unmount();
    mounted = await mount(
      <FastVoiceNotice
        client={clientOf(engineOf(), replyOf({ runtime: { ...SLOW, upgradeBytes: 200_000_000 } })).client}
      />,
    );
    await settle();
    expect(q('[data-fast-voice-notice]')).not.toBeNull();
  });

  test('after Not now it does not flash at the next call: nothing is drawn until BOTH reads have ended, a failed one included', async () => {
    const first = clientOf(engineOf(), replyOf());
    mounted = await mount(<FastVoiceNotice client={first.client} />);
    await settle();
    await interact(() => (must(q('[data-fast-voice-not-now]'), 'button') as HTMLButtonElement).click());
    await mounted.unmount();
    // The next call: the engine answers at once, the reply voice a moment later. Drawn on the first answer alone, the size
    // (hearing only) is not the one put away, and the notice would flash.
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const late = {
      call: async (route: string) => {
        if (route === 'GET /v1/voice/reply-voice') {
          await gate;
          return replyOf();
        }
        return await first.raw.call(route);
      },
      socket: first.raw.socket,
    };
    mounted = await mount(<FastVoiceNotice client={late as never} />);
    await settle();
    expect(q('[data-fast-voice-notice]')).toBeNull();
    await interact(async () => {
      release();
      await gate;
    });
    await settle();
    expect(q('[data-fast-voice-notice]')).toBeNull();
    await mounted.unmount();
    // A read that fails has ended too: the notice is then drawn from the one that answered.
    const refused = {
      call: async (route: string) => {
        if (route === 'GET /v1/voice/reply-voice') throw new Error('refused');
        return await first.raw.call(route);
      },
      socket: first.raw.socket,
    };
    mounted = await mount(<FastVoiceNotice client={refused as never} />);
    await settle();
    expect(q('[data-fast-voice-notice]')).not.toBeNull();
    expect(text()).toContain('(699 MB)');
  });

  test('the switch button and Not now stand in ONE row of buttons (side by side where the line is wide enough)', async () => {
    const { client } = clientOf(engineOf(), replyOf());
    mounted = await mount(<FastVoiceNotice client={client} />);
    await settle();
    const rows = mounted.container.querySelectorAll('.fy-voice-mode-notice__actions');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.querySelector('[data-fast-voice-switch]')).not.toBeNull();
    expect(rows[0]?.querySelector('[data-fast-voice-not-now]')).not.toBeNull();
  });

  test('pressed during a call: the progress stands and no button is left to press twice', async () => {
    const { client } = clientOf(engineOf(), replyOf());
    mounted = await mount(<FastVoiceNotice client={client} />);
    await settle();
    await interact(() => (must(q('[data-fast-voice-switch]'), 'button') as HTMLButtonElement).click());
    await settle();
    expect(text()).toContain('Downloading the fast voice');
    expect(q('[data-fast-voice-progress]')).not.toBeNull();
    expect(q('[data-fast-voice-switch]')).toBeNull();
  });

  test('nothing is slow: no notice', async () => {
    const fast = { ...SLOW, kind: 'native' as const, upgradeBytes: undefined };
    const { client } = clientOf(engineOf({ runtime: fast }), replyOf({ runtime: fast }));
    mounted = await mount(<FastVoiceNotice client={client} />);
    await settle();
    expect(q('[data-fast-voice-notice]')).toBeNull();
  });
});
