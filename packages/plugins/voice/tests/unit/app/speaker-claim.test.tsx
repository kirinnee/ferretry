import { afterEach, describe, expect, test } from 'bun:test';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import { type ReactElement, useState } from 'react';
import { decodeClaimFrame, type StreamSnapshot } from '../../../contract/index.ts';
import { LiveDraftBubbles } from '../../../app/components/live-draft.tsx';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import {
  CLAIM_EXPIRED_SENTENCE,
  CLAIM_FAILED_SENTENCE,
  CLAIM_LABEL,
  sendClaim,
} from '../../../app/features/speaker-lock/claim.ts';
import { registerSpeakerLock } from '../../../app/features/speaker-lock/speaker-lock.tsx';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import { draftOnSnapshot, draftOnWords, NO_DRAFTS } from '../../../app/lib/voice-mode/draft.ts';
import type { MicSource, ReplyPlayer } from '../../../app/lib/stream/voice-stream.ts';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import type { SpeakerPort } from '../../../app/lib/voice-chat/ports.ts';
import { createReadAloud } from '../../../app/lib/voice-chat/read-aloud.ts';
import { createVoiceModeStore, useVoiceMode } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import { replyUnit } from '../../support/app/stream-wire.ts';

/**
 * "THAT WAS ME" ON THE PAGE: a greyed turn the speaker lock dropped gets ONE button; a tap sends the claim frame once and hides it;
 * the machine's answer (in the snapshot's `speaker.claims`) pins a sent turn to its send id, or says in plain words that nothing went.
 */

let mounted: Mounted | null = null;
const undo: (() => void)[] = [];
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  for (const off of undo.splice(0)) off();
});

const NONCE = 'eeeeeeeeeeeeeeee';
const frame = (patch: Partial<StreamSnapshot> = {}): Uint8Array => replyUnit({ nonce: NONCE, ...patch });
const words = (text: string, rev: number, final = false, turn = 0): Partial<StreamSnapshot> => ({
  words: { turn, rev, offset: 0, total: text.length, text, final },
});
const settle = (): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, 0)));
const DROPPED = {
  speaker: { lock: 'locked' as const, verdict: 'other' as const },
  state: 'listening' as const,
  turn: 1,
  last: { turn: 0, outcome: 'dropped' as const, code: 'other_speaker' },
};

function rig(reply: 'ready' | 'absent') {
  let listeners!: PluginSocketListeners;
  const sent: (string | Uint8Array)[] = [];
  const socket: PluginSocket = { send: given => void sent.push(given), close: () => undefined };
  const client = {
    socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
      listeners = given;
      return socket;
    },
  };
  const player: ReplyPlayer = {
    play: () => undefined,
    stop: () => undefined,
    position: () => undefined,
    remainingMs: () => 0,
    close: () => undefined,
  };
  const mic: MicSource = { start: async () => undefined, setMuted: () => undefined, stop: () => undefined };
  const device: SpeakerPort = {
    supported: true,
    voices: () => [],
    unlock: () => undefined,
    speak: () => undefined,
    stop: () => undefined,
    onCut: () => () => undefined,
  };
  const settingsStore = new LiveVoiceSettingsStore({ getItem: () => null, setItem: () => undefined });
  const store = createVoiceModeStore();
  undo.push(registerSpeakerLock(store));
  // The same wiring the chat surface has: the bubbles ask for the claim by ferret and turn.
  function Above() {
    const [rows] = useState<{ send?: { sendId: string } }[]>([]);
    return (
      <LiveDraftBubbles
        drafts={useVoiceMode(store, 'ferret-1').drafts ?? []}
        onClaim={turn => sendClaim('ferret-1', turn)}
        rows={rows}
      />
    );
  }
  const controller = createReadAloud({ speaker: device, language: () => 'en-US' });
  const tree = (): ReactElement => (
    <LiveVoiceSettingsProvider store={settingsStore}>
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
    </LiveVoiceSettingsProvider>
  );
  return { store, tree, sent, reply, listeners: () => listeners };
}
type Rig = ReturnType<typeof rig>;

