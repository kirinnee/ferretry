/** What a voice-mode session is run with besides the call's own facts: the browser's, unless a suite supplies its own. */
import { browserSpeaker } from '../../lib/voice-chat/speech-synthesis.ts';
import type { SpeakerPort } from '../../lib/voice-chat/ports.ts';
import { reconnectDelayMs } from '../../lib/voice-mode/turn-loss.ts';
import { type ClassSwitchSource, PAGE_CLASS_SWITCH, SWITCH_WAIT_MS } from '../../lib/voice-mode/link-switch.ts';
import { voiceModeMic } from '../../lib/stream/mic-source.ts';
import { createVoiceModePlayer } from '../../lib/stream/reply-player.ts';
import type { MicSource, ReplyPlayer } from '../../lib/stream/voice-stream.ts';

export interface SessionInjections {
  readonly createMic: () => MicSource;
  readonly createPlayer: () => ReplyPlayer;
  readonly deviceSpeaker: () => SpeakerPort;
  readonly switchWaitMs: number;
  readonly classSwitch: ClassSwitchSource;
  readonly reconnectMs: (attempt: number) => number;
}

export const SESSION_DEFAULTS: SessionInjections = {
  createMic: voiceModeMic,
  createPlayer: createVoiceModePlayer,
  deviceSpeaker: browserSpeaker,
  switchWaitMs: SWITCH_WAIT_MS,
  classSwitch: PAGE_CLASS_SWITCH,
  reconnectMs: reconnectDelayMs,
};
