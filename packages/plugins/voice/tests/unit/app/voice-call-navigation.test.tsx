import { afterEach, describe, expect, test } from 'bun:test';
import { RouterProvider, WithAppHooks } from '@ferretry/app/testing';
import { isPageInUse } from '@ferretry/app/testing/shell';
import { OverlayOwnChatProvider, PageCoveredProvider } from '@ferretry/app/testing/router';
import { FerretsChanged } from '@ferretry/core-ferrets/contract';
import { PageStripPlace, ScreenHrefProvider } from '@ferretry/app';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import {
  CONVERSATION_FOLLOW_FERRET_HOOK,
  type ConversationAboveComposerProps,
  type ConversationRowEntry,
} from '@ferretry/plugin-conversation/contract';
import type { ReactElement } from 'react';
import { decodeClaimFrame, type StreamSnapshot } from '../../../contract/index.ts';
import { CallBar } from '../../../app/features/call/call-bar.tsx';
import { createCallBoard } from '../../../app/features/call/call-board.ts';
import { ResumeFerretButton } from '../../../app/components/resume-ferret-button.tsx';
import { CallHost, callHostView } from '../../../app/features/call/call-host.tsx';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import { type MicSource, type MicUnit, VOICE_STREAM_ROUTE } from '../../../app/lib/stream/voice-stream.ts';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import { createReadAloud } from '../../../app/lib/voice-chat/read-aloud.ts';
import { createSpeechSynthesisSpeaker } from '../../../app/lib/voice-chat/speech-synthesis.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { VoiceClientProvider, type VoicePluginClient } from '../../../app/shell-voice.ts';
import { voiceSurfaces } from '../../../app/surfaces.tsx';
import { interact, type Mounted, mount, must } from '../../support/app/dom.ts';
import { FakeSynth, FakeUtterance, voice } from '../../support/app/fake-speech.ts';
import { downUnit, micUnit, sentUnit, PANEL_CLASS } from '../../support/app/stream-wire.ts';
import { pageClock } from '../../support/app/page-clock.ts';

const { wait: clockWait } = pageClock();

/**
 * A voice call belongs to the ferret it started with and goes on across the app (owner 2026-12-21): the call host, outside
 * every page, runs it; the ferret's chat is a view of it; every other page draws the call bar. OWNER 2026-12-25 ("when switching to
 * other ferrets, voice mode should NOT be allowed") REPLACES that for ONE move: opening ANOTHER ferret's chat ends the call there
 * and then, and the question "End it and start one here?" is gone with it. Home, Settings, Agenda and Board still leave it on.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const A = 'ferret-a';
const B = 'ferret-b';
const AT = Date.UTC(2026, 11, 21, 3, 0, 0);
const NONCE = 'aaaaaaaaaaaaaaaa';

const row = (id: string, kind: ConversationRowEntry['kind'], text: string, ms: number): ConversationRowEntry => ({
  id,
  kind,
  text,
  at: AT + ms,
});

const chat = (rows: readonly ConversationRowEntry[]): ConversationAboveComposerProps => ({
  rows,
  turn: { state: 'working', at: new Date(AT + 500).toISOString(), live: true },
  needsInput: {},
  sends: [],
});

const unit = (patch: Partial<StreamSnapshot> = {}): Uint8Array => downUnit({ nonce: NONCE, ...patch }, [], PANEL_CLASS);

/**
 * `viaShell`: the call host exactly as voice's index hands it to the shell (`callHostView`), outside every provider of this rig, and the
 * person's stored choices in the settings store the page holds. Without it the host stands in a provider of the rig's own, which hides a
 * host that mounts without one.
 */
