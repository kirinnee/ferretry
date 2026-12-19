/**
 * Settings › Voice › Voice mode › Google, small: which Google model the machine's speech engine uses. The same engine either way (one
 * download of its library, the same turns); only the model differs. The larger one is the default and stays chosen until a person picks
 * the other here. The pick is `machineEngine` in voice.yaml; the machine reads it at its next use, so this asks the machine for its
 * state again after saving, and what is installed (Install, Remove) is the panel's own row, not this one's.
 */
import { Segmented } from '../../shell-voice.ts';
import { changeRefusalSentence, readConfigFile, writeConfigFile } from '../../shell-voice.ts';
import { withMachineEngine } from '../../lib/machine-engine-config.ts';
import type { VoiceEngineChoice, VoiceGoogleChoice } from '../../../contract/index.ts';
import type { VoiceEngineClient } from './voice-engine-api.ts';

const VOICE_FILE = 'voice.yaml';

/** Saves the pick in voice.yaml against the etag just read. Throws a sentence a person reads when the file cannot take it. */
export async function saveMachineEngine(client: VoiceEngineClient, pick: VoiceGoogleChoice): Promise<void> {
  try {
    const file = await readConfigFile(client, VOICE_FILE);
    const text = withMachineEngine(file.text, pick);
    if (text === null) throw new Error('voice.yaml has a problem; fix it in the Files panel first.');
    if (text !== file.text) await writeConfigFile(client, VOICE_FILE, text, file.etag);
  } catch (cause) {
    throw new Error(changeRefusalSentence(cause), { cause });
  }
}

export function MachineEngineChoice({
  choice,
  busy,
  onChoose,
}: {
  readonly choice: VoiceEngineChoice;
  readonly busy: boolean;
  readonly onChoose: (pick: VoiceGoogleChoice) => void;
}) {
  const selected = choice.options.find(option => option.id === choice.selected);
  return (
    <div className="flex min-w-0 flex-col gap-1" data-voice-engine-choice={choice.selected}>
      <Segmented
        label="Speech model"
        value={choice.selected}
        disabled={busy}
        options={choice.options.map(option => ({ id: option.id, label: option.label }))}
        onChange={onChoose}
      />
      {selected === undefined ? null : (
        <>
          <p className="fy-vs-note">{selected.description}</p>
          <p className="fy-vs-note" data-voice-engine-credit="">
            {selected.credit}
          </p>
        </>
      )}
    </div>
  );
}
