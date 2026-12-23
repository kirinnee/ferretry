/**
 * "Send short words too", as `voice.yaml` holds it (`sendShortWords`). Read and edited as TEXT like the speech model's pick
 * (`machine-engine-config.ts`): the owner's comments and key order survive. Off is the default and deletes the key: a build from before
 * the switch refuses a file that carries it, so only a person who turned it on has it.
 */
import { editConfigText, readConfigText } from '@ferretry/std/yaml';
import { VoiceConfigSchema } from '../../contract/index.ts';

const VOICE_SCHEMA_MODELINE = '# yaml-language-server: $schema=.schema/voice.json';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** What the file says (off when it says nothing), or `null` when it does not parse or check. */
export const readSendShortWords = (text: string): boolean | null => {
  const read = readConfigText(text);
  if (!read.ok) return null;
  const checked = VoiceConfigSchema.safeParse(read.read.value);
  return checked.success ? checked.data.sendShortWords : null;
};

/** The file with the switch set, or `null` when it cannot be edited (it does not check). */
export const withSendShortWords = (text: string, on: boolean): string | null => {
  const read = readConfigText(text);
  if (!read.ok || readSendShortWords(text) === null) return null;
  const raw = isRecord(read.read.value) ? read.read.value : {};
  const { sendShortWords: _was, ...rest } = raw;
  const next = editConfigText(text, on ? { ...rest, sendShortWords: true } : rest, raw, VOICE_SCHEMA_MODELINE);
  return readSendShortWords(next) === on ? next : null;
};
