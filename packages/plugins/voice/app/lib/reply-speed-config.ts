/**
 * The speed of the computer's own voice, as `voice.yaml` holds it (`replyVoice.speed`). Read and edited as TEXT like the other voice
 * rows (`reply-voice-config.ts`): the owner's comments and key order survive. 1.0 is the voice as it is and deletes the key: a build from
 * before the setting refuses a file that carries it, so only a person who changed the speed has it.
 */
import { editConfigText, readConfigText } from '@ferretry/std/yaml';
import { REPLY_SPEED_DEFAULT, VoiceConfigSchema } from '../../contract/index.ts';

const VOICE_SCHEMA_MODELINE = '# yaml-language-server: $schema=.schema/voice.json';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** What the file says (1.0 when it says nothing), or `null` when it does not parse or check. */
export const readReplySpeed = (text: string): number | null => {
  const read = readConfigText(text);
  if (!read.ok) return null;
  const checked = VoiceConfigSchema.safeParse(read.read.value);
  return checked.success ? (checked.data.replyVoice.speed ?? REPLY_SPEED_DEFAULT) : null;
};

/** Who speaks for the machine by the file, or `null` when it does not parse or check. */
export const readReplyProvider = (text: string): string | null => {
  const read = readConfigText(text);
  const checked = read.ok ? VoiceConfigSchema.safeParse(read.read.value) : undefined;
  return checked?.success === true ? checked.data.replyVoice.provider : null;
};

/** The file with the speed set, or `null` when it cannot be edited (it does not check, or the speed is not one the voice takes). */
export const withReplySpeed = (text: string, speed: number): string | null => {
  const read = readConfigText(text);
  if (!read.ok || readReplySpeed(text) === null) return null;
  const raw = isRecord(read.read.value) ? read.read.value : {};
  const rawReply = isRecord(raw.replyVoice) ? raw.replyVoice : {};
  const { speed: _was, ...reply } = rawReply;
  const nextReply = speed === REPLY_SPEED_DEFAULT ? reply : { ...reply, speed };
  const { replyVoice: _reply, ...rest } = raw;
  const target = Object.keys(nextReply).length === 0 ? rest : { ...rest, replyVoice: nextReply };
  const next = editConfigText(text, target, raw, VOICE_SCHEMA_MODELINE);
  return readReplySpeed(next) === speed ? next : null;
};
