/**
 * HOW FAST THE REPLY IS SPOKEN IN A CALL, as one small state for the button beside the microphone and for the spoken "faster". The
 * computer's own voice keeps its speed in the machine's `voice.yaml` (heard from the next sentence); this device's own voice keeps it in
 * this browser. One press changes the one that is heard. The page writes with this device's own rights, exactly as Settings does.
 */
import type { VoiceEngineClient } from '../settings/voice-engine-api.ts';
import { readReplyVoice } from '../settings/voice-engine-api.ts';
import { readSpeedFile, saveSpeedFile, VOICE_FILE } from '../../lib/reply-speed-file.ts';
import { changeRefusalSentence } from '../../shell-voice.ts';

interface ReplySpeedState {
  /** What the machine's file says; `null` until it was read, or when its voice has no speed (ElevenLabs). */
  readonly speed: number | null;
  /** One plain sentence when something is to be said: the computer cannot keep up, or the change was not saved. */
  readonly note: string | null;
}

export interface ReplySpeedStore {
  get(): ReplySpeedState;
  subscribe(listener: () => void): () => void;
  /**
   * Sets the speed of the computer's voice. Presses made while one is being saved end in the last one. `aloud`: it was said, not pressed, so
   * one line answers it and says that the words did not go to the ferret.
   */
  set(speed: number, aloud?: boolean): Promise<void>;
  /** Says one sentence for a while. */
  say(note: string): void;
  /** The sentence was read long enough. */
  quiet(): void;
}

export const speedText = (speed: number): string => `${Number(speed.toFixed(1))}×`;

/** Ends every line that answers spoken words, so a person whose words were meant for the ferret sees that they did not go. */
export const NOT_SENT = 'Not sent to the ferret.';
export const heardWish = (speed: number): string => `Reply speed ${speedText(speed)}. ${NOT_SENT}`;

export function createReplySpeedStore(client: VoiceEngineClient): ReplySpeedStore {
  let state: ReplySpeedState = { speed: null, note: null };
  const listeners = new Set<() => void>();
  let unlisten: (() => void) | undefined;
  let wanted: number | undefined;
  /** Whether the last wish was said aloud. */
  let said = false;
  let saving = false;
  const put = (next: Partial<ReplySpeedState>): void => {
    state = { ...state, ...next };
    for (const listener of [...listeners]) listener();
  };
  const look = async (): Promise<void> => {
    try {
      const file = await readSpeedFile(client);
      if (!saving) put({ speed: file.elevenlabs ? null : file.speed });
    } catch {
      // Not read: nothing is offered. Settings says why.
    }
  };
  /** Whether the computer holds the speed just asked for: it answers with the highest one it keeps up with when it does not. */
  const heldTo = async (asked: number): Promise<string | null> => {
    const view = await readReplyVoice(client).catch(() => undefined);
    const keeps = view?.keepsUpTo;
    return keeps === undefined || keeps >= asked
      ? null
      : `${view?.machine ?? 'This computer'} keeps up to ${speedText(keeps)} without holes, so it speaks at that.`;
  };
  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) {
        unlisten = client.onFileChanged?.(VOICE_FILE, () => void look());
        void look();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        unlisten?.();
        unlisten = undefined;
      };
    },
    say: note => put({ note }),
    async set(speed, aloud = false) {
      wanted = speed;
      said = aloud;
      put({ speed, note: aloud ? heardWish(speed) : null });
      if (saving) return;
      saving = true;
      let note: string | null = null;
      try {
        while (wanted !== undefined) {
          const next = wanted;
          wanted = undefined;
          note = (await saveSpeedFile(client, next)) ?? (await heldTo(next));
        }
      } catch (cause) {
        wanted = undefined;
        note = changeRefusalSentence(cause);
      } finally {
        saving = false;
      }
      // A wish that went well keeps the line it has; any other end is said in its place.
      if (note !== null) put({ note: said ? `${note} ${NOT_SENT}` : note });
      await look();
    },
    quiet: () => {
      if (state.note !== null) put({ note: null });
    },
  };
}
