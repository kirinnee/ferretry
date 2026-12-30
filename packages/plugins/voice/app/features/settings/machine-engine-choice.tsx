/**
 * Settings › Voice › Voice mode › Google, small: which Google model the machine's speech engine uses. The same engine either way (one
 * download of its library, the same turns); only the model differs. The machine offers it only where Google's engine is picked, already
 * installed, or the only fast one it has (a fresh Install takes the native engine). The pick is `machineEngine` in voice.yaml; the machine reads it at its next use, so this asks the machine for its
 * state again after saving, and what is installed (Install, Remove) is the panel's own row, not this one's.
 */
import { Segmented } from '../../shell-voice.ts';
import { changeRefusalSentence, heldSaveWords, readConfigFile, writeConfigFile } from '../../shell-voice.ts';
import { withMachineEngine } from '../../lib/machine-engine-config.ts';
import type { VoiceEngineChoice, VoiceMachineEngine } from '../../../contract/index.ts';
import type { VoiceEngineClient } from './voice-engine-api.ts';

const VOICE_FILE = 'voice.yaml';

/** The pick was saved and is HELD with somebody's waiting change: the words say what waits (kept apart from any other error). */
export class HeldPick extends Error {}

/** Saves the pick in voice.yaml against the etag just read. Throws a sentence a person reads when the file cannot take it. */
export async function saveMachineEngine(client: VoiceEngineClient, pick: VoiceMachineEngine): Promise<void> {
  let held: readonly string[] | undefined;
  try {
    const file = await readConfigFile(client, VOICE_FILE);
    const text = withMachineEngine(file.text, pick);
    if (text === null) throw new Error('voice.yaml has a problem; fix it in the Files panel first.');
    if (text !== file.text) {
      const written = await writeConfigFile(client, VOICE_FILE, text, file.etag);
      if (written.outcome === 'pending') held = written.pending?.changes ?? [];
    }
  } catch (cause) {
    throw new Error(changeRefusalSentence(cause), { cause });
  }
  // The pick itself never loosens, but a whole text saved over somebody's waiting change is held whole (docs/config-files.md rule 3):
  // the person's pick waits WITH it, and the page says what waits instead of showing a pick that is not in effect as chosen.
  if (held !== undefined) throw new HeldPick(heldSaveWords(held, true));
}

export function MachineEngineChoice({
  choice,
  busy,
  onChoose,
}: {
  readonly choice: VoiceEngineChoice;
  readonly busy: boolean;
  readonly onChoose: (pick: VoiceMachineEngine) => void;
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
      {/* The credit and the measured numbers are behind the row's (i) (`EngineSmallPrint`): only what is needed to choose stands here. */}
      {selected === undefined ? null : <p className="fy-vs-note">{selected.description}</p>}
    </div>
  );
}
