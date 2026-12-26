import { afterEach, describe, expect, test } from 'bun:test';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import type { MicSource, ReplyPlayer } from '../../../app/lib/stream/voice-stream.ts';
import { createReadAloud } from '../../../app/lib/voice-chat/read-aloud.ts';
import type { SpeakerPort } from '../../../app/lib/voice-chat/ports.ts';
import { RECONNECT_ATTEMPTS, RECONNECTING_SENTENCE } from '../../../app/lib/voice-mode/turn-loss.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import { pageClock } from '../../support/app/page-clock.ts';
import { replyUnit } from '../../support/app/stream-wire.ts';

/**
 * VOICE MODE NEVER USES THE PHONE'S OWN SPEECH (r11 S3, owner 2026-12-12). A machine stream that is lost is reopened under the SAME
 * session while the Talk button says "Reconnecting…"; a refusal is not reopened; and after the last try voice mode ends with a notice
 * that carries Retry. Before this change a lost stream handed the loop to the phone's own engine.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const mic: MicSource = { start: async () => undefined, setMuted: () => undefined, stop: () => undefined };
const device: SpeakerPort = {
  supported: true,
  voices: () => [],
  unlock: () => undefined,
  speak: () => undefined,
  stop: () => undefined,
};
const reader = createReadAloud({ speaker: device, language: () => 'en-US' });
const player: ReplyPlayer = {
  position: () => undefined,
  play: () => undefined,
  stop: () => undefined,
  remainingMs: () => 0,
  close: () => undefined,
};

/** A machine whose every stream the suite can close: `speech` is what the engine read answers, `streams` every socket opened. */
const machine = (speech: 'ready' | 'not_installed' | 'unreachable' = 'ready') => {
  const starts: { session: string; class: string }[] = [];
  const asked: string[] = [];
  let warmed = 0;
  let listeners: PluginSocketListeners | undefined;
  let sockets = 0;
  const socket: PluginSocket = {
    send: frame => {
      if (typeof frame === 'string' && frame.startsWith('{"t":"start"')) starts.push(JSON.parse(frame));
    },
    close: () => undefined,
  };
  const client = {
    call: async (route: string) => {
      if (route === 'POST /v1/voice/warm') {
        warmed += 1;
        throw new Error('a machine from before this route');
      }
      asked.push(route);
      if (speech === 'unreachable') throw new Error('offline');
      return {
        state: speech,
        machine: 'desk',
        label: 'Speech',
        sizeBytes: 698_905_830,
        doneBytes: speech === 'ready' ? 698_905_830 : 0,
        loaded: false,
      };
    },
    socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
      listeners = given;
      sockets += 1;
      return socket;
    },
  };
  return {
    client,
    starts,
    asked,
    warmed: () => warmed,
    sockets: () => sockets,
    frame: () =>
      interact(() =>
        listeners?.onFrame?.(
          replyUnit(
            { nonce: 'eeeeeeeeeeeeeeee', reply: 'ready', state: 'listening' },
            (starts.at(-1)?.class ?? 'a') as 'a',
          ),
        ),
      ),
    /** A `loading` frame: what the machine sends before it has claimed the ferret or warmed up. */
    loading: () =>
      interact(() => listeners?.onFrame?.(replyUnit({ state: 'loading' }, (starts.at(-1)?.class ?? 'a') as 'a'))),
    open: () => interact(() => listeners?.onOpen?.()),
    close: (code: number | undefined, reason = 'gone') => interact(() => listeners?.onClose(reason, code)),
    /** The machine refuses the stream before it opens, with a status and (as a rule) words of its own. */
    refuse: (status: number, error?: string) =>
      interact(() =>
        listeners?.onClose(`the daemon refused this stream: ${status}`, undefined, {
          status,
          body: error === undefined ? '' : { error, code: 'refused' },
        }),
      ),
  };
};

const { wait } = pageClock();
const until = async (condition: () => boolean, what: string): Promise<void> => {
  for (let tries = 0; tries < 200; tries += 1) {
    if (condition()) return;
    await wait(25);
  }
  throw new Error(`timed out waiting for ${what}`);
};

const begin = async (r: ReturnType<typeof machine>, reconnectMs: (attempt: number) => number = () => 20) => {
  const store = createVoiceModeStore();
  mounted = await mount(
    <ReadAloudProvider controller={reader}>
      <VoiceModeSlot
        client={r.client as never}
        createMic={() => mic}
        createPlayer={() => player}
        fallback={<textarea data-composer="" />}
        ferretId="ferret-1"
        reconnectMs={reconnectMs}
        store={store}
        turn={undefined}
      />
    </ReadAloudProvider>,
  );
  await interact(() => store.start('ferret-1', 'desk'));
  await until(() => r.sockets() === 1, 'the first stream to be opened');
  await r.open();
  // The call's one read of the machine for the fast-voice notice (`fast-voice.tsx`) is not what these tests count.
  await wait(30);
  r.asked.length = 0;
  return store;
};