const rig = (options: { readonly viaShell?: Record<string, unknown> | string | null } = {}) => {
  const sent: (string | Uint8Array)[] = [];
  const closes: (number | undefined)[] = [];
  let listeners!: PluginSocketListeners;
  let onUnit: ((unit: MicUnit) => void) | undefined;
  let micStops = 0;
  let opened = 0;
  const followed: string[] = [];
  let unfollowed = 0;
  let push: ((chat: ConversationAboveComposerProps) => void) | undefined;
  let leave: (() => void) | undefined;
  const socket: PluginSocket = { send: frame => void sent.push(frame), close: code => void closes.push(code) };
  /** The machine's next answers about its speech, in order; after them it is ready. A promise holds its asker. */
  const engine: Promise<string>[] = [];
  /** What the machine says of each ferret (`GET /v1/ferrets/:ferretId`); a ferret not listed is one it cannot read. */
  const ferrets = new Map<string, Record<string, unknown>>();
  const changes = new Set<(change: { ferret: string; generation: number }) => void>();
  /** What the page asked for ferret reads: whether each was quiet, and the ones held open until their signal aborts. */
  const nameReads = { quiet: [] as boolean[], hold: false, parked: 0, started: 0, release: [] as (() => void)[] };
  const client = {
    call: async (
      route: string,
      request?: { params?: Record<string, string>; quiet?: boolean; signal?: AbortSignal },
    ) => {
      if (route === 'GET /v1/ferrets/:ferretId') {
        nameReads.quiet.push(request?.quiet === true);
        if (nameReads.hold) {
          nameReads.parked += 1;
          nameReads.started += 1;
          await new Promise<void>((resolve, reject) => {
            nameReads.release.push(() => {
              nameReads.parked -= 1;
              resolve();
            });
            request?.signal?.addEventListener('abort', () => {
              nameReads.parked -= 1;
              reject(new Error('aborted'));
            });
          });
        }
        const facts = ferrets.get(request?.params?.['ferretId'] ?? '');
        if (facts === undefined) throw new Error('no such ferret');
        return facts;
      }
      if (route !== 'GET /v1/voice/engine') return {};
      const state = await (engine.shift() ?? 'ready');
      return { state, machine: 'desk', label: 'Speech', sizeBytes: 1, doneBytes: 1, loaded: true };
    },
    subscribe: (event: unknown, handler: (change: { ferret: string; generation: number }) => void) => {
      if (event !== FerretsChanged) return () => undefined;
      changes.add(handler);
      return () => {
        changes.delete(handler);
      };
    },
    socket: (route: string, _params: unknown, given: PluginSocketListeners) => {
      expect(route).toBe(VOICE_STREAM_ROUTE);
      opened += 1;
      listeners = given;
      return socket;
    },
  };
  const mic: MicSource = {
    start: async next => {
      onUnit = next;
    },
    resume: async () => undefined,
    setMuted: () => undefined,
    setLocalOnly: () => undefined,
    stop: () => {
      micStops += 1;
    },
  };
  const synth = new FakeSynth([voice('Samantha', 'en-US', { isDefault: true })]);
  const speaker = createSpeechSynthesisSpeaker({ synth, createUtterance: text => new FakeUtterance(text) });
  const reader = createReadAloud({ speaker, language: () => 'en-US' });
  const board = createCallBoard(createVoiceModeStore());
  const written: string[] = [];
  const stored =
    options.viaShell === undefined || options.viaShell === null
      ? null
      : typeof options.viaShell === 'string'
        ? options.viaShell
        : JSON.stringify({ format: 1, ...options.viaShell });
  const settings = new LiveVoiceSettingsStore({
    getItem: () => stored,
    setItem: (_key, value) => void written.push(value),
  });
  const surfaces = voiceSurfaces(client as never, { board });
  const session = {
    createMic: () => mic,
    createPlayer: () => {
      throw new Error('no audio here');
    },
    deviceSpeaker: () => speaker,
  };
  // The host as the shell mounts it: beside the page, not inside any provider the page has.
  const shellHost =
    options.viaShell === undefined
      ? null
      : callHostView(board, settings, session)({ daemon: '', client: client as never });
  const follow = {
    follow: (ferretId: string, listener: (chat: ConversationAboveComposerProps) => void, gone?: () => void) => {
      followed.push(ferretId);
      push = listener;
      leave = gone;
      return () => {
        unfollowed += 1;
      };
    },
  };
  /** The app with `open` on screen: the call host outside the page, and that ferret's chat (or no chat: another page). */
  /** An agenda item of `open` over its chat, with a message box of its own that holds a half-written answer. */
  const item = (ferret: string, onSubmit: () => void): ReactElement => (
    <OverlayOwnChatProvider value={`d1/${ferret}`}>
      <PageStripPlace />
      <form
        className="fy-composer"
        data-item=""
        onSubmit={event => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <textarea defaultValue="Half an answer" />
        <input type="file" />
        <surfaces.VoiceModeButtonPanel subject={ferret} />
        <button data-composer-send="" title="lake.png" type="submit" />
      </form>
    </OverlayOwnChatProvider>
  );
  const app = (open: string | null, covered = false, over: ReactElement | null = null): ReactElement => (
    <WithAppHooks provided={{ [CONVERSATION_FOLLOW_FERRET_HOOK]: follow }}>
      <VoiceClientProvider client={client as unknown as VoicePluginClient}>
        {shellHost}
        <LiveVoiceSettingsProvider store={settings}>
          <ReadAloudProvider controller={reader}>
            {shellHost === null ? <CallHost board={board} daemon="" session={session} /> : null}
            {open === null ? (
              <p data-page="" />
            ) : (
              // The shell tells the page, never the call host outside it, that an overlay covers it.
              <PageCoveredProvider value={covered}>
                <div data-chat={open} key={open}>
                  <surfaces.AutoReadPanel subject={open} {...chat([])} />
                  <surfaces.VoiceModePanel
                    fallback={<textarea data-composer="" />}
                    subject={open}
                    turn={{ state: 'working', live: true }}
                  />
                  <surfaces.VoiceModeButtonPanel subject={open} />
                </div>
              </PageCoveredProvider>
            )}
            {over}
          </ReadAloudProvider>
        </LiveVoiceSettingsProvider>
      </VoiceClientProvider>
    </WithAppHooks>
  );
  return {
    app,
    written,
    item,
    board,
    ferrets,
    /** How many listeners are following a ferret's changes now. */
    nameReads,
    following: () => changes.size,
    /** The machine cannot read the ferret just now, and says it changed. */
    unreadable: (ferret: string) =>
      interact(() => {
        ferrets.delete(ferret);
        for (const handler of [...changes]) handler({ ferret, generation: 3 });
      }),
    /** The machine says the ferret changed (a rename), with its new facts. */
    changed: (ferret: string, facts: Record<string, unknown>) =>
      interact(() => {
        ferrets.set(ferret, facts);
        for (const handler of [...changes]) handler({ ferret, generation: 2 });
      }),
    store: board.voiceMode,
    synth,
    reader,
    engine,
    gone: () => interact(() => leave?.()),
    sent,
    closes,
    followed,
    opened: () => opened,
    micStops: () => micStops,
    unfollowed: () => unfollowed,
    listeners: () => listeners,
    client,
    session,
    chat: (rows: readonly ConversationRowEntry[]) => interact(() => push?.(chat(rows))),
    /** The ferret ends its turn on a question: read aloud by the end-of-turn reading. */
    ask: () =>
      interact(() =>
        push?.({
          ...chat(history),
          turn: { state: 'needs-input', at: new Date(AT + 2_000).toISOString(), live: true },
          needsInput: {
            question: { questions: [{ question: '<voice>Which one?</voice>', options: [{ label: 'Alpha' }] }] },
          },
        }),
      ),
    pcm: () => interact(() => onUnit?.(micUnit(900))),
    uplinks: () => sent.filter(frame => typeof frame !== 'string').length,
    lastControl: () => sentUnit(sent.at(-1) as Uint8Array, PANEL_CLASS).control,
  };
};

const settle = async (): Promise<void> => {
  await clockWait(20);
};
const q = (selector: string): Element | null => mounted?.container.querySelector(selector) ?? null;
const click = async (selector: string): Promise<void> => {
  await interact(() => (must(q(selector) ?? document.querySelector(selector), selector) as HTMLElement).click());
  await settle();
};

const history = [row('u1', 'user', 'fix it', 0), row('a1', 'assistant', '<voice>On it.</voice>', 100)];

/** A call with ferret A (or `ferret`, with what the machine says of it), locked to the person's voice, its chat on screen. */
const onCall = async (ferret = A, facts?: Record<string, unknown>) => {
  const r = rig();
  if (facts !== undefined) r.ferrets.set(ferret, facts);
  mounted = await mount(r.app(ferret));
  await interact(() => r.store.start(ferret, 'desk'));
  await interact(() => r.listeners().onOpen?.());
  await interact(() => r.listeners().onFrame(unit({ speaker: { lock: 'locked' } })));
  await r.chat(history);
  await settle();
  return r;
};

describe('the page while a call is on', () => {
  test('is held from the first moment of the call to its end, on every page, and free before and after', async () => {
    const r = rig();
    mounted = await mount(r.app(A));
    expect(isPageInUse()).toBe(false);
    await interact(() => r.store.start(A, 'desk'));
    await interact(() => r.listeners().onOpen?.());
    expect(isPageInUse()).toBe(true);
    await mounted.render(r.app(null));
    expect(isPageInUse()).toBe(true);
    await interact(() => r.store.end(A));
    await settle();
    expect(isPageInUse()).toBe(false);
  });
});

describe('the call host as the shell mounts it (the view the voice index gives the shell)', () => {
  const startOf = (r: ReturnType<typeof rig>, nth = 0): Record<string, unknown> => {
    const starts = r.sent
      .filter((frame): frame is string => typeof frame === 'string')
      .map(frame => JSON.parse(frame) as Record<string, unknown>);
    return starts.filter(frame => frame['purpose'] === 'chat')[nth] ?? {};
  };
  const begin = async (r: ReturnType<typeof rig>, ferret = A) => {
    await interact(() => r.store.start(ferret, 'desk'));
    await interact(() => r.listeners().onOpen?.());
    await settle();
  };

  test('the lock, its level and the pause length the person stored reach the start record', async () => {
    const r = rig({ viaShell: { lockToMyVoice: true, lockLevel: 'strict', pauseStyle: 'thinker' } });
    mounted = await mount(r.app(A));
    await begin(r);
    expect(startOf(r)).toMatchObject({ purpose: 'chat', speaker: 'on', speakerLevel: 'strict', style: 'thinker' });
  });

  test('nothing stored: the start record is as it always was (speaker off, quick, no level)', async () => {
    for (const none of [null, {}]) {
      const r = rig({ viaShell: none });
      mounted = await mount(r.app(A));
      await begin(r);
      const start = startOf(r);
      expect(start).toMatchObject({ purpose: 'chat', speaker: 'off', style: 'quick' });
      expect('speakerLevel' in start).toBe(false);
      await mounted.unmount();
      mounted = null;
    }
  });

  test('a broken stored record, or a broken field in it, never stops a call from starting', async () => {
    for (const broken of [
      'this is not json {',
      '[1, 2]',
      JSON.stringify({ format: 99, lockToMyVoice: true, lockLevel: 'strict' }),
      JSON.stringify({
        format: 1,
        lockToMyVoice: 'yes',
        lockLevel: 'extreme',
        pauseStyle: 5,
        replyRoute: {},
        speakProgress: 'often',
      }),
    ]) {
      const r = rig({ viaShell: broken });
      mounted = await mount(r.app(A));
      await begin(r);
      const start = startOf(r);
      expect(start).toMatchObject({ purpose: 'chat', speaker: 'off', style: 'quick' });
      expect('speakerLevel' in start).toBe(false);
      expect(r.opened()).toBe(1);
      await mounted.unmount();
      mounted = null;
    }
  });

  test('a field that is fine is kept when another is broken, field by field', async () => {
    const r = rig({ viaShell: { lockToMyVoice: true, lockLevel: 'extreme', pauseStyle: 'normal' } });
    mounted = await mount(r.app(A));
    await begin(r);
    expect(startOf(r)).toMatchObject({ speaker: 'on', style: 'normal' });
    expect('speakerLevel' in startOf(r)).toBe(false);
  });

  test('a level chosen in the lock menu during the call is stored in the one store of the page, goes to the machine, and is what the next start sends', async () => {
    const r = rig({ viaShell: { lockToMyVoice: true } });
    mounted = await mount(r.app(A));
    await begin(r);
    await interact(() => r.listeners().onFrame(unit({ speaker: { lock: 'locked' } })));
    await settle();
    expect(startOf(r)).toMatchObject({ speaker: 'on' });
    expect('speakerLevel' in startOf(r)).toBe(false);
    await click('.fy-speaker-mark__button');
    await interact(() => (document.querySelectorAll('[role="menuitemcheckbox"]')[2] as HTMLElement).click());
    await settle();
    expect(r.written.at(-1)).toContain('"lockLevel":"strict"');
    expect(
      r.sent.filter((frame): frame is string => typeof frame === 'string').map(frame => JSON.parse(frame)),
    ).toContainEqual({
      t: 'level',
      level: 'strict',
    });
    await interact(() => r.store.end(A));
    await settle();
    await begin(r);
    expect(startOf(r, 1)).toMatchObject({ purpose: 'chat', speaker: 'on', speakerLevel: 'strict' });
  });
});

describe('a voice call goes on when the person opens another page', () => {
  test('on a page with no chat the stream stays, the mic still sends, the lock holds and A’s next reply is spoken', async () => {
    const r = await onCall();
    expect(r.followed).toEqual([A]);
    expect(q('[data-call-bar]')).toBeNull();
    const before = r.synth.spoken.length;

    await mounted?.render(r.app(null));
    await settle();
    expect(r.store.get(A).active).toBe(true);
    expect(r.closes).toEqual([]);
    expect(r.micStops()).toBe(0);
    expect(r.opened()).toBe(1);
    expect(r.unfollowed()).toBe(0);
    expect(q(`[data-call-bar="${A}"]`)).not.toBeNull();

    const units = r.uplinks();
    await r.pcm();
    expect(r.uplinks()).toBe(units + 1);

    // A tap on the other page is the person using it, not asking for quiet.
    await r.chat([...history, row('a2', 'assistant', '<voice>Still here.</voice> More to come.', 1_000)]);
    await interact(() => document.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    await settle();
    expect(r.synth.spoken.slice(before).map(u => u.text)).toEqual(['Still here.']);

    // Back on A: the live chat, the same stream, and the lock as it was with no new word from the machine.
    await mounted?.render(r.app(A));
    await settle();
    expect(q('[data-call-bar]')).toBeNull();
    expect(q('[data-speaker-mark="locked"]')).not.toBeNull();
    expect(r.opened()).toBe(1);
    expect(r.closes).toEqual([]);
  });

  test('a tap or a key that navigates never stops a question being read, on the call’s own chat too', async () => {
    const r = await onCall();
    await r.ask();
    await clockWait(700);
    expect(r.reader.getState().status).toBe('reading');
    expect(q('[data-auto-read]')?.textContent).toContain('Speak, or press Stop.');
    expect(q('[data-auto-read]')?.textContent).not.toContain('Tap anywhere');
    // The capture handlers run while this chat is still the page on screen: the press that leaves it.
    await interact(() => document.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    await interact(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(r.reader.getState().status).toBe('reading');
    await mounted?.render(r.app(null));
    await settle();
    expect(r.reader.getState().status).toBe('reading');
  });

  test('on a page with no chat the call bar mutes and ends it', async () => {
    const r = await onCall();
    await mounted?.render(r.app(null));
    await settle();
    expect(q('.fy-call-bar__state')?.textContent).not.toBe('');
    await click('[data-call-bar-mute]');
    expect(r.store.get(A).muted).toBe(true);
    expect(q('.fy-call-bar__state')?.textContent).toBe('Muted');
    await click('[data-call-bar-end]');
    expect(r.store.get(A).active).toBe(false);
    expect(r.lastControl()).toBe('end');
    expect(r.closes).toEqual([1000]);
    expect(r.micStops()).toBe(1);
    expect(r.unfollowed()).toBe(1);
    expect(q('[data-call-bar]')).toBeNull();
  });

  test('opening another ferret’s chat ends the call there and then, and says so once on the new page', async () => {
    const r = await onCall();
    // A question is being read aloud when the person opens the other ferret.
    await r.ask();
    await clockWait(700);
    expect(r.reader.getState().status).toBe('reading');
    await mounted?.render(r.app(B));
    await settle();
    expect(r.store.get(A).active).toBe(false);
    expect(r.store.get(B).active).toBe(false);
    // Stream closed, microphone released, the ferret no longer followed, nothing of the call left on the page.
    expect(r.closes).toEqual([1000]);
    expect(r.micStops()).toBe(1);
    expect(r.unfollowed()).toBe(1);
    expect(q('[data-call-bar]')).toBeNull();
    expect(q('[data-call-ended]')).toBeNull();
    expect(q('[data-voice-mode-notice]')?.textContent).toContain(
      'Voice mode ended, because you opened another ferret.',
    );
    // Speech is silent at once.
    expect(r.reader.getState().status).not.toBe('reading');
    // Dismissable, and it does not come back.
    await click('[data-voice-mode-notice] button');
    expect(q('[data-voice-mode-notice]')).toBeNull();
  });

  test('going back to the first ferret does not start voice mode again', async () => {
    const r = await onCall();
    await mounted?.render(r.app(B));
    await settle();
    await mounted?.render(r.app(A));
    await settle();
    expect(r.store.get(A).active).toBe(false);
    expect(r.store.get(B).active).toBe(false);
    expect(r.opened()).toBe(1);
    expect(q('[data-voice-mode-notice]')).toBeNull();
    expect(q('[data-voice-mode-start]')).not.toBeNull();
  });

  test('the sentence is about the page it was said on: it is gone when a third ferret is opened', async () => {
    const r = await onCall();
    await mounted?.render(r.app(B));
    await settle();
    expect(q('[data-voice-mode-notice]')).not.toBeNull();
    await mounted?.render(r.app('ferret-c'));
    await settle();
    expect(q('[data-voice-mode-notice]')).toBeNull();
    await mounted?.render(r.app(B));
    await settle();
    expect(q('[data-voice-mode-notice]')).toBeNull();
  });

  test('Home and a re-render of the same chat end nothing: only another ferret’s chat does', async () => {
    const r = await onCall();
    await mounted?.render(r.app(null));
    await settle();
    await mounted?.render(r.app(A));
    await settle();
    await mounted?.render(r.app(A));
    await settle();
    expect(r.store.get(A).active).toBe(true);
    expect(r.closes).toEqual([]);
    expect(r.micStops()).toBe(0);
  });

  test('an overlay over the call’s own chat brings the call bar with Mute and End; closing it gives the chat its controls back', async () => {
    const r = await onCall();
    const under = (covered: boolean) => r.app(A, covered);
    expect(q('[data-call-bar]')).toBeNull();
    const opened = r.opened();
    await mounted?.render(under(true));
    await settle();
    expect(q(`[data-call-bar="${A}"]`), 'the chat cannot be pressed, so the bar stands').not.toBeNull();
    expect(q('[data-call-bar-mute]')).not.toBeNull();
    expect(r.store.get(A).active).toBe(true);
    expect(r.opened(), 'the same stream').toBe(opened);
    await mounted?.render(under(false));
    await settle();
    expect(q('[data-call-bar]')).toBeNull();
    expect(r.opened()).toBe(opened);
    await mounted?.render(under(true));
    await settle();
    await click('[data-call-bar-end]');
    expect(r.store.get(A).active).toBe(false);
    expect(r.micStops()).toBeGreaterThan(0);
  });

  test('a picture or an Enter in the box of an item over a running call sends nothing: the box has no keys of the call', async () => {
    const r = await onCall();
    let submitted = 0;
    await mounted?.render(
      r.app(
        A,
        true,
        r.item(A, () => (submitted += 1)),
      ),
    );
    await settle();
    expect(q('[data-item] [data-voice-mode-controls]')).toBeNull();
    expect(q('[data-item] [data-voice-mode-start]'), 'no second start either').toBeNull();
    expect(q(`[data-call-bar="${A}"]`), 'Mute and End are in the bar').not.toBeNull();
    const input = must(q('[data-item] input'), 'the file input') as HTMLInputElement;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'lake.png')] });
    await interact(() => input.dispatchEvent(new Event('change', { bubbles: true })));
    await clockWait(200);
    const words = must(q('[data-item] textarea'), 'the words');
    await interact(() => words.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    await settle();
    expect(submitted).toBe(0);
  });

  test('Talk in the box of an item starts ONE call, with this ferret, and its keys go to the call bar', async () => {
    const r = rig();
    mounted = await mount(
      r.app(
        A,
        true,
        r.item(A, () => undefined),
      ),
    );
    await click('[data-item] [data-voice-mode-start]');
    expect(r.store.get(A).active).toBe(true);
    expect(r.opened()).toBe(1);
    expect(r.followed).toEqual([A]);
    expect(q('[data-item] [data-voice-mode-start]')).toBeNull();
    expect(q(`[data-call-bar="${A}"]`)).not.toBeNull();
    await click('[data-call-bar-end]');
    expect(r.store.get(A).active).toBe(false);
    expect(q('[data-item] [data-voice-mode-start]')).not.toBeNull();
  });

  test('what Talk has to say is seen over the item, once, and is back in the chat when the item closes', async () => {
    const r = rig();
    r.engine.push(Promise.resolve('installing'));
    mounted = await mount(
      r.app(
        A,
        true,
        r.item(A, () => undefined),
      ),
    );
    await click('[data-item] [data-voice-mode-start]');
    expect(r.store.get(A).offer).toBeDefined();
    const seen = () => [...(mounted?.container.querySelectorAll('.fy-voice-mode-notice') ?? [])];
    expect(seen()).toHaveLength(1);
    expect(seen()[0]?.closest('[data-page-strip]')).not.toBeNull();
    await mounted.render(r.app(A));
    await settle();
    expect(seen()).toHaveLength(1);
    expect(seen()[0]?.closest('[data-chat]')).not.toBeNull();
  });

  test('Talk on the new ferret is one press with no question', async () => {
    const r = await onCall();
    await mounted?.render(r.app(B));
    await settle();
    await click('[data-voice-mode-start]');
    expect(document.querySelector('[data-call-ask]')).toBeNull();
    expect(r.store.get(B).active).toBe(true);
    expect(r.store.get(A).active).toBe(false);
    expect(r.followed).toEqual([A, B]);
    // Starting here took the sentence away.
    expect(q('[data-voice-mode-notice]')).toBeNull();
  });

  test('words said just before the switch, not yet a message, are said too: "not sent" for open words, "may not have been" for final ones', async () => {
    const open = await onCall();
    await open.board.voiceMode.setDrafts(A, [{ turn: 1, text: 'run the tests again', final: false }]);
    await mounted?.render(open.app(B));
    await settle();
    expect(q('[data-voice-mode-notice]')?.textContent).toBe(
      'Voice mode ended, because you opened another ferret. Your last words were not sent.Dismiss',
    );
    await mounted?.unmount();
    const sending = await onCall();
    await sending.board.voiceMode.setDrafts(A, [{ turn: 1, text: 'run the tests again', final: true }]);
    await mounted?.render(sending.app(B));
    await settle();
    expect(q('[data-voice-mode-notice]')?.textContent).toBe(
      'Voice mode ended, because you opened another ferret. Your last words may not have been sent.Dismiss',
    );
  });

  test('a call that had unsent words says so in the same sentence on the new page, and draws no second one', async () => {
    const r = await onCall();
    await r.board.voiceMode.setStatus(A, { state: 'working', voice: 'none', sentence: 'x', behind: true });
    await mounted?.render(r.app(B));
    await settle();
    expect(q('[data-call-ended]')).toBeNull();
    expect(q('[data-voice-mode-notice]')?.textContent).toBe(
      'Voice mode ended, because you opened another ferret. Your last words were not sent.Dismiss',
    );
    // Dismissed, then a call with no unsent words: the plain sentence only.
    await click('[data-voice-mode-notice] button');
    await interact(() => r.store.start(B, 'desk'));
    await mounted?.render(r.app(A));
    await settle();
    expect(q('[data-voice-mode-notice]')?.textContent).toBe(
      'Voice mode ended, because you opened another ferret.Dismiss',
    );
  });

  test('a call whose machine’s host leaves ends with it', async () => {
    const r = await onCall();
    await mounted?.unmount();
    mounted = null;
    expect(r.store.get(A).active).toBe(false);
    expect(r.micStops()).toBe(1);
  });

  test('one call at a time even when a second one starts with no question', async () => {
    const r = await onCall();
    r.board.seat(B, { daemon: '', client: r.client as never });
    await interact(() => r.store.start(B, 'desk'));
    expect(r.store.get(A).active).toBe(false);
    expect(r.board.live()?.ferretId).toBe(B);
  });
});

describe('Retry and Resume start with one press', () => {
  test('no question, and nothing else to end', async () => {
    for (const [key, kept] of [
      ['[data-voice-mode-retry]', 'retry'],
      ['[data-voice-mode-ferret-resume]', 'stopped'],
    ] as const) {
      const r = rig();
      // B was left with a notice from an earlier failed Talk.
      await interact(() =>
        r.store.end(B, 'Your machine cannot be reached.', undefined, kept === 'retry', kept === 'stopped'),
      );
      mounted = await mount(r.app(B));
      await settle();
      await click(key);
      expect(document.querySelector('[data-call-ask]')).toBeNull();
      expect(r.store.get(B).active).toBe(true);
      await mounted?.unmount();
      mounted = null;
    }
  });
});

describe('a call whose ferret goes away', () => {
  test('ends, releases the microphone and says why in the bar, until it is dismissed', async () => {
    const r = await onCall();
    await mounted?.render(r.app(null));
    await settle();
    await r.gone();
    await settle();
    expect(r.store.get(A).active).toBe(false);
    expect(r.micStops()).toBe(1);
    expect(r.closes).toEqual([1000]);
    expect(r.unfollowed()).toBe(1);
    expect(q(`[data-call-ended="${A}"]`)?.textContent).toContain('This ferret is gone, so the call ended.');
    await click('[data-call-ended-dismiss]');
    expect(q('[data-call-ended]')).toBeNull();
  });

  test('on its own chat the composer says it, and the bar does not say it twice', async () => {
    const r = await onCall();
    await r.gone();
    await settle();
    expect(q('[data-voice-mode-notice]')?.textContent).toContain('This ferret is gone');
    expect(q('[data-call-ended]')).toBeNull();
    await mounted?.render(r.app(null));
    await settle();
    expect(q('[data-call-ended]')).not.toBeNull();
  });
});

describe('a start that finishes late', () => {
  test('never ends the newer call: the latest press wins', async () => {
    const r = rig();
    let release: (state: string) => void = () => undefined;
    r.engine.push(new Promise(resolve => (release = resolve)));
    mounted = await mount(r.app(A));
    await click('[data-voice-mode-start]');
    await mounted.render(r.app(B));
    await settle();
    await click('[data-voice-mode-start]');
    expect(r.store.get(B).active).toBe(true);
    await interact(() => release('ready'));
    await settle();
    expect(r.store.get(B).active).toBe(true);
    expect(r.store.get(A).active).toBe(false);
  });

  test('whatever the late answer is (installing, a failure), the newer call, its stream and its microphone stay', async () => {
    for (const late of ['installing', 'refused'] as const) {
      const r = rig();
      let settleFirst: () => void = () => undefined;
      r.engine.push(
        new Promise<string>((resolve, reject) => {
          settleFirst = () => (late === 'installing' ? resolve('installing') : reject(new Error('unreachable')));
        }),
      );
      mounted = await mount(r.app(A));
      await click('[data-voice-mode-start]');
      // Away and back: the button is new, and Talk is pressed again while the first check is still out.
      await mounted.render(r.app(B));
      await mounted.render(r.app(A));
      await settle();
      await click('[data-voice-mode-start]');
      await interact(() => r.listeners().onOpen?.());
      expect(r.store.get(A).active).toBe(true);
      await interact(settleFirst);
      await settle();
      expect(r.store.get(A).active).toBe(true);
      expect(r.store.get(A).notice).toBeNull();
      expect(r.closes).toEqual([]);
      expect(r.micStops()).toBe(0);
      await mounted.unmount();
      mounted = null;
    }
  });

  test('a Resume that is refused after a newer start leaves that call alone', async () => {
    const r = rig();
    let refuse: () => void = () => undefined;
    const resumed = new Promise((_resolve, reject) => {
      refuse = () => reject(new Error('no'));
    });
    mounted = await mount(
      <ResumeFerretButton
        client={{ call: (() => resumed) as never, socket: r.client.socket as never }}
        createPlayer={r.session.createPlayer}
        ferretId={A}
        store={r.store}
      />,
    );
    await click('[data-voice-mode-ferret-resume]');
    await interact(() => r.store.start(A, 'desk'));
    await interact(refuse);
    await settle();
    expect(r.store.get(A).active).toBe(true);
  });

  test('speech that finishes installing for an older press starts nothing by itself after the person moved on', async () => {
    const r = rig();
    r.engine.push(Promise.resolve('installing'));
    mounted = await mount(r.app(A));
    await click('[data-voice-mode-start]');
    expect(r.store.get(A).offer).toBeDefined();
    await mounted.render(r.app(B));
    await settle();
    await click('[data-voice-mode-start]');
    expect(r.store.get(B).active).toBe(true);
    // Back on A: opening it ends B's call (voice mode belongs to one ferret), and A's old press, whose speech then finishes
    // installing, is stale: it must not start anything by itself.
    await mounted.render(r.app(A));
    await clockWait(1_300);
    expect(r.store.get(A).active).toBe(false);
    expect(r.store.get(B).active).toBe(false);
    expect(q('[data-voice-mode-notice]')?.textContent).toContain(
      'Voice mode ended, because you opened another ferret.',
    );
  });
});

describe('the call bar', () => {
  test('a tap goes back to the call’s conversation', async () => {
    const board = createCallBoard(createVoiceModeStore());
    mounted = await mount(
      <RouterProvider>
        <ScreenHrefProvider href={(daemon, _plugin, _screen, params) => `/d/${daemon}/ferrets/${params?.['ferret']}`}>
          <CallBar board={board} call={{ ferretId: A, daemon: 'desk', client: {} as never }} />
        </ScreenHrefProvider>
      </RouterProvider>,
    );
    await click('[data-call-bar-back]');
    expect(window.location.pathname).toBe(`/d/desk/ferrets/${A}`);
  });
});

/**
 * A TURN THAT DID NOT GO IS SAID IN THE CALL BAR, WHEREVER THE PERSON IS.
 *
 * The outcome sentence, the greyed "That was me" chip and the machine's kept "Not sent" words are drawn in the call's own chat. After a
 * move that chat is off the page, so the person was told nothing. The bar says them, and the one press that already exists sends them.
 */
describe('the call bar says what did not go, after a move', () => {
  const words = (text: string, rev: number, final = false) => ({
    words: { turn: 0, rev, offset: 0, total: text.length, text, final },
  });
  const away = async () => {
    const r = await onCall();
    await mounted?.render(r.app(null));
    await settle();
    expect(q('[data-call-bar]')).not.toBeNull();
    return r;
  };
  const frame = (r: Awaited<ReturnType<typeof onCall>>, patch: Partial<StreamSnapshot>) =>
    interact(() => r.listeners().onFrame(unit(patch)));
  const note = (kind: string): string | null => q(`[data-call-bar-note="${kind}"]`)?.textContent ?? null;

  test('a turn that failed says so in the bar', async () => {
    const r = await away();
    await frame(r, { state: 'listening', turn: 1, last: { turn: 1, outcome: 'failed', code: 'engine_timeout' } });
    expect(note('outcome')).toContain('That was not sent. Please say it again.');
  });

  test('a turn the machine could not hear back from this device says so in the bar', async () => {
    const r = await away();
    await frame(r, { state: 'listening', turn: 1, last: { turn: 1, outcome: 'cancelled', code: 'phone_silent' } });
    expect(note('outcome')).toContain('did not hear back from this device');
  });

  test('a turn with no words says so; a backchannel and a stop are silent on purpose, as in the chat', async () => {
    const r = await away();
    await frame(r, { state: 'listening', turn: 1, last: { turn: 1, outcome: 'dropped', code: 'no_words' } });
    expect(note('outcome')).toContain('No words that time.');
    for (const code of ['backchannel', 'stop_word']) {
      await frame(r, { state: 'listening', turn: 2, last: { turn: 2, outcome: 'dropped', code } });
      expect(note('outcome')).toBeNull();
    }
  });

  test('the next turn clears it, and the person can dismiss it', async () => {
    const r = await away();
    await frame(r, { state: 'listening', turn: 1, last: { turn: 1, outcome: 'failed', code: 'engine_behind' } });
    expect(note('outcome')).not.toBeNull();
    await click('[data-call-bar-note-dismiss]');
    expect(note('outcome')).toBeNull();
    await frame(r, { state: 'listening', turn: 2, last: { turn: 2, outcome: 'failed', code: 'engine_behind' } });
    expect(note('outcome')).not.toBeNull();
    await frame(r, { state: 'hearing', turn: 3 });
    expect(note('outcome')).toBeNull();
  });

  test('another voice’s words stay in the bar, greyed with the reason, and one press sends them as the person’s', async () => {
    const r = await away();
    await frame(r, { state: 'hearing', turn: 0, ...words('buy it now today', 0) });
    await frame(r, {
      state: 'listening',
      turn: 1,
      last: { turn: 0, outcome: 'dropped', code: 'other_speaker' },
      ...words('buy it now today', 1, true),
    });
    expect(note('refused')).toContain('buy it now today');
    expect(note('outcome')).toBeNull(); // the chip says it: not "No words that time." as well
    const before = r.sent.length;
    await click('[data-call-bar-claim]');
    const claims = r.sent
      .slice(before)
      .filter((one): one is string => typeof one === 'string')
      .map(one => decodeClaimFrame(one));
    expect(claims).toEqual([{ t: 'claim', turn: 0 }]);
    expect(q('[data-call-bar-claim]')).toBeNull();
  });

  test('on the call’s own chat the bar draws nothing: the chat says it', async () => {
    const r = await onCall();
    await frame(r, { state: 'listening', turn: 1, last: { turn: 1, outcome: 'failed', code: 'engine_timeout' } });
    expect(q('[data-call-bar]')).toBeNull();
    expect(q('[data-call-bar-note]')).toBeNull();
  });
});

describe('the call bar offers the machine’s kept words: Not sent, Send, Drop', () => {
  const keptFragment = { streamId: 's1', turn: 4, offset: 0, total: 15, text: 'check the build' };
  const calls: { route: string; body: unknown }[] = [];
  const away = async (answer: () => unknown = () => ({ state: 'sent' })) => {
    calls.length = 0;
    const r = await onCall();
    const call = r.client.call;
    r.client.call = (async (route: string, init?: { body?: unknown }) => {
      if (route.startsWith('POST /v1/voice/kept')) {
        calls.push({ route, body: init?.body });
        return (await Promise.resolve(answer())) as never;
      }
      return await call(route);
    }) as never;
    await mounted?.render(r.app(null));
    await settle();
    await interact(() => r.listeners().onFrame(unit({ state: 'listening', turn: 4, kept: keptFragment })));
    await settle();
    return r;
  };

  test('the bar shows the words with Send and Drop; Send sends them once and the line goes', async () => {
    await away();
    expect(q('[data-call-bar-kept]')?.textContent).toContain('Not sent: “check the build”');
    await click('[data-call-bar-kept-send]');
    expect(calls).toEqual([{ route: 'POST /v1/voice/kept/:turn/send', body: { ferretId: A, streamId: 's1' } }]);
    expect(q('[data-call-bar-kept]')).toBeNull();
  });

  test('Drop drops them', async () => {
    await away();
    await click('[data-call-bar-kept-drop]');
    expect(calls.map(one => one.route)).toEqual(['POST /v1/voice/kept/:turn/drop']);
    expect(q('[data-call-bar-kept]')).toBeNull();
  });

  test('a refusal is said in the bar and the words stay for another try', async () => {
    await away(() => {
      throw Object.assign(new Error('The ferret is busy.'), { status: 409, code: 'busy' });
    });
    await click('[data-call-bar-kept-send]');
    expect(q('[data-call-bar-kept]')?.textContent).toContain('The ferret is busy.');
  });

  test('what the bar settled is gone from the chat when the person goes back to it', async () => {
    const r = await away();
    await click('[data-call-bar-kept-send]');
    await mounted?.render(r.app(A));
    await settle();
    expect(q('[data-voice-mode-kept]')).toBeNull();
  });

  test('words the chat settled are gone from the bar after a move', async () => {
    const r = await onCall();
    const call = r.client.call;
    r.client.call = (async (route: string) =>
      route.startsWith('POST /v1/voice/kept') ? { state: 'sent' } : await call(route)) as never;
    await interact(() => r.listeners().onFrame(unit({ state: 'listening', turn: 4, kept: keptFragment })));
    await settle();
    await click('[data-voice-mode-kept] button');
    await mounted?.render(r.app(null));
    await settle();
    expect(q('[data-call-bar-kept]')).toBeNull();
  });
});

describe('the call bar: every refused turn, its 6 s, its press, and a dropped connection', () => {
  const words = (text: string, rev: number, final = false) => ({
    words: { turn: 0, rev, offset: 0, total: text.length, text, final },
  });
  const frame = (r: Awaited<ReturnType<typeof onCall>>, patch: Partial<StreamSnapshot>) =>
    interact(() => r.listeners().onFrame(unit(patch)));
  const refuse = async (r: Awaited<ReturnType<typeof onCall>>, code: string, text = 'keep the plain grey boards') => {
    await frame(r, { state: 'hearing', turn: 0, ...words(text, 0) });
    await frame(r, {
      state: 'listening',
      turn: 1,
      last: { turn: 0, outcome: 'dropped', code, ...(code === 'echo' ? { claimable: true as const } : {}) },
      ...words(text, 1, true),
    });
  };
  const claimsOf = (r: Awaited<ReturnType<typeof onCall>>, from: number) =>
    r.sent
      .slice(from)
      .filter((one): one is string => typeof one === 'string')
      .map(one => decodeClaimFrame(one));
  const refused = (): string | null => q('[data-call-bar-note="refused"]')?.textContent ?? null;
  const away = async (to: string | null = null) => {
    const r = await onCall();
    await mounted?.render(r.app(to));
    await settle();
    return r;
  };

  test('a turn refused as the reply’s own words is a chip: the words, "not sent, sounded like the reply", That was me', async () => {
    const r = await away();
    await refuse(r, 'echo');
    expect(refused()).toContain('keep the plain grey boards');
    expect(refused()).toContain('not sent, sounded like the reply');
    const before = r.sent.length;
    await click('[data-call-bar-claim]');
    expect(claimsOf(r, before)).toEqual([{ t: 'claim', turn: 0 }]);
  });

  test('the same chip in the call’s own chat', async () => {
    const r = await onCall();
    await refuse(r, 'echo');
    expect(q('.fy-voice-chip')?.textContent).toContain('not sent, sounded like the reply');
    expect(q('[data-live-draft-claim]')).not.toBeNull();
    expect(q('[data-call-bar]')).toBeNull();
  });

  test('too short to tell has its own words in the bar', async () => {
    const r = await away();
    await refuse(r, 'speaker_unsure', 'okay');
    expect(refused()).toContain('okay');
    expect(refused()).toContain('not sent, too short');
  });

  test('a claim that comes too late, or fails, says so in the bar', async () => {
    for (const [code, sentence] of [
      ['claim_expired', 'Too late to send that one. Please say it again.'],
      ['claim_failed', "Couldn't send that one. Please say it again."],
    ] as const) {
      const r = await away();
      await refuse(r, 'other_speaker');
      await click('[data-call-bar-claim]');
      await frame(r, {
        state: 'listening',
        turn: 1,
        speaker: { lock: 'locked', claims: [{ turn: 0, outcome: 'dropped', code }] },
      });
      expect(q('[data-call-bar-unclaimed]')?.textContent).toBe(sentence);
      await mounted?.unmount();
      mounted = null;
    }
  });

  test('its 6 s start when the chip is on screen: refused while the page is hidden, 10 s later it is shown, and keeps its full 6 s', async () => {
    const r = await away();
    const visibility = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
    let shown = 'hidden';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => shown });
    try {
      await interact(() => document.dispatchEvent(new Event('visibilitychange')));
      await refuse(r, 'other_speaker');
      await clockWait(10_000);
      shown = 'visible';
      await interact(() => document.dispatchEvent(new Event('visibilitychange')));
      expect(refused()).not.toBeNull();
      await clockWait(5_000);
      expect(refused()).not.toBeNull();
      await clockWait(1_500);
      expect(refused()).toBeNull();
    } finally {
      if (visibility === undefined) Reflect.deleteProperty(document, 'visibilityState');
      else Object.defineProperty(document, 'visibilityState', visibility);
    }
  });

  test('seen in the bar for its 6 s, then back in the chat: it does not come back', async () => {
    const r = await away();
    await refuse(r, 'other_speaker');
    expect(refused()).not.toBeNull();
    await clockWait(6_500);
    expect(refused()).toBeNull();
    await mounted?.render(r.app(A));
    await settle();
    expect(q('.fy-voice-chip')).toBeNull();
    await mounted?.render(r.app(null));
    await settle();
    expect(refused()).toBeNull();
  });

  test('a call whose connection dropped says Reconnecting, not Listening, and says so when a turn was open', async () => {
    for (const code of [4408, 1008]) {
      const r = await away();
      await frame(r, { state: 'hearing', turn: 1 });
      await interact(() => r.listeners().onClose('closed', code));
      await settle();
      expect(q('.fy-call-bar__state')?.textContent).toBe('Reconnecting');
      expect(q('[data-call-bar-note="outcome"]')?.textContent).toContain(
        'The connection dropped. Please say that again.',
      );
      await mounted?.unmount();
      mounted = null;
    }
  });

  test('muted, then on a page with no chat: a connection that drops there comes back muted', async () => {
    const r = await onCall();
    await interact(() => r.store.setMuted(A, true));
    await mounted?.render(r.app(null));
    await settle();
    expect(r.opened()).toBe(1);
    await interact(() => r.listeners().onClose('gone', 1011));
    for (let tries = 0; tries < 200 && r.opened() < 2; tries += 1) await clockWait(25);
    expect(r.opened()).toBe(2);
    await interact(() => r.listeners().onOpen?.());
    await r.pcm();
    expect(q('.fy-call-bar__state')?.textContent).toBe('Reconnecting');
    expect(r.lastControl()).toBe('muted');
  });

  test('a dropped connection with no turn open only says Reconnecting', async () => {
    const r = await away();
    await frame(r, { state: 'listening', turn: 0 });
    await interact(() => r.listeners().onClose('closed', 4408));
    await settle();
    expect(q('.fy-call-bar__state')?.textContent).toBe('Reconnecting');
    expect(q('[data-call-bar-note="outcome"]')).toBeNull();
  });

  test('a turn that was SENT with That was me stays sent when the machine stops repeating the claim', async () => {
    const r = await away();
    await refuse(r, 'other_speaker');
    await click('[data-call-bar-claim]');
    const last = { turn: 0, outcome: 'dropped' as const, code: 'other_speaker' };
    await frame(r, {
      state: 'listening',
      turn: 1,
      last,
      speaker: { lock: 'locked', claims: [{ turn: 0, outcome: 'sent', sendId: 'stream-1-0' }] },
    });
    // two seconds on, the machine no longer shows the claim's result, but `last` is still the refusal
    await frame(r, { state: 'listening', turn: 1, last, speaker: { lock: 'locked' } });
    await settle();
    expect(refused()).toBeNull();
    expect(q('[data-call-bar-claim]')).toBeNull();
    expect(r.store.get(A).drafts?.some(draft => draft.notSent !== undefined)).toBe(false);
  });

  test.each(['other_speaker', 'speaker_unsure', 'echo'])(
    'a refused turn (%s) with a chip never says "No words that time." afterwards',
    async code => {
      const r = await away();
      await refuse(r, code);
      expect(refused()).not.toBeNull();
      await clockWait(6_500);
      await frame(r, { state: 'listening', turn: 1, last: { turn: 0, outcome: 'dropped', code } });
      await settle();
      expect(q('[data-call-bar-note="outcome"]')).toBeNull();
      await interact(() => r.store.setMuted(A, true));
      await settle();
      expect(q('[data-call-bar-note="outcome"]')).toBeNull();
    },
  );

  test('a dismissed failure on one stream is not hidden when the same failure comes on the next one', async () => {
    const r = await away();
    const fail = () =>
      frame(r, { state: 'listening', turn: 1, last: { turn: 1, outcome: 'failed', code: 'engine_behind' } });
    await fail();
    expect(q('[data-call-bar-note="outcome"]')).not.toBeNull();
    await click('[data-call-bar-note-dismiss]');
    expect(q('[data-call-bar-note="outcome"]')).toBeNull();
    await frame(r, { state: 'listening', turn: 0 }); // a new stream: the turns count from 0 again
    await fail();
    await settle();
    expect(q('[data-call-bar-note="outcome"]')).not.toBeNull();
  });
});