async function begin(r: Rig): Promise<void> {
  mounted = await mount(r.tree());
  await interact(() => r.store.start('ferret-1', 'desk'));
  await interact(() => r.listeners().onOpen?.());
  await settle();
}
const hear = (r: Rig, patch: Partial<StreamSnapshot> = {}) =>
  interact(() => r.listeners().onFrame?.(frame({ reply: r.reply, ...patch })));
const q = (selector: string): HTMLElement | null => mounted?.container.querySelector<HTMLElement>(selector) ?? null;
const claimsSent = (r: Rig) =>
  r.sent
    .filter((one): one is string => typeof one === 'string')
    .map(one => decodeClaimFrame(one))
    .filter(one => one !== undefined);

/** A turn heard, then dropped by the lock with these words. */
async function dropTurn(r: Rig, text = 'buy it now today'): Promise<void> {
  await hear(r, { speaker: { lock: 'locked' }, state: 'hearing', turn: 0, ...words(text, 0) });
  await hear(r, { ...DROPPED, ...words(text, 1, true) });
}

describe.each(['ready', 'absent'] as const)('"That was me" with the reply voice %s', reply => {
  test('a greyed lock-dropped turn has the button; a tap sends the claim frame once and hides it', async () => {
    const r = rig(reply);
    await begin(r);
    await dropTurn(r);
    const button = q('[data-live-draft-claim]');
    expect(button?.textContent).toBe(CLAIM_LABEL);
    expect(button?.getAttribute('data-live-draft-claim')).toBe('0');
    await interact(() => button?.click());
    expect(claimsSent(r)).toEqual([{ t: 'claim', turn: 0 }]);
    expect(q('[data-live-draft-claim]')).toBeNull();
    // The same unit again, and a late second look: still one frame, no button.
    await hear(r, { ...DROPPED, ...words('buy it now today', 1, true) });
    expect(claimsSent(r)).toHaveLength(1);
    expect(q('[data-live-draft-claim]')).toBeNull();
    // The greyed words stay until the machine says what became of them.
    expect(q('.fy-voice-draft--not-sent .fy-voice-draft__words')?.textContent).toBe('buy it now today');
  });
});

