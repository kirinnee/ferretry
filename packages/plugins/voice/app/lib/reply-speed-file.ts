/** Reading and saving the speed of the computer's own voice (`replyVoice.speed` of the machine's `voice.yaml`), for Settings and for a call. */
import { fileIsPending, heldSaveWords, readConfigFile, writeConfigFile } from '../shell-voice.ts';
import type { VoiceEngineClient } from '../features/settings/voice-engine-api.ts';
import { readReplySpeed, readReplyProvider, withReplySpeed } from './reply-speed-config.ts';

export const VOICE_FILE = 'voice.yaml';
const FILE_PROBLEM = 'voice.yaml has a problem; fix it in the Files panel first.';

export interface ReplySpeedFile {
  readonly speed: number;
  /** Whether the file holds a change that waits for the owner. */
  readonly waits: boolean;
  /** The machine speaks with ElevenLabs, which this speed does not reach. */
  readonly elevenlabs: boolean;
}

/** What the file says now. */
export async function readSpeedFile(client: VoiceEngineClient): Promise<ReplySpeedFile> {
  const file = await readConfigFile(client, VOICE_FILE);
  const speed = readReplySpeed(file.text);
  if (speed === null) throw new Error(FILE_PROBLEM);
  return { speed, waits: fileIsPending(file), elevenlabs: readReplyProvider(file.text) === 'elevenlabs' };
}

/** Saves the speed against the etag just read. Answers the sentence to show when the save waits for the owner with another change. */
export async function saveSpeedFile(client: VoiceEngineClient, speed: number): Promise<string | null> {
  const file = await readConfigFile(client, VOICE_FILE);
  const text = withReplySpeed(file.text, speed);
  if (text === null) throw new Error(FILE_PROBLEM);
  if (text === file.text) return null;
  const written = await writeConfigFile(client, VOICE_FILE, text, file.etag);
  return written.outcome === 'pending' ? heldSaveWords(written.pending?.changes ?? [], true) : null;
}
