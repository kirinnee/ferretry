/**
 * Proves that a call never loads a dictation engine: TinyASR chosen for dictation changes nothing about a call, because the
 * call's own code (the voice mode, its stream, the voice chat and the call page) DIRECTLY imports nothing that holds, installs or
 * runs an on-device dictation model, nor the dictation settings that name one. This is a scan of direct imports only: the call
 * page does reach the voice registry through the shared voice store, but that only makes the registry and reads what is
 * installed; a model's worker starts at a dictation's preload or at an install, never at a call. A call is heard by the computer.
 */

import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = join(dirname(fileURLToPath(import.meta.url)), '../../../app');
const CALL_FOLDERS = ['lib/voice-mode', 'lib/stream', 'lib/voice-chat', 'features/call'] as const;
/** Anything that holds, installs, runs or names a dictation engine, or the settings that choose one. */
const DICTATION_ENGINE =
  /on-device-voice|\/tiny-|stt\/stt-settings|use-stt-settings|use-dictation|use-on-device-install|voice-store|model-catalog|model-store/u;

const sourcesOf = (folder: string): string[] =>
  [...new Bun.Glob('**/*.{ts,tsx}').scanSync({ cwd: join(appRoot, folder) })].map(file => join(appRoot, folder, file));

/** Every module path a file imports or re-exports, however its statement is wrapped over lines. */
const importsOf = (file: string): string[] =>
  [...readFileSync(file, 'utf8').matchAll(/\bfrom\s+'([^']+)'|\bimport\s*\(\s*'([^']+)'\s*\)/gu)].map(
    match => match[1] ?? match[2] ?? '',
  );

describe('a call holds no dictation engine', () => {
  it('reads the call folders at all (so an empty list cannot pass)', () => {
    for (const folder of CALL_FOLDERS) expect(sourcesOf(folder).length).toBeGreaterThan(0);
  });

  it('directly imports nothing that holds, installs or names an on-device dictation model, from any call folder', () => {
    const found: string[] = [];
    for (const folder of CALL_FOLDERS)
      for (const file of sourcesOf(folder))
        for (const path of importsOf(file))
          if (DICTATION_ENGINE.test(path)) found.push(`${relative(appRoot, file)} imports ${path}`);
    expect(found).toEqual([]);
  });
});
