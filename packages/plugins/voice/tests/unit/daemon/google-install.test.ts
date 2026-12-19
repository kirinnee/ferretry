import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { VoiceEngineError } from '../../../contract/index.ts';
import type { EngineFilesPort } from '../../../daemon/lib/engine/ports.ts';
import type { GoogleLibrary } from '../../../daemon/lib/google/catalog.ts';
import { installLibrary } from '../../../daemon/lib/google/install.ts';
import { zip } from '../../support/daemon/zip.ts';

/** The library's install on its own: what it asks the network for, what it keeps, and what it refuses. */

const body = (text: string) => new TextEncoder().encode(text);
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const ENTRY = 'mediapipe/tasks/c/libmediapipe.so';
const LIB = body('the google library');

function libraryOf(wheel: Uint8Array): GoogleLibrary {
  return {
    role: 'libmediapipe',
    label: 'Google speech library',
    url: 'https://files.pythonhosted.org/x/mediapipe.whl',
    bytes: LIB.byteLength,
    sha256: sha(LIB),
    wheel: {
      url: 'https://files.pythonhosted.org/x/mediapipe.whl',
      bytes: wheel.byteLength,
      sha256: sha(wheel),
      entry: ENTRY,
    },
  };
}

function rig(wheel: Uint8Array, options: { held?: Uint8Array; writeFails?: boolean } = {}) {
  const requested: string[] = [];
  const written: Uint8Array[] = [];
  const counted: number[] = [];
  const files: EngineFilesPort = {
    size: async () => options.held?.byteLength,
    verify: async () => [],
    put: async () => undefined,
    write: async (_file, bytes) => {
      if (options.writeFails === true) throw new Error('disk full');
      written.push(bytes);
    },
    remove: async () => undefined,
    freeBytes: async () => undefined,
  };
  const http = {
    request: async (url: string) => {
      requested.push(url);
      return new Response(Buffer.from(wheel));
    },
  };
  return { files, http, requested, written, counted };
}

describe("Google's library, installed on its own", () => {
  test('a library already saved at its pinned size is kept: nothing is requested, and the bar counts it', async () => {
    const wheel = zip([{ name: ENTRY, bytes: LIB }]);
    const { files, http, requested, written, counted } = rig(wheel, { held: LIB });
    await installLibrary(http, files, bytes => void counted.push(bytes), libraryOf(wheel));
    expect(requested).toEqual([]);
    expect(written).toEqual([]);
    expect(counted).toEqual([LIB.byteLength]);
  });

  test('the pinned wheel is fetched once and only the one pinned library is kept', async () => {
    const wheel = zip([
      { name: 'mediapipe/__init__.py', bytes: body('# python') },
      { name: ENTRY, bytes: LIB, deflate: true },
    ]);
    const { files, http, requested, written } = rig(wheel);
    await installLibrary(http, files, () => undefined, libraryOf(wheel));
    expect(requested).toEqual(['https://files.pythonhosted.org/x/mediapipe.whl']);
    expect(written).toEqual([LIB]);
  });

  test('a wheel with the pinned hash that is not a readable zip is thrown away like a wrong library, nothing is kept', async () => {
    const wheel = body('not a zip, though its hash is the pinned one');
    const { files, http, written } = rig(wheel);
    const error = await installLibrary(http, files, () => undefined, libraryOf(wheel)).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(VoiceEngineError);
    expect((error as VoiceEngineError).code).toBe('hash_mismatch');
    expect(written).toEqual([]);
  });

  test('a disk that cannot keep the library says so, in words', async () => {
    const wheel = zip([{ name: ENTRY, bytes: LIB }]);
    const { files, http } = rig(wheel, { writeFails: true });
    const error = await installLibrary(http, files, () => undefined, libraryOf(wheel)).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(VoiceEngineError);
    expect((error as VoiceEngineError).code).toBe('write_failed');
    expect((error as VoiceEngineError).message).toContain('could not be saved');
  });
});
