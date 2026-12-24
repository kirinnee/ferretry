/**
 * Settings › Voice › Voice mode › "Send short words too". Off, a turn that is only a noise waits for the words that follow and stays
 * unsent when none come (`daemon/lib/stream/lone-turns.ts`). The switch is `sendShortWords` in the machine's voice.yaml, read at each
 * such turn, so it acts in a call that is already open. It shows what the file says: nothing is drawn as set until it was read.
 */
import { useEffect, useState } from 'react';
import { readSendShortWords, withSendShortWords } from '../../lib/short-words-config.ts';
import {
  changeRefusalSentence,
  fileIsPending,
  heldSaveWords,
  readConfigFile,
  SettingRow,
  SettingSwitch,
  writeConfigFile,
} from '../../shell-voice.ts';
import './voice-settings.css';
import type { VoiceEngineClient } from './voice-engine-api.ts';

const VOICE_FILE = 'voice.yaml';
const FILE_PROBLEM = 'voice.yaml has a problem; fix it in the Files panel first.';

/** What the file says now, and whether it holds a change that waits for the owner. */
async function read(client: VoiceEngineClient): Promise<{ readonly on: boolean; readonly waits: boolean }> {
  const file = await readConfigFile(client, VOICE_FILE);
  const on = readSendShortWords(file.text);
  if (on === null) throw new Error(FILE_PROBLEM);
  return { on, waits: fileIsPending(file) };
}

/** Saves the switch against the etag just read. Answers the sentence to show when the save waits for the owner with another change. */
async function save(client: VoiceEngineClient, on: boolean): Promise<string | null> {
  const file = await readConfigFile(client, VOICE_FILE);
  const text = withSendShortWords(file.text, on);
  if (text === null) throw new Error(FILE_PROBLEM);
  if (text === file.text) return null;
  const written = await writeConfigFile(client, VOICE_FILE, text, file.etag);
  return written.outcome === 'pending' ? heldSaveWords(written.pending?.changes ?? [], true) : null;
}

export function ShortWordsRow({ client }: { readonly client: VoiceEngineClient | null }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (client === null) return undefined;
    let current = true;
    const look = (): void => {
      void read(client).then(
        said => {
          if (!current) return;
          setOn(said.on);
          if (!said.waits) setError(null); // else the line that says what waits stays
        },
        cause => {
          if (current) setError(changeRefusalSentence(cause));
        },
      );
    };
    look();
    const stop = client.onFileChanged?.(VOICE_FILE, look);
    return () => {
      current = false;
      stop?.();
    };
  }, [client]);

  const change = async (next: boolean): Promise<void> => {
    if (client === null) return;
    setSaving(true);
    try {
      const waits = await save(client, next);
      setOn((await read(client)).on);
      setError(waits);
    } catch (cause) {
      setError(changeRefusalSentence(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingRow
      settingId="voice-mode-short-words"
      name="Send short words too"
      hint={
        on === true
          ? 'Every word is sent, also a lone “um”.'
          : 'A lone “um”, or “okay” while the ferret works, is not sent.'
      }
      explanation={
        <p className="m-0">
          When this is off, voice mode waits a few seconds for the words that follow. When none come, the short word
          shows above the message box with “That was me”: one press sends it. “Yes”, “no”, “stop” and numbers always go
          at once.
        </p>
      }
      control={labelId => (
        <SettingSwitch
          checked={on === true}
          disabled={client === null || on === null || saving}
          labelledBy={labelId}
          onChange={next => void change(next)}
        />
      )}
    >
      {error === null ? null : (
        <div className="fy-vs-body">
          <p role="alert" className="fy-vs-note" data-tone="warn">
            {error}
          </p>
        </div>
      )}
    </SettingRow>
  );
}
