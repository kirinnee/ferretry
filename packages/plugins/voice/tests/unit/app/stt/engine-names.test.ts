/** The plain names a person reads for each way of hearing them: the same everywhere, one owner. */
import { describe, expect, it } from 'bun:test';
import { BROWSER_SPEECH_NAME } from '../../../../app/lib/stt/engine-names.ts';
import { onDeviceModel } from '../../../../app/lib/stt/model-catalog.ts';
import { TRANSCRIPTION_ENGINE_LABELS } from '../../../../app/lib/stt/transcription-log.ts';

describe('engine names', () => {
  it("names the three choices Parakeet 110M, Parakeet 0.6B · live and Your browser's speech", () => {
    expect(onDeviceModel('parakeet-tdt-110m')?.shortName).toBe('Parakeet 110M');
    expect(onDeviceModel('google-audio-transcriber')?.shortName).toBe('Parakeet 0.6B · live');
    expect(BROWSER_SPEECH_NAME).toBe("Your browser's speech");
  });

  it('shows the same names in the transcription log', () => {
    expect(TRANSCRIPTION_ENGINE_LABELS['web-speech']).toBe(BROWSER_SPEECH_NAME);
    expect(TRANSCRIPTION_ENGINE_LABELS['google-audio-transcriber']).toBe('Parakeet 0.6B · live in-browser');
  });
});
