import { describe, expect, test } from 'bun:test';
import { probeLibrary } from '../../../daemon/worker/google-ffi.ts';

/**
 * Google's library registers a clean-up function for every thread that touches it. Closing the library unmaps that function, and the end of
 * the thread then jumps into memory that is gone: the voice process died (SIGSEGV, 6 of 6) right after every good test of the library.
 */
describe("the test of Google's library", () => {
  test('opens the library with the calls the engine makes, and leaves it loaded: closing it would crash the process when the thread ends', () => {
    const seen: string[] = [];
    probeLibrary('/models/libmediapipe', (path, symbols) => {
      seen.push(`open ${path}`, ...Object.keys(symbols).filter(name => name === 'MpAudioTranscriberCreate'));
      return { close: () => void seen.push('close') };
    });
    expect(seen).toEqual(['open /models/libmediapipe', 'MpAudioTranscriberCreate']);
  });

  test("says the loader's own words when the library will not load", () => {
    const refuse = (): never => {
      throw new Error('libEGL.so.1: cannot open shared object file');
    };
    expect(() => probeLibrary('/models/libmediapipe', refuse)).toThrow('libEGL.so.1');
  });
});
