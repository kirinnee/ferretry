import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { VoiceEngineError } from '../../../contract/index.ts';
import type { EngineFile } from '../../../daemon/lib/engine/catalog.ts';
import type { EngineFilesPort } from '../../../daemon/lib/engine/ports.ts';
import type { GoogleLibrary } from '../../../daemon/lib/google/catalog.ts';
import { installLibrary } from '../../../daemon/lib/google/install.ts';
import { putHeld } from '../../support/daemon/engine-files.ts';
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
  const kept = new Map<string, Uint8Array>();
  const counted: number[] = [];
  const files: EngineFilesPort = {
    size: async () => options.held?.byteLength,
    verify: async () => [],
    put: async (file: EngineFile, chunks) => {
      if (options.writeFails === true)
        throw new VoiceEngineError('write_failed', `${file.label} could not be saved on this machine.`);
      await putHeld(kept, file, chunks);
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
  return { files, http, requested, kept, counted };
}

describe("Google's library, installed on its own", () => {
  test('a library already saved at its pinned size is kept: nothing is requested, and the bar counts it', async () => {
    const wheel = zip([{ name: ENTRY, bytes: LIB }]);
    const { files, http, requested, kept, counted } = rig(wheel, { held: LIB });
    await installLibrary(http, files, bytes => void counted.push(bytes), libraryOf(wheel));
    expect(requested).toEqual([]);
    expect(kept.size).toBe(0);
    expect(counted).toEqual([LIB.byteLength]);
  });

  test('the pinned wheel is fetched once and only the one pinned library is kept', async () => {
    const wheel = zip([
      { name: 'mediapipe/__init__.py', bytes: body('# python') },
      { name: ENTRY, bytes: LIB, deflate: true },
    ]);
    const { files, http, requested, kept, counted } = rig(wheel);
    await installLibrary(http, files, bytes => void counted.push(bytes), libraryOf(wheel));
    expect(requested).toEqual(['https://files.pythonhosted.org/x/mediapipe.whl']);
    expect([...kept]).toEqual([['libmediapipe', LIB]]);
    // The bar: the wheel as it came, then what the library is bigger than its wheel (here nothing).
    expect(counted.reduce((sum, bytes) => sum + bytes, 0)).toBe(wheel.byteLength);
  });

  test('is asked first whether there is memory to save it, for the voice program saves it: a refusal fetches nothing', async () => {
    const wheel = zip([{ name: ENTRY, bytes: LIB }]);
    const { files, http, requested, kept } = rig(wheel);
    const full = Object.assign(files, {
      mayFetch: async () => {
        throw new VoiceEngineError('no_memory', 'Memory is short.');
      },
    });
    const refused = installLibrary(http, full, () => undefined, libraryOf(wheel));
    await expect(refused).rejects.toMatchObject({ code: 'no_memory', message: 'Memory is short.' });
    expect([requested, [...kept]]).toEqual([[], []]);
  });

  test('the right library in a wheel that is not the pinned one, or that ends too early, is thrown away: both sums count', async () => {
    const wheel = zip([
      { name: ENTRY, bytes: LIB, deflate: true },
      { name: 'mediapipe/behind.txt', bytes: body('behind the library') },
    ]);
    const other = wheel.slice();
    other[other.byteLength - 1] = 1;
    for (const wrong of [other, wheel.slice(0, -1)]) {
      const { files, http, kept } = rig(wrong);
      await expect(installLibrary(http, files, () => undefined, libraryOf(wheel))).rejects.toMatchObject({
        code: 'hash_mismatch',
      });
      expect(kept.size).toBe(0);
    }
  });

  test('a Cancel while the wheel arrives is a Cancel, and nothing is kept', async () => {
    const wheel = zip([{ name: ENTRY, bytes: LIB, deflate: true }]);
    const { files, kept } = rig(wheel);
    const abort = new AbortController();
    const http = {
      request: async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(wheel.slice(0, 70)); // and then the server is silent
            },
          }),
        ),
    };
    const installing = installLibrary(http, files, () => abort.abort(), libraryOf(wheel), abort.signal);
    await expect(installing).rejects.toMatchObject({ code: 'cancelled' });
    expect(kept.size).toBe(0);
  });

  test('a wheel with the pinned hash that is not a readable zip is thrown away like a wrong library, nothing is kept', async () => {
    const wheel = body('not a zip, though its hash is the pinned one');
    const { files, http, kept } = rig(wheel);
    const error = await installLibrary(http, files, () => undefined, libraryOf(wheel)).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(VoiceEngineError);
    expect((error as VoiceEngineError).code).toBe('hash_mismatch');
    expect(kept.size).toBe(0);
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
