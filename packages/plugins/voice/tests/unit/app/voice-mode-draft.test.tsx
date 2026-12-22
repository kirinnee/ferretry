import { afterEach, describe, expect, test } from 'bun:test';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import { type ReactElement, useState } from 'react';
import type { StreamSnapshot } from '../../../contract/index.ts';
import { LiveDraftBubbles } from '../../../app/components/live-draft.tsx';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import { draftOnSnapshot, draftOnWords, NO_DRAFTS } from '../../../app/lib/voice-mode/draft.ts';
import type { MicSource, MicUnit, ReplyPlayer } from '../../../app/lib/stream/voice-stream.ts';
import { createVoiceModeStore, useVoiceMode } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { createReadAloud } from '../../../app/lib/voice-chat/read-aloud.ts';
import type { SpeakerPort } from '../../../app/lib/voice-chat/ports.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import { replyUnit } from '../../support/app/stream-wire.ts';
import { nextTurn } from '../../support/turns.ts';

/**
 * Voice round 11, S1: the grey draft bubble. A fake stream says `hearing` and sends words; the bubble shows "…", then the words
 * (each revision REPLACES the last), then the final text, and goes when the chat has a row with the turn's send id.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const NONCE = 'eeeeeeeeeeeeeeee';
const SEND_ID = 'stream-1:0';
const frame = (patch: Partial<StreamSnapshot> = {}): Uint8Array =>
  replyUnit({ nonce: NONCE, reply: 'ready', ...patch });
const words = (text: string, rev: number, final = false, turn = 0): Partial<StreamSnapshot> => ({
  words: { turn, rev, offset: 0, total: text.length, text, final },
});

function rig() {
  let listeners!: PluginSocketListeners;
  let onUnit: ((unit: MicUnit) => void) | undefined;
  const player: ReplyPlayer = {
    play: () => undefined,
    stop: () => undefined,
    position: () => undefined,
    remainingMs: () => 0,
    close: () => undefined,
  };
  const socket: PluginSocket = { send: () => undefined, close: () => undefined };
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
  let setRows!: (rows: { send?: { sendId: string } }[]) => void;
  const store = createVoiceModeStore();
  /** What Voice draws above the composer: the store's drafts, against the chat's rows. */
  function Above() {
    const [rows, set] = useState<{ send?: { sendId: string } }[]>([]);
    setRows = set;
    return <LiveDraftBubbles drafts={useVoiceMode(store, 'ferret-1').drafts ?? []} rows={rows} />;
  }
  const controller = createReadAloud({ speaker: device, language: () => 'en-US' });
  const tree = (): ReactElement => (
    <ReadAloudProvider controller={controller}>
      <VoiceModeSlot
        client={client}
        createMic={() => mic}
        createPlayer={() => player}
        deviceSpeaker={() => device}
        fallback={<textarea data-composer="" />}
        ferretId="ferret-1"
        store={store}
        turn={{ state: 'your-turn', live: true }}
      />
      <Above />
    </ReadAloudProvider>
  );
  return {
    store,
    tree,
    listeners: () => listeners,
    pcm: (pcm: Int16Array) => onUnit?.({ samples: pcm, packet: Uint8Array.of(1) }),
    rows: (rows: { send?: { sendId: string } }[]) => setRows(rows),
  };
}

const bubbles = (): string[] =>
  [...(mounted?.container.querySelectorAll('[data-live-draft]') ?? [])].map(node => node.textContent ?? '');
const settle = async (): Promise<void> => {
  await interact(() => nextTurn());
};

async function begin(r: ReturnType<typeof rig>): Promise<void> {
  mounted = await mount(r.tree());
  await interact(() => r.store.start('ferret-1', 'desk'));
  await interact(() => r.listeners().onOpen?.());
  await settle();
  await interact(() => r.listeners().onFrame?.(frame()));
}
const hear = (r: ReturnType<typeof rig>, patch: Partial<StreamSnapshot>) =>
  interact(() => r.listeners().onFrame?.(frame(patch)));