describe('a lost machine stream is reopened, never handed to the phone', () => {
  test('RED→GREEN (before: the loop moved to this phone with a banner): a 1011 close opens a NEW stream under the SAME session, saying "Reconnecting…" meanwhile', async () => {
    const r = machine();
    const store = await begin(r);
    expect(r.starts).toHaveLength(1);
    const session = store.get('ferret-1').session;
    await r.close(1011);
    expect(store.get('ferret-1').status.sentence).toBe(RECONNECTING_SENTENCE);
    // The reopen waits a moment, asks the machine whether speech is there, and opens the next socket.
    await until(() => r.asked.length === 1, 'the machine to be asked about its speech');
    await until(() => r.sockets() === 2, 'the second stream to be opened');
    expect(store.get('ferret-1').status.sentence).toBe(RECONNECTING_SENTENCE);
    await r.open();
    await until(() => r.starts.length === 2, 'the second start record');
    expect(r.starts[1]?.session).toBe(session);
    // The machine answers on the new stream: "Reconnecting…" is over.
    await r.frame();
    expect(store.get('ferret-1').status.sentence).not.toBe(RECONNECTING_SENTENCE);
    expect(store.get('ferret-1')).toMatchObject({ active: true, notice: null, session });
    expect('engine' in store.get('ferret-1')).toBe(false);
    // The load is asked for once per call, not once per stream; that the machine refused it changed nothing.
    expect(r.warmed()).toBe(1);
  });

  test('a close for a refused permission (4403) is NOT reopened: voice mode ends with the sentence and no phone engine', async () => {
    const r = machine();
    const store = await begin(r);
    await r.close(4403);
    expect(store.get('ferret-1')).toMatchObject({ active: false });
    expect(store.get('ferret-1').notice).toContain('permission');
    expect(store.get('ferret-1').retry).toBeUndefined();
    await wait(800);
    expect(r.starts).toHaveLength(1);
    // Read once for the call's voice and once for the fast-voice notice; the phone's engine is never asked for.
    expect(r.asked.filter(route => route !== 'GET /v1/voice/engine')).toEqual([
      'GET /v1/voice/reply-voice',
      'GET /v1/voice/reply-voice',
    ]);
  });

  const line = (): string | undefined =>
    mounted?.container.querySelector('[data-voice-mode-retry-wait]')?.textContent ?? undefined;

  test('too many connections (4429 from the link): the page says so and counts to the next try, then the call is back', async () => {
    const r = machine();
    const store = await begin(r, () => 3_000);
    await r.close(4429, 'too many connections');
    expect(line()).toBe('Too many connections just now. Trying again in 3 s.');
    expect(store.get('ferret-1').status.sentence).toContain('Too many connections just now.');
    await wait(1_000);
    expect(line()).toBe('Too many connections just now. Trying again in 2 s.');
    await until(() => r.sockets() === 2, 'the next try');
    expect(line()).toContain('Trying again now.');
    await r.open();
    await r.frame();
    expect(line()).toBeUndefined();
    expect(store.get('ferret-1')).toMatchObject({ active: true, notice: null });
  });

  test('a lost machine: a short wait says nothing extra, a long one names the machine and the seconds', async () => {
    const r = machine();
    await begin(r, attempt => (attempt === 1 ? 500 : 10_000));
    await r.close(1006);
    expect(line()).toBeUndefined();
    await until(() => r.sockets() === 2, 'the first reopen');
    await r.close(1006);
    expect(line()).toBe('Lost desk. Trying again in 10 s.');
  });

  test('a call that gave up because the link is full never says that the machine is serving voice chats', async () => {
    const r = machine();
    const store = await begin(r);
    for (let attempt = 1; attempt <= RECONNECT_ATTEMPTS; attempt += 1) {
      await r.close(4429, 'too many connections');
      await until(() => r.sockets() === attempt + 1, `reopen ${attempt}`);
    }
    await r.close(4429, 'too many connections');
    await until(() => !store.get('ferret-1').active, 'the last try to fail');
    expect(store.get('ferret-1')).toMatchObject({
      notice: 'Too many connections just now. Try again in a minute.',
      retry: true,
    });
  }, 30_000);

  test('a reopen refused for a permission (403) ends the call at once in the machine’s words, with no further try', async () => {
    const r = machine();
    const store = await begin(r);
    await r.close(1006);
    await until(() => r.sockets() === 2, 'the reopen');
    await r.refuse(403, 'This device may not use voice on desk.');
    expect(store.get('ferret-1')).toMatchObject({ active: false, notice: 'This device may not use voice on desk.' });
    expect(store.get('ferret-1').retry).toBeUndefined();
    await wait(1_000);
    expect(r.sockets()).toBe(2);
  });

  test('a refusal without words still says why', async () => {
    const r = machine();
    const store = await begin(r);
    await r.refuse(403);
    expect(store.get('ferret-1')).toMatchObject({
      active: false,
      notice: 'This device may no longer use voice on this machine.',
    });
  });

  test('a machine that wants an unlock first (401) ends the call at once with Retry, which asks for it', async () => {
    const r = machine();
    const store = await begin(r);
    await r.refuse(401, 'Unlock desk first.');
    expect(store.get('ferret-1')).toMatchObject({ active: false, notice: 'Unlock desk first.', retry: true });
    await wait(1_000);
    expect(r.sockets()).toBe(1);
  });

  test('a busy machine (429) is tried again, and its own words are said if it stays busy', async () => {
    const r = machine();
    const store = await begin(r);
    for (let attempt = 1; attempt <= RECONNECT_ATTEMPTS; attempt += 1) {
      await r.refuse(429, 'This device already has a voice stream open.');
      expect(store.get('ferret-1').active).toBe(true);
      await until(() => r.sockets() === attempt + 1, `reopen ${attempt}`);
    }
    await r.refuse(429, 'This device already has a voice stream open.');
    expect(store.get('ferret-1')).toMatchObject({
      active: false,
      notice: 'This device already has a voice stream open.',
      retry: true,
    });
  }, 30_000);

  test('a machine that has lost its speech gets the install offer, not a loop of refused streams', async () => {
    const r = machine('not_installed');
    const store = await begin(r);
    await r.close(1011);
    await until(() => !store.get('ferret-1').active, 'voice mode to end with the install offer');
    expect(store.get('ferret-1').notice).toBe('Voice mode needs speech installed on desk.');
    expect(store.get('ferret-1').offer).toEqual({ machine: 'desk', sizeBytes: 698_905_830, installing: false });
    expect(r.starts).toHaveLength(1);
  });

  test(`${RECONNECT_ATTEMPTS} lost reopens in a row end voice mode with a notice that carries Retry (and nothing starts on the phone)`, async () => {
    const r = machine();
    const store = await begin(r);
    // Each stream drops before the machine says anything, so the count of failed tries is never reset.
    for (let attempt = 1; attempt <= RECONNECT_ATTEMPTS; attempt += 1) {
      await r.close(1006);
      await until(() => r.sockets() === attempt + 1, `reopen ${attempt}`);
      await r.open();
    }
    await r.close(1006);
    await until(() => !store.get('ferret-1').active, 'the last try to fail');
    expect(store.get('ferret-1')).toMatchObject({ active: false, retry: true });
    expect(store.get('ferret-1').notice).toContain('Lost desk and could not reconnect');
  }, 30_000);

  test('startup failures that only ever reach `loading` do not reset the budget: after the first stream and RECONNECT_ATTEMPTS reopens voice mode ends with Retry, no further socket', async () => {
    const r = machine();
    const store = await begin(r);
    // Each stream says `loading`, then fails (warmup keeps failing): the machine never proved a healthy start.
    for (let attempt = 1; attempt <= RECONNECT_ATTEMPTS; attempt += 1) {
      await r.loading();
      await r.close(1011);
      await until(() => r.sockets() === attempt + 1, `reopen ${attempt}`);
      await r.open();
    }
    await r.loading();
    await r.close(1011);
    await until(() => !store.get('ferret-1').active, 'the last try to fail');
    expect(store.get('ferret-1')).toMatchObject({ active: false, retry: true });
    await wait(300);
    expect(r.sockets()).toBe(RECONNECT_ATTEMPTS + 1);
  }, 30_000);

  test('a HEALTHY start (a listening frame) starts the budget over: a later loss gets the full RECONNECT_ATTEMPTS again', async () => {
    const r = machine();
    const store = await begin(r);
    for (let attempt = 1; attempt < RECONNECT_ATTEMPTS; attempt += 1) {
      await r.close(1006);
      await until(() => r.sockets() === attempt + 1, `reopen ${attempt}`);
      await r.open();
    }
    await r.frame();
    const before = r.sockets();
    for (let attempt = 1; attempt <= RECONNECT_ATTEMPTS; attempt += 1) {
      await r.close(1006);
      await until(() => r.sockets() === before + attempt, `reopen after health ${attempt}`);
      await r.open();
    }
    expect(store.get('ferret-1').active).toBe(true);
  }, 30_000);
});
