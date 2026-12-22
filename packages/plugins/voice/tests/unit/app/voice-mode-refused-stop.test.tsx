import { afterEach, describe, expect, test } from 'bun:test';
import { WithAppHooks, WithViewPlace } from '@ferretry/app/testing';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import { CONVERSATION_INTERRUPT_TURN_HOOK, type InterruptTurnResult } from '@ferretry/plugin-conversation/contract';
import type { ReactElement } from 'react';
import { type StreamSnapshot, UNIT_SAMPLES } from '../../../contract/index.ts';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import type { MicSource, MicUnit, ReplyPlayer } from '../../../app/lib/stream/voice-stream.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { createReadAloud } from '../../../app/lib/voice-chat/read-aloud.ts';
import type { SpeakerPort } from '../../../app/lib/voice-chat/ports.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import { replyUnit } from '../../support/app/stream-wire.ts';
import { nextTurn } from '../../support/turns.ts';

/**
 * PR 3449 r2: talking while the ferret works asks Conversation to stop its turn (speech wins). When the machine REFUSES that
 * stop — a question form is open, so it withholds the key — the turn did not stop, and the panel must not say it did. The
 * machine, the microphone and the device's voice are fakes; the panel, the barge wiring and speech-wins are real.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const NONCE = 'ffffffffffffffff';
const STOPPED = 'Stopped. Go ahead, I am listening.';
const WORKING = 'Working… you can keep talking.';
const frame = (patch: Partial<StreamSnapshot> = {}): Uint8Array =>
  replyUnit({ nonce: NONCE, reply: 'ready', ...patch });

/** How the interrupt hook behaves: it answers, never answers until `release()`, throws, or is not offered at all. */
type Hook =
  | { readonly kind: 'answers' }
  | { readonly kind: 'held' }
  | { readonly kind: 'fails' }
  | { readonly kind: 'absent' };

function rig(answer: InterruptTurnResult, hook: Hook = { kind: 'answers' }) {
  let release: () => void = () => undefined;
  let listeners!: PluginSocketListeners;
  let onUnit: ((unit: MicUnit) => void) | undefined;
  const asked: [string, string | undefined][] = [];
  const player: ReplyPlayer = {
    play: () => undefined,
    stop: () => undefined,
    position: () => undefined,
    remainingMs: () => 0,
    close: () => undefined,
  };
  const texts: string[] = [];
  const socket: PluginSocket = {
    send: frame => {
      if (typeof frame === 'string') texts.push(frame);
    },
    close: () => undefined,
  };
  const client = {
    socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
      listeners = given;
      return socket;
    },
  };
  const mic: MicSource = {
    start: async next => {
      onUnit = next;
    },
    setMuted: () => undefined,
    stop: () => undefined,
  };
  const device: SpeakerPort = {
    supported: true,
    voices: () => [],
    unlock: () => undefined,
    speak: () => undefined,
    stop: () => undefined,
    onCut: () => () => undefined,
  };
  const store = createVoiceModeStore();
  const controller = createReadAloud({ speaker: device, language: () => 'en-US' });
  const interruptTurn = async (ferretId: string, cause?: 'speech-wins'): Promise<InterruptTurnResult> => {
    asked.push([ferretId, cause]);
    if (hook.kind === 'fails') throw new Error('the request failed');
    if (hook.kind === 'held') await new Promise<void>(resolve => (release = resolve));
    return answer;
  };
  const tree = (): ReactElement => (
    <WithAppHooks provided={hook.kind === 'absent' ? {} : { [CONVERSATION_INTERRUPT_TURN_HOOK]: { interruptTurn } }}>
      <WithViewPlace place={{ daemon: 'desk', machine: 'Desk' } as never}>
        <ReadAloudProvider controller={controller}>
          <VoiceModeSlot
            client={client}
            createMic={() => mic}
            createPlayer={() => player}
            deviceSpeaker={() => device}
            fallback={<textarea data-composer="" />}
            ferretId="ferret-1"
            store={store}
            turn={{ state: 'working', live: true }}
          />
        </ReadAloudProvider>
      </WithViewPlace>
    </WithAppHooks>
  );
  return {
    asked,
    /** The person's hushes the page sent the machine (a hush frame with a cut). */
    personHushes: () => texts.filter(text => text.includes('"t":"hush"') && text.includes('"cut"')).length,
    /** The turns the page told the machine it interrupted the work for (an `interrupted` frame). */
    interruptedTurns: () =>
      texts.flatMap(text => (text.includes('"t":"interrupted"') ? [JSON.parse(text).turn as number] : [])),
    release: () => release(),
    store,
    tree,
    listeners: () => listeners,
    pcm: (pcm: Int16Array) => onUnit?.({ samples: pcm, packet: Uint8Array.of(1) }),
  };
}