/**
 * THE CALL SAYS WHO IT IS WITH, NOT THE ID (owner, 2026-12-22: the bar read "Mwbn0003-5e55c4ee" on every call).
 *
 * Teammate first (the callsign), then the task's name, then the id as it is; one name for the bar, the question before a
 * second call, the lock-screen words and the screen reader, kept on the call board so a page that never loaded that chat
 * still has it, and following a rename.
 */
describe('the call names the ferret, not its id', () => {
  const REAL = 'mwbn0003-5e55c4ee';
  const JAYDIN = { name: 'jaydin', title: 'Fix the call bar', state: 'working' };
  const namesIn = (root: Element | null): string[] =>
    [...(root?.querySelectorAll('[aria-label]') ?? [])].map(node => node.getAttribute('aria-label') ?? '');

  test('the bar, drawn on a page with no chat, says the callsign and every spoken label says it too', async () => {
    const r = await onCall(REAL, JAYDIN);
    await mounted?.render(r.app(null));
    await settle();
    expect(q('.fy-call-bar__name')?.textContent).toBe('Jaydin');
    expect(q(`[data-call-bar="${REAL}"]`)?.getAttribute('aria-label')).toBe('Voice call with Jaydin');
    expect(q('[data-call-bar-back]')?.getAttribute('aria-label')).toBe('Back to the call with Jaydin');
    expect(namesIn(q(`[data-call-bar="${REAL}"]`)).join('|')).not.toContain(REAL);
    expect(mounted?.container.textContent).not.toContain('Mwbn0003');
  });

  test('a ferret with no callsign is named by its task', async () => {
    const r = await onCall(REAL, { name: REAL, title: 'Fix the call bar', unnamed: true });
    await mounted?.render(r.app(null));
    await settle();
    expect(q('.fy-call-bar__name')?.textContent).toBe('Fix the call bar');
  });

  test('a ferret the machine cannot read is named by its id as it is', async () => {
    const r = await onCall(REAL);
    await mounted?.render(r.app(null));
    await settle();
    expect(q('.fy-call-bar__name')?.textContent).toBe(REAL);
  });

  test('a rename moves the bar, and the lock-screen words, to the new name', async () => {
    const shown: unknown[] = [];
    const cleared: string[] = [];
    const session = {
      metadata: null as unknown,
      playbackState: 'none',
      setActionHandler: (action: string, handler: unknown) =>
        void (handler === null ? cleared.push(action) : undefined),
    };
    Object.defineProperty(session, 'metadata', {
      get: () => shown.at(-1) ?? null,
      set: (value: unknown) => void shown.push(value),
    });
    class Metadata {
      constructor(readonly init: { artist: string }) {}
    }
    Object.defineProperty(navigator, 'mediaSession', { value: session, configurable: true });
    (globalThis as { MediaMetadata?: unknown }).MediaMetadata = Metadata;
    try {
      const r = await onCall(REAL, JAYDIN);
      await mounted?.render(r.app(null));
      await settle();
      const artists = (): unknown[] => shown.map(value => (value as Metadata | null)?.init?.artist);
      expect(artists()).toContain('Jaydin');
      expect(artists()).not.toContain('Mwbn0003-5e55c4ee');
      await r.changed(REAL, { ...JAYDIN, name: 'sora' });
      await settle();
      expect(q('.fy-call-bar__name')?.textContent).toBe('Sora');
      expect(artists().at(-1)).toBe('Sora');
      // Only the words moved: the controls were never let go, so the sound they hold was not either.
      expect(cleared).toEqual([]);
    } finally {
      Reflect.deleteProperty(navigator, 'mediaSession');
      Reflect.deleteProperty(globalThis, 'MediaMetadata');
    }
  });

  test('a call that ended on its own still says whom it was with', async () => {
    const r = await onCall(REAL, JAYDIN);
    await r.gone();
    await mounted?.render(r.app(null));
    await settle();
    expect(q(`[data-call-ended="${REAL}"] .fy-call-bar__name`)?.textContent).toBe('Jaydin');
    expect(q(`[data-call-ended="${REAL}"]`)?.getAttribute('aria-label')).toBe('Voice call with Jaydin ended');
  });
});

