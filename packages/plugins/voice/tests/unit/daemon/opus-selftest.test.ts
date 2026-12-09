import { describe, expect, test } from 'bun:test';
import opusFactory from 'opusscript/build/opusscript_native_wasm.js';
import wasmPath from 'opusscript/build/opusscript_native_wasm.wasm' with { type: 'file' };
import type { OpusNative } from '../../../contract/index.ts';
import { opusSelftest } from '../../../daemon/lib/host/opus-selftest.ts';
import { readEmbeddedPinned } from '../../../daemon/worker/pinned.ts';

const load = async (): Promise<OpusNative> =>
  (opusFactory as (options: { wasmBinary: Uint8Array }) => OpusNative)({
    wasmBinary: new Uint8Array(await Bun.file(wasmPath).arrayBuffer()),
  });

describe('the Opus self-test behind `fyd --check` (M: real libopus WebAssembly)', () => {
  test('passes on the real module: one tone frame becomes a packet and the packet a whole frame', async () => {
    opusSelftest(await load());
  });

  test('fails with a sentence when the module gives a packet of the wrong size', async () => {
    const native = await load();
    const broken = new Proxy(native, {
      get: (target, key) =>
        key === 'OpusScriptHandler'
          ? class {
              _encoder_ctl = (): number => 0;
              _encode = (): number => 80;
              _decode = (): number => 12;
            }
          : Reflect.get(target, key),
    });
    expect(() => opusSelftest(broken)).toThrow('the Opus encoder gave a packet of the wrong size');
  });

  test('fails with a sentence when the module decodes a packet into a frame of the wrong size', async () => {
    const native = await load();
    const broken = new Proxy(native, {
      get: (target, key) =>
        key === 'OpusScriptHandler'
          ? class {
              _encoder_ctl = (): number => 0;
              _encode = (): number => 160;
              _decode = (): number => 12;
            }
          : Reflect.get(target, key),
    });
    expect(() => opusSelftest(broken)).toThrow('the Opus decoder gave a frame of the wrong size');
  });
});

describe('readEmbeddedPinned', () => {
  const pin = { bytes: 317_635, sha256: 'e24b269dbfde9f357de19f5b4f6458010be356d7122b0bb8bfe439504a6d5c33' } as const;

  test('reads the embedded wasm when size and SHA-256 are the pinned ones', async () => {
    expect((await readEmbeddedPinned({ path: wasmPath, ...pin })).length).toBe(pin.bytes);
  });

  test('refuses a file that is not the pinned one', async () => {
    await expect(readEmbeddedPinned({ path: wasmPath, ...pin, sha256: '0'.repeat(64) })).rejects.toThrow(
      'an embedded file is not the pinned one',
    );
  });
});
