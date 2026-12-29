/**
 * THE MACHINE'S READING VOICE FOR A WHOLE VOICE-MODE SESSION. One `createMachineSpeaker` is attached to the page's reader for as
 * long as voice mode is on, across every stream the session opens: a reading that finishes while the stream is lost (a reconnect,
 * or a retry that closes before it opens) waits for the next stream and is said there, instead of ending with the stream. The
 * reading and the live lines say through one stream view, so a stop both make together is one hush.
 */
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import type { ReplyState } from '../../contract/index.ts';
import type { PausableReplyPlayer } from '../lib/stream/pausable-player.ts';
import type { VoiceStreamHandle } from '../lib/stream/voice-stream.ts';
import type { ReadAloudController } from '../lib/voice-chat/read-aloud.ts';
import type { BargeWiring } from '../lib/voice-mode/barge-wiring.ts';
import { createMachineSpeaker } from '../lib/voice-mode/machine-speaker.ts';
import type { SessionVoice, WaitingMeter } from '../lib/voice-mode/session-voice.ts';
import { shareStream } from '../lib/voice-mode/shared-stream.ts';

interface SessionSpeakerInput {
  /** The session's open stream, when there is one. */
  readonly handle: RefObject<VoiceStreamHandle | null>;
  readonly player: PausableReplyPlayer | undefined;
  readonly sessionVoice: SessionVoice;
  /** The person chose the phone's own voice. */
  readonly phoneVoice: RefObject<boolean>;
  /** The machine's reply voice, as the open stream last said. */
  readonly replyState: RefObject<ReplyState | undefined>;
  readonly waiting: WaitingMeter;
  readonly reader: ReadAloudController;
  /** Who is making the machine's voice heard: the reading of a whole reply, and the live lines. */
  readonly voices: RefObject<{ reading: boolean; lines: boolean }>;
  /** Told whether the machine's voice is heard (the reading or the live lines). */
  readonly setMachineVoice: (heard: boolean) => void;
  /** The open stream's barge-in wiring: a new reading is a new reply, so its echo memory must not carry the one it replaced. */
  readonly barge: RefObject<Pick<BargeWiring, 'replyStarted'> | null>;
}

export function useSessionSpeaker(input: SessionSpeakerInput) {
  const { handle, player, sessionVoice, phoneVoice, replyState, waiting, reader, voices, setMachineVoice, barge } =
    input;
  const [stream] = useState(() => shareStream(() => handle.current ?? undefined));
  /** The machine's sound was heard in this call: a device that can no longer play it says nothing, it never takes over in the middle. */
  const heard = useRef(false);
  // A device that cannot decode the machine's sound (or has no sound output) hears none of it: every line goes to its own voice instead (B5-7).
  const wholeVoice = useCallback((): 'machine' | 'device' => {
    if ((player?.position()?.samples ?? 0) > 0) heard.current = true;
    const decoderFailed = player === undefined || (player.failed?.() === true && !heard.current);
    return sessionVoice.reading({ phone: phoneVoice.current, decoderFailed });
  }, [sessionVoice, phoneVoice, player]);
  // The machine's voice is the one for this call unless the call decided for the phone's (`session-voice.ts`): a machine voice that is
  // BROKEN is still asked for every line (it fails, the words stay in the chat, the next message tries it again), never given up on.
  const machineReply = useCallback((): ReplyState | undefined => {
    if (wholeVoice() === 'device') return 'absent';
    return replyState.current === 'absent' ? 'ready' : replyState.current;
  }, [wholeVoice, replyState]);
  const [speaker] = useState(() =>
    player === undefined
      ? undefined
      : createMachineSpeaker({
          // Nothing is handed to the machine before the call has decided whose voice reads: the reading waits, as it does for a lost stream.
          stream: () => (wholeVoice() === 'device' || sessionVoice.decided() ? stream() : undefined),
          replyState: machineReply,
          player,
          // Only a call decided for the phone's voice lets the reading fall to it; a broken machine voice speaks nothing.
          deviceMayRead: () => wholeVoice() === 'device',
          onWaiting: waiting.reading,
          onActive: active => {
            if (active) sessionVoice.lineWaits();
            if (active) barge.current?.replyStarted();
            voices.current.reading = active;
            setMachineVoice(voices.current.reading || voices.current.lines);
          },
        }),
  );
  useEffect(() => {
    // Without a player this device reads the call, and the reader must know that too: only a voice that keeps the text here, and the page says so.
    if (speaker === undefined) wholeVoice();
    reader.attach(speaker ?? null, () => !phoneVoice.current);
    return () => reader.attach(null);
  }, [reader, speaker, phoneVoice, wholeVoice]);
  return { stream, wholeVoice, machineReply, speaker };
}