/**
 * END CALL IS RED, AND NOT LIKE MUTE (owner, 2026-12-22: while Muted the microphone and the hang-up icon look alike, and a
 * wrong tap ends the call). The bar's own `color: var(--err)` lost to the ghost button's rule at the same weight, so the
 * hang-up drew grey in every state. It is the design system's filled red button, which no theme-pack rule turns grey.
 */
describe('End call in the call bar', () => {
  test('is the filled red button in every state, and Mute never is', async () => {
    const r = await onCall();
    await mounted?.render(r.app(null));
    await settle();
    const variant = (selector: string): string | null | undefined => q(selector)?.getAttribute('data-variant');
    expect(variant('[data-call-bar-end]')).toBe('destructive');
    expect(variant('[data-call-bar-mute]')).not.toBe('destructive');
    await click('[data-call-bar-mute]');
    expect(q('.fy-call-bar__state')?.textContent).toBe('Muted');
    expect(variant('[data-call-bar-end]')).toBe('destructive');
    expect(q('[data-call-bar-end]')?.getAttribute('aria-label')).toBe('End call');
    expect(q('[data-call-bar-end]')?.getAttribute('aria-pressed')).toBeNull();
  });
});

describe('the call keeps its name current', () => {
  const REAL = 'mwbn0003-5e55c4ee';
  const JAYDIN = { name: 'jaydin', title: 'Fix the call bar', state: 'working' };

  test('a refresh that fails keeps the name, and the next poll mends it', async () => {
    const r = await onCall(REAL, JAYDIN);
    await mounted?.render(r.app(null));
    await settle();
    await r.unreadable(REAL);
    await settle();
    expect(q('.fy-call-bar__name')?.textContent).toBe('Jaydin');
    // It was renamed while the machine could not be read, and no event followed.
    r.ferrets.set(REAL, { ...JAYDIN, name: 'sora' });
    await clockWait(30_000);
    await settle();
    expect(q('.fy-call-bar__name')?.textContent).toBe('Sora');
  });

  test('stops following when the call ends', async () => {
    const r = await onCall(REAL, JAYDIN);
    expect(r.following()).toBe(1);
    await interact(() => r.store.end(REAL));
    await settle();
    expect(r.following()).toBe(0);
  });
});