describe('the live draft bubble', () => {
  test('nothing is drawn while the machine is only listening', async () => {
    const r = rig();
    await begin(r);
    expect(bubbles()).toEqual([]);
  });

  test('hearing → a grey "…" bubble; each revision replaces the words; the final text stays until a row has the send id', async () => {
    const r = rig();
    await begin(r);
    await hear(r, { state: 'hearing', turn: 0 });
    expect(bubbles()).toEqual(['…']);
    await hear(r, { state: 'hearing', turn: 0, ...words('please fix', 0) });
    expect(bubbles()).toEqual(['please fix']);
    await hear(r, { state: 'hearing', turn: 0, ...words('please fix the login', 1) });
    expect(bubbles()).toEqual(['please fix the login']);
    await hear(r, { state: 'working', turn: 0, ...words('Please fix the login redirect.', 2, true) });
    expect(bubbles()).toEqual(['Please fix the login redirect.']);
    expect(mounted?.container.querySelector('[data-live-draft-final="true"]')).not.toBeNull();
    // The machine sent it: the bubble waits for the chat's own row.
    await hear(r, { state: 'listening', turn: 1, last: { turn: 0, outcome: 'sent', sendId: SEND_ID } });
    expect(bubbles()).toEqual(['Please fix the login redirect.']);
    await interact(() => r.rows([{ send: { sendId: 'someone-else:0' } }]));
    expect(bubbles()).toHaveLength(1);
    await interact(() => r.rows([{ send: { sendId: SEND_ID } }]));
    expect(bubbles()).toEqual([]);
  });

  test('the sent ack in the same frame as the last final fragment: the final text wins, the bubble goes only when the row lands', async () => {
    const r = rig();
    await begin(r);
    const FINAL = 'Please fix the login redirect and run the whole test suite.';
    const cut = 30;
    await hear(r, { state: 'hearing', turn: 0, ...words('fix the login', 0) });
    expect(bubbles()).toEqual(['fix the login']);
    // The final transcript arrives in two fragments; the second shares its frame with the `sent` outcome.
    await hear(r, {
      state: 'working',
      turn: 0,
      words: { turn: 0, rev: 1, offset: 0, total: FINAL.length, text: FINAL.slice(0, cut), final: true },
    });
    expect(bubbles()).toEqual(['fix the login']);
    await hear(r, {
      state: 'listening',
      turn: 1,
      last: { turn: 0, outcome: 'sent', sendId: SEND_ID },
      words: { turn: 0, rev: 1, offset: cut, total: FINAL.length, text: FINAL.slice(cut), final: true },
    });
    expect(bubbles()).toEqual([FINAL]);
    expect(mounted?.container.querySelector('[data-live-draft-final="true"]')).not.toBeNull();
    await interact(() => r.rows([{ send: { sendId: SEND_ID } }]));
    expect(bubbles()).toEqual([]);
  });

  test('a dropped turn leaves no bubble, and a late revision does not bring it back', async () => {
    const r = rig();
    await begin(r);
    await hear(r, { state: 'hearing', turn: 0, ...words('um', 0) });
    expect(bubbles()).toEqual(['um']);
    await hear(r, { state: 'listening', turn: 1, last: { turn: 0, outcome: 'dropped', code: 'no_words' } });
    expect(bubbles()).toEqual([]);
    await hear(r, { state: 'listening', turn: 1, ...words('um', 1, true, 0) });
    expect(bubbles()).toEqual([]);
  });

  test('words held at a pause and joined into the next turn: the held bubble goes when the joined message sends, and the row clears the rest', async () => {
    const r = rig();
    await begin(r);
    // Turn 0 stops on an unfinished sentence: the machine holds it, so the turn ends with no outcome and its bubble stays.
    await hear(r, { state: 'hearing', turn: 0, ...words('I want to check the', 0) });
    await hear(r, { state: 'listening', turn: 0, ...words('I want to check the', 1, false, 0) });
    expect(bubbles()).toEqual(['I want to check theNot sent yet']);
    // The person carries on (turn 1); the machine sends ONE message, the held words joined to the new ones, as turn 1.
    const JOINED = 'I want to check the logs please';
    await hear(r, { state: 'hearing', turn: 1, ...words('logs please', 0, false, 1) });
    // V3: still ONE bubble (the held words are the start of it), never a stack of the held fragment and the new one.
    expect(bubbles()).toEqual(['I want to check the logs please']);
    await hear(r, { state: 'working', turn: 1, ...words(JOINED, 1, true, 1) });
    await hear(r, { state: 'listening', turn: 2, last: { turn: 1, outcome: 'sent', sendId: 'stream-1:1' } });
    // No grey draft of the held words is left beside the joined message's own bubble.
    expect(bubbles()).toEqual([JOINED]);
    await interact(() => r.rows([{ send: { sendId: 'stream-1:1' } }]));
    expect(bubbles()).toEqual([]);
  });

  test('muted: no bubble, and talking again after Unmute draws one', async () => {
    const r = rig();
    await begin(r);
    await hear(r, { state: 'hearing', turn: 0, ...words('hello', 0) });
    expect(bubbles()).toEqual(['hello']);
    await interact(() => r.store.setMuted('ferret-1', true));
    expect(bubbles()).toEqual([]);
    await interact(() => r.store.setMuted('ferret-1', false));
    expect(bubbles()).toEqual(['hello']);
  });

  test('ending voice mode takes the bubble away', async () => {
    const r = rig();
    await begin(r);
    await hear(r, { state: 'hearing', turn: 0 });
    expect(bubbles()).toEqual(['…']);
    await interact(() => r.store.end('ferret-1'));
    expect(bubbles()).toEqual([]);
  });
});

