/**
 * What turns speech into words on the machine, as `voice.yaml` holds it (`machineEngine`): TinyASR, the fast listening, or one of Google's. Read and edited as TEXT like the reply voice's (`reply-voice-config.ts`): the owner's comments and key order survive.
 * A pick is always WRITTEN, the larger model too: a file that names none means nothing was picked, and a fresh Install then takes the
 * machine's own, not Google's.
 */

import { editConfigText, readConfigText } from '@ferretry/std/yaml';
import { type VoiceMachineEngine, VoiceConfigSchema } from '../../contract/index.ts';

const VOICE_SCHEMA_MODELINE = '# yaml-language-server: $schema=.schema/voice.json';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The pick `voice.yaml` names (`google` when it names none), or `null` when the file does not parse or check. */
export const readMachineEngine = (text: string): VoiceMachineEngine | null => {
  const read = readConfigText(text);
  if (!read.ok) return null;
  const checked = VoiceConfigSchema.safeParse(read.read.value);
  return checked.success ? (checked.data.machineEngine ?? 'google') : null;
};

/** `voice.yaml` with the pick made, or `null` when the file cannot be edited (it does not check). */
export const withMachineEngine = (text: string, pick: VoiceMachineEngine): string | null => {
  const read = readConfigText(text);
  if (!read.ok || readMachineEngine(text) === null) return null;
  const raw = isRecord(read.read.value) ? read.read.value : {};
  const next = editConfigText(text, { ...raw, machineEngine: pick }, raw, VOICE_SCHEMA_MODELINE);
  return readMachineEngine(next) === pick ? next : null;
};