describe('the call’s name reads are the page’s own', () => {
  const REAL = 'mwbn0003-5e55c4ee';
  const JAYDIN = { name: 'jaydin', title: 'Fix the call bar', state: 'working' };

  test('every one is quiet, so a step-up is never raised for it', async () => {
    const r = await onCall(REAL, JAYDIN);
    await r.changed(REAL, JAYDIN);
    await clockWait(30_000);
    expect(r.nameReads.quiet.length).toBeGreaterThanOrEqual(3);
    expect(r.nameReads.quiet.every(Boolean)).toBe(true);
  });

  test('a read parked behind a wait is one only, and ending the call cancels it', async () => {
    const r = await onCall(REAL, JAYDIN);
    r.nameReads.hold = true;
    await r.changed(REAL, JAYDIN);
    await clockWait(120_000);
    expect(r.nameReads.started).toBe(1);
    expect(r.nameReads.parked).toBe(1);
    await interact(() => r.store.end(REAL));
    await settle();
    expect(r.nameReads.parked).toBe(0);
    await clockWait(120_000);
    expect(r.nameReads.started).toBe(1);
  });
});

describe('a name read that outlives its follower', () => {
  const REAL = 'mwbn0003-5e55c4ee';
  test('still names the ended bar: a cancelled newer read never blocks an older one that finishes', async () => {
    const r = rig();
    r.ferrets.set(REAL, { name: 'jaydin', title: 'Fix the call bar', state: 'working' });
    r.nameReads.hold = true;
    mounted = await mount(r.app(REAL));
    await interact(() => r.store.start(REAL, 'desk'));
    await settle();
    expect(r.nameReads.parked).toBe(2);
    await mounted.render(r.app(null));
    await interact(() => r.store.end(REAL, 'The machine went away.'));
    await settle();
    // The follower's own read was cancelled; the page's first read is still out.
    expect(r.nameReads.parked).toBe(1);
    await interact(() => r.nameReads.release[0]?.());
    await settle();
    expect(q(`[data-call-ended="${REAL}"] .fy-call-bar__name`)?.textContent).toBe('Jaydin');
  });
});
