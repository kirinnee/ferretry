import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * VOICE MODE IS MACHINE-ONLY (r11 S3, owner 2026-12-12: "then we dont need phone side transcription at all"). The phone's own
 * recognition (the browser's SpeechRecognition, the on-device dictation engines) is DICTATION's, in the composer; no file that
 * runs voice mode may reach it. This reads the source, so a later import that would bring it back fails here at once.
 */
const app = resolve(import.meta.dir, '../../../app');

const sourcesOf = (directory: string): string[] =>
  readdirSync(directory).flatMap(name => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return sourcesOf(path);
    return /\.(ts|tsx)$/u.test(name) ? [path] : [];
  });

/** The files that run voice mode, the Talk button and the notices above the composer. */
const voiceModeFiles = (): string[] => [
  ...sourcesOf(join(app, 'lib/voice-mode')),
  ...[
    'voice-mode-button.tsx',
    'voice-mode-panel.tsx',
    'speech-install-offer.tsx',
    'live-draft.tsx',
    'kept-words.tsx',
  ].map(name => join(app, 'components', name)),
];

/** What only the phone's own listening uses. */
const PHONE_LISTENING = [
  /SpeechRecognition/u,
  /browser-recognition/u,
  /use-dictation/u,
  /stt-settings/u,
  /on-device-voices/u,
  /phone-loop|phone-listener|phone-send|voice-mode-phone|phone-notice|browser-speech-note/u,
  /fallBack|renderPhone/u,
];

describe('voice mode never reaches the phone’s own listening', () => {
  test('the files that run voice mode name none of it', () => {
    const files = voiceModeFiles();
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      const text = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//gu, '')
        .replace(/^\s*\/\/.*$/gmu, '');
      for (const forbidden of PHONE_LISTENING)
        expect({ file: file.slice(app.length), found: forbidden.test(text) ? forbidden.source : null }).toEqual({
          file: file.slice(app.length),
          found: null,
        });
    }
  });

  test('the files that carried the phone engine are gone', () => {
    for (const gone of [
      'lib/voice-mode/phone-loop.ts',
      'lib/voice-mode/phone-listener.ts',
      'lib/voice-mode/phone-send.ts',
      'components/voice-mode-phone.tsx',
      'components/phone-notice.tsx',
      'features/settings/keep-on-phone-row.tsx',
    ])
      expect(() => statSync(join(app, gone))).toThrow();
  });
});