describe('where the button is', () => {
  test('too short to tell is claimable too', async () => {
    const r = rig('ready');
    await begin(r);
    await hear(r, { speaker: { lock: 'locked' }, state: 'hearing', turn: 0, ...words('yeah', 0) });
    await hear(r, {
      ...DROPPED,
      last: { turn: 0, outcome: 'dropped', code: 'speaker_unsure' },
      ...words('yeah', 1, true),
    });
    expect(q('[data-live-draft-claim]')).not.toBeNull();
  });

  test('never on a draft being heard, a sent turn, or an ordinary drop; and not before the words are there', async () => {
    const r = rig('ready');
    await begin(r);
    await hear(r, { state: 'hearing', turn: 0, ...words('being heard', 0) });
    expect(q('[data-live-draft]')).not.toBeNull();
    expect(q('[data-live-draft-claim]')).toBeNull();
    await hear(r, {
      state: 'listening',
      turn: 1,
      ...words('being heard now', 1, true),
      last: { turn: 0, outcome: 'sent', sendId: 'stream-1:0' },
    });
    expect(q('[data-live-draft-claim]')).toBeNull();
    await hear(r, { state: 'hearing', turn: 1, ...words('no words', 0, false, 1) });
    await hear(r, { state: 'listening', turn: 2, last: { turn: 1, outcome: 'dropped', code: 'no_words' } });
    expect(q('[data-live-draft-claim]')).toBeNull();
    // A lock drop with no words yet draws nothing at all, so no button either.
    await hear(r, { state: 'listening', turn: 3, last: { turn: 2, outcome: 'dropped', code: 'other_speaker' } });
    expect(q('[data-live-draft-claim]')).toBeNull();
  });

  test('is at least a 44 px target, in theme tokens', async () => {
    const css = await Bun.file(new URL('../../../app/components/voice-mode.css', import.meta.url)).text();
    expect(css).toMatch(/\.fy-voice-draft__claim\s*\{[^}]*min-height:\s*max\(var\(--target-floor, 0px\), 44px\)/u);
    expect(css).not.toMatch(/\.fy-voice-draft__claim[^{]*\{[^}]*(#[0-9a-f]{3,8}|rgb\(|999px)/iu);
  });
});

describe("the machine's answer", () => {
  test('sent: the greyed turn becomes a sent one pinned to its send id, no longer "not sent"', async () => {
    const r = rig('ready');
    await begin(r);
    await dropTurn(r);
    await interact(() => q('[data-live-draft-claim]')?.click());
    await hear(r, {
      ...DROPPED,
      speaker: { lock: 'locked', claims: [{ turn: 0, outcome: 'sent', sendId: 'stream-1:0' }] },
    });
    expect(q('.fy-voice-draft--not-sent')).toBeNull();
    expect(q('[data-live-draft="0"]')?.textContent).toBe('buy it now today');
  });

  test('claim_expired: a short plain note, the button stays gone, and no turn is ended by it', async () => {
    const r = rig('ready');
    await begin(r);
    await dropTurn(r);
    await interact(() => q('[data-live-draft-claim]')?.click());
    const answer = {
      ...DROPPED,
      speaker: { lock: 'locked' as const, claims: [{ turn: 0, outcome: 'dropped' as const, code: 'claim_expired' }] },
    };
    await hear(r, answer);
    await hear(r, answer); // repeated in every unit: idempotent
    expect(q('[data-live-draft-unclaimed]')?.textContent).toBe(CLAIM_EXPIRED_SENTENCE);
    expect(q('[data-live-draft-claim]')).toBeNull();
    expect(claimsSent(r)).toHaveLength(1);
  });

  test('failed: says so in plain words', async () => {
    const r = rig('ready');
    await begin(r);
    await dropTurn(r);
    await interact(() => q('[data-live-draft-claim]')?.click());
    await hear(r, {
      ...DROPPED,
      speaker: { lock: 'locked', claims: [{ turn: 0, outcome: 'failed', code: 'send_failed' }] },
    });
    expect(q('[data-live-draft-unclaimed]')?.textContent).toBe(CLAIM_FAILED_SENTENCE);
  });
});

describe('the draft reducer', () => {
  const snap = (patch: Partial<StreamSnapshot>): StreamSnapshot => ({
    v: 2,
    state: 'listening',
    nonce: NONCE,
    turn: 1,
    ...patch,
  });
  const dropped = () => {
    const heard = draftOnWords(NO_DRAFTS, { turn: 0, text: 'hello there', final: true });
    return draftOnSnapshot(heard, snap({ last: { turn: 0, outcome: 'dropped', code: 'other_speaker' } }));
  };

  test('a sent claim pins the draft once; repeating it changes nothing', () => {
    const claimed = draftOnSnapshot(
      dropped(),
      snap({ speaker: { lock: 'locked', claims: [{ turn: 0, outcome: 'sent', sendId: 's:0' }] } }),
    );
    expect(claimed.drafts).toEqual([{ turn: 0, text: 'hello there', final: true, sendId: 's:0' }]);
    expect(
      draftOnSnapshot(
        claimed,
        snap({ speaker: { lock: 'locked', claims: [{ turn: 0, outcome: 'sent', sendId: 's:0' }] } }),
      ),
    ).toBe(claimed);
  });

  test('a claim for a turn that is not on screen changes nothing, and `last` is never read from a claim', () => {
    const state = dropped();
    expect(
      draftOnSnapshot(
        state,
        snap({ speaker: { lock: 'locked', claims: [{ turn: 9, outcome: 'sent', sendId: 's:9' }] } }),
      ),
    ).toBe(state);
  });
});