describe('the draft reducer', () => {
  const snap = (patch: Partial<StreamSnapshot>): StreamSnapshot => ({
    v: 2,
    state: 'listening',
    nonce: NONCE,
    turn: 0,
    ...patch,
  });
  test('a revision replaces, never appends; a sent turn takes only its final words', () => {
    let s = draftOnSnapshot(NO_DRAFTS, snap({ state: 'hearing' }));
    s = draftOnWords(s, { turn: 0, text: 'a', final: false });
    s = draftOnWords(s, { turn: 0, text: 'a b', final: false });
    expect(s.drafts).toEqual([{ turn: 0, text: 'a b', final: false }]);
    s = draftOnSnapshot(s, snap({ turn: 1, last: { turn: 0, outcome: 'sent', sendId: SEND_ID } }));
    s = draftOnWords(s, { turn: 0, text: 'late interim', final: false });
    expect(s.drafts).toEqual([{ turn: 0, text: 'a b', final: false, sendId: SEND_ID }]);
    s = draftOnWords(s, { turn: 0, text: 'A b.', final: true });
    expect(s.drafts).toEqual([{ turn: 0, text: 'A b.', final: true, sendId: SEND_ID }]);
  });
  test('a sent turn the screen never heard still gets its final text; a failed one never does', () => {
    let s = draftOnSnapshot(NO_DRAFTS, snap({ turn: 1, last: { turn: 0, outcome: 'sent', sendId: SEND_ID } }));
    s = draftOnWords(s, { turn: 0, text: 'Hello.', final: true });
    expect(s.drafts).toEqual([{ turn: 0, text: 'Hello.', final: true, sendId: SEND_ID }]);
    let d = draftOnSnapshot(NO_DRAFTS, snap({ state: 'hearing' }));
    d = draftOnSnapshot(d, snap({ turn: 1, last: { turn: 0, outcome: 'failed', code: 'send_failed' } }));
    expect(draftOnWords(d, { turn: 0, text: 'Hello.', final: true }).drafts).toEqual([]);
  });
  test('the same snapshot twice changes nothing (no re-render)', () => {
    const once = draftOnSnapshot(NO_DRAFTS, snap({ state: 'hearing' }));
    expect(draftOnSnapshot(once, snap({ state: 'hearing' }))).toBe(once);
  });
});
