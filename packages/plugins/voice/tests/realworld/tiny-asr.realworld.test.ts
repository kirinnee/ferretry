// Realworld: downloads TinyASR's real models (35 MB a language pack) and runs our own build of its library in the real voice host.
import type { SpeechThread } from '../../daemon/lib/engine/ports.ts';
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readTinyLibrary } from '../../daemon/adapters/tiny-library.ts';
import { SpeechEngine } from '../../daemon/lib/engine/engine.ts';
import { tinyLibraryFile, tinyTargetFor } from '../../daemon/lib/tiny/catalog.ts';
import { DiskFiles, liveHosts, nativeFor, nativeHost } from './disk-files.ts';

/**
 * TINYASR FROM INSTALL TO WORDS, nothing standing in: the maker's page, the pins, the library out of this checkout, a real voice host. What it prints
 * is the memory `lib/room/room-keeper.ts` asks for (the host's own highest, as the kernel counts it).
 *
 * It downloads about 80 MB, so it runs only when asked: FY_TINY_REAL=1 (FY_TINY_DIR names a folder that is kept between runs).
 */
const ASKED = process.env.FY_TINY_REAL === '1';
const CLIP = join(import.meta.dir, 'dev/speed-bench/clip-5s.wav');

async function clip(): Promise<Float32Array> {
  const wav = Buffer.from(await readFile(CLIP));
  const at = wav.indexOf('data') + 8;
  return Float32Array.from({ length: (wav.length - at) >> 1 }, (_, i) => wav.readInt16LE(at + i * 2) / 32768);
}
async function hostMb(): Promise<{ now: number; highest: number; threads: number }> {
  const [pid] = liveHosts();
  const status = pid === undefined ? '' : await readFile(`/proc/${pid}/status`, 'utf8').catch(() => '');
  const read = (key: string): number => Number(new RegExp(`${key}:\\s+(\\d+)`, 'u').exec(status)?.[1] ?? 0);
  return { now: Math.round(read('VmRSS') / 1024), highest: Math.round(read('VmHWM') / 1024), threads: read('Threads') };
}

describe.skipIf(!ASKED)('TinyASR, with its real files', () => {
  test('is installed, hears two languages in one program, comes back after a crash and leaves nothing behind', async () => {
    const dir = process.env.FY_TINY_DIR ?? mkdtempSync(join(tmpdir(), 'fy-tiny-real-'));
    const target = tinyTargetFor(process.platform, process.arch);
    if (target === undefined) throw new Error('no TinyASR library is built for this machine');
    const asked: string[] = [];
    const engine = new SpeechEngine({
      http: { request: async (url, init) => (void asked.push(url), await fetch(url, init as RequestInit)) },
      files: new DiskFiles(dir),
      clock: { after: () => () => undefined },
      machine: () => 'this box',
      start: () => nativeHost('speech') as SpeechThread,
      log: { info: (m, f) => console.log(m, f ?? ''), warn: (m, f) => console.log(m, f ?? '') },
      native: nativeFor('native'),
      tiny: { library: tinyLibraryFile(target), read: readTinyLibrary, byDefault: true, threads: () => 2 },
    });
    try {
      await engine.install('en');
      await engine.settled();
      const ready = await engine.view('en');
      expect(ready).toMatchObject({ state: 'ready', runtime: { kind: 'tiny' } });
      console.log('installed', { files: asked.length, mb: Math.round(ready.sizeBytes / 1e6), test: ready.selfTest });

      const samples = await clip();
      const first = await engine.transcribe(samples, 'en');
      expect(first.text.toLowerCase()).toContain('fix');
      console.log('heard', first.text, { ms: Math.round(first.decodeMs) }, await hostMb());

      // Turns as a call makes them: 200 ms at a time, words while it is spoken, then the whole.
      for (let turn = 0; turn < 60; turn += 1) {
        const open = await engine.openTurn('en');
        for (let at = 0; at < samples.length; at += 3200) await open.push(samples.slice(at, at + 3200));
        await open.finish();
      }
      console.log('after 60 turns (5 minutes of talk)', await hostMb());

      await engine.install('de');
      await engine.settled();
      await engine.transcribe(samples, 'en');
      await engine.transcribe(samples, 'de');
      console.log('two packs', await hostMb());

      const [pid] = liveHosts();
      process.kill(pid as number, 'SIGSEGV');
      await engine.transcribe(samples, 'en').catch(error => console.log('the crash is told:', String(error)));
      expect((await engine.transcribe(samples, 'en')).text).toBe(first.text);
    } finally {
      await engine.unload();
    }
    await Bun.sleep(500);
    expect(liveHosts()).toEqual([]);
  }, 600_000);
});
