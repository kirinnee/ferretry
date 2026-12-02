/**
 * Which Google model the machine's speech engine uses, as `voice.yaml` holds it (`machineEngine`): `google` (the larger Parakeet) or
 * `google-small`. Read and edited as TEXT like the reply voice's (`reply-voice-config.ts`): the owner's comments and key order survive.
 * The larger model is the default: choosing it deletes the key rather than writing the default, so a file that never named one is untouched.
 */

import { editConfigText, readConfigText } from '@ferretry/std/yaml';
import { type VoiceGoogleChoice, VoiceConfigSchema } from '../../contract/index.ts';

const VOICE_SCHEMA_MODELINE = '# yaml-language-server: $schema=.schema/voice.json';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The pick `voice.yaml` names (`google` when it names none), or `null` when the file does not parse or check. */
export const readMachineEngine = (text: string): VoiceGoogleChoice | null => {
  const read = readConfigText(text);
  if (!read.ok) return null;
  const checked = VoiceConfigSchema.safeParse(read.read.value);
  return checked.success ? (checked.data.machineEngine ?? 'google') : null;
};

/** `voice.yaml` with the pick made, or `null` when the file cannot be edited (it does not check). */
export const withMachineEngine = (text: string, pick: VoiceGoogleChoice): string | null => {
  const read = readConfigText(text);
  if (!read.ok || readMachineEngine(text) === null) return null;
  const raw = isRecord(read.read.value) ? read.read.value : {};
  const { machineEngine: _was, ...rest } = raw;
  const next = editConfigText(
    text,
    pick === 'google' ? rest : { ...rest, machineEngine: pick },
    raw,
    VOICE_SCHEMA_MODELINE,
  );
  return readMachineEngine(next) === pick ? next : null;
};