const settle = async (): Promise<void> => {
  await interact(() => nextTurn());
};

/** The ferret works; the person says enough words over it that speech wins asks for the stop. */
async function talkOverWork(r: ReturnType<typeof rig>): Promise<string> {
  mounted = await mount(r.tree());
  await interact(() => r.store.start('ferret-1', 'desk'));
  await interact(() => r.listeners().onOpen?.());
  await settle();
  await interact(() => r.listeners().onFrame?.(frame({ state: 'listening', turn: 0 })));
  // One microphone unit while the ferret works: speech wins sees the work begin.
  await interact(() => r.pcm(new Int16Array(UNIT_SAMPLES).fill(60)));
  expect(r.store.get('ferret-1').status.sentence).toBe(WORKING);
  const text = 'please change the plan now';
  await interact(() =>
    r.listeners().onFrame?.(
      frame({
        state: 'hearing',
        turn: 1,
        words: { turn: 1, rev: 0, offset: 0, total: text.length, text, final: false },
      }),
    ),
  );
  await settle();
  return r.store.get('ferret-1').status.sentence;
}

describe('voice mode says the turn stopped only when the machine stopped it', () => {
  test('a refused stop (a question form is open): the stop was asked for, and the panel still says the ferret works', async () => {
    const r = rig({ refused: 'A structured question is open' });
    const sentence = await talkOverWork(r);
    expect(r.asked).toEqual([['ferret-1', 'speech-wins']]);
    expect(sentence).not.toBe(STOPPED);
    expect(sentence).toBe(WORKING);
  });

  test('speech wins with nothing playing still tells the machine the person stopped (so a bare "Stop." is stop and wait)', async () => {
    const r = rig({ interrupted: true });
    await talkOverWork(r);
    expect(r.asked).toEqual([['ferret-1', 'speech-wins']]);
    expect(r.personHushes()).toBe(1);
  });

  test('the page tells the machine which turn it interrupted (one frame naming it), so its stop goes plain', async () => {
    const r = rig({ interrupted: true });
    await talkOverWork(r);
    expect(r.asked).toEqual([['ferret-1', 'speech-wins']]);
    expect(r.interruptedTurns()).toEqual([1]);
  });

  test('a stop the machine carried out: the panel says it stopped', async () => {
    const r = rig({ interrupted: true });
    const sentence = await talkOverWork(r);
    expect(r.asked).toEqual([['ferret-1', 'speech-wins']]);
    expect(sentence).toBe(STOPPED);
  });
});

describe('review round 5: the interrupted frame goes only after the interrupt request was answered as done', () => {
  // The daemon, told "the page interrupted turn N", sends N's vouched Stop plain. A frame for a request that did nothing loses the owner's stop.
  test('the frame follows the answer, never the request', async () => {
    const r = rig({ interrupted: true }, { kind: 'held' });
    await talkOverWork(r);
    expect(r.asked).toEqual([['ferret-1', 'speech-wins']]);
    expect(r.interruptedTurns()).toEqual([]); // asked, not yet answered
    r.release();
    await settle();
    expect(r.interruptedTurns()).toEqual([1]);
  });

  test('a refused request sends no frame', async () => {
    const r = rig({ refused: 'A structured question is open' });
    await talkOverWork(r);
    expect(r.asked).toHaveLength(1);
    expect(r.interruptedTurns()).toEqual([]);
  });

  test('a request that fails sends no frame', async () => {
    const r = rig({ interrupted: true }, { kind: 'fails' });
    await talkOverWork(r).catch(() => undefined);
    expect(r.asked).toHaveLength(1);
    expect(r.interruptedTurns()).toEqual([]);
  });

  test('no interrupt hook offered: no frame', async () => {
    const r = rig({ interrupted: true }, { kind: 'absent' });
    await talkOverWork(r);
    expect(r.asked).toEqual([]);
    expect(r.interruptedTurns()).toEqual([]);
  });
});
