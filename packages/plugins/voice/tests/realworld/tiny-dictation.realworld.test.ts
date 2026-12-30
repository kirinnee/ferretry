// Realworld: TinyASR as a CHOICE for dictation, in a real Chrome, under the BUILT app's real policy, with the real model files.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

/**
 * The walk of the choice, end to end, on the shipped objects (the registry of on-device voices and the settings store; the page
 * half is `dev/harness/tiny-dictation-page.ts`):
 *   1. a fresh device has chosen nothing, and Settings lists ONE TinyASR card, the pack of the page's language (English);
 *   2. choose TinyASR, press Install: the real files come from Hugging Face, the test at the install's end passes, the card reads
 *      installed (the size it asked for is printed);
 *   3. a recorded sentence is the microphone: the words come out (the words are printed, with how many of the sentence's came);
 *   4. the language moved to German: the pack of it is listed, not installed, with its size; the microphone pressed while English
 *      is chosen is refused AT ONCE with the sentence, before any recording (the page never asked for the microphone); one press
 *      back to Parakeet 110M;
 *   5. TinyASR chosen again, the page opened again: the choice and the install are still there;
 *   6. the same with every network request but the page's own refused: an installed model works without it, and nothing asked for
 *      Hugging Face.
 * Needs: FY_VOICE_APP_DIST (the built app: `bunx vite build --outDir <dir>` in packages/app) and a network that reaches Hugging
 * Face; CHROME_PATH names the browser. Without them the test says so and skips.
 */
const DIST = process.env.FY_VOICE_APP_DIST;
const here = dirname(fileURLToPath(import.meta.url));
const CLIP = join(here, 'dev/speed-bench/clip-5s.wav');
const HEADERS_FILE = resolve(here, '../../../../app/public/_headers');
const SENTENCE = 'please fix the login redirect and run the tests again';
const words = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/[^a-z ]/gu, '')
    .split(/\s+/u)
    .filter(Boolean);
/** How many of the sentence's words came out, each counted once. */
const came = (heard: string): number => {
  const left = words(heard);
  let count = 0;
  for (const word of words(SENTENCE)) {
    const at = left.indexOf(word);
    if (at >= 0) {
      count += 1;
      left.splice(at, 1);
    }
  }
  return count;
};

const appHeaders = (): Record<string, string> => {
  const lines = readFileSync(HEADERS_FILE, 'utf8').split('\n');
  const headers: Record<string, string> = {};
  for (const line of lines.slice(lines.indexOf('/*') + 1)) {
    if (!line.startsWith('  ')) break;
    const colon = line.indexOf(':');
    headers[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }
  return headers;
};

interface Snapshot {
  readonly phase: string;
  readonly totalBytes: number;
  readonly downloadedBytes: number;
  readonly error: string;
}
interface State {
  readonly engine: string | null;
  readonly language: string | null;
  readonly heardIn: string | null;
  readonly cards: string[];
  readonly snapshots: Record<string, Snapshot>;
}

describe.skipIf(DIST === undefined)('TinyASR as a choice for dictation, in a real Chrome', () => {
  test('choose, install, dictate, change language, go back, reload, and work with the network refused', async () => {
    const dist = DIST as string;
    const built = [...new Bun.Glob('assets/*').scanSync({ cwd: dist })];
    const named = (prefix: string, suffix: string): string => {
      const file = built.find(name => name.startsWith(`assets/${prefix}`) && name.endsWith(suffix));
      if (file === undefined) throw new Error(`no ${prefix}*${suffix} in ${dist}/assets`);
      return `/${file}`;
    };
    const assets = { workerUrl: named('tiny-worker-', '.js'), runtimeUrl: named('tinyasr-', '.wasm') };
    const bundle = await Bun.build({
      entrypoints: [join(here, 'dev/harness/tiny-dictation-page.ts')],
      target: 'browser',
    });
    const [script] = bundle.outputs;
    if (!bundle.success || script === undefined) throw new Error(bundle.logs.join('\n'));
    const scriptText = await script.text();
    const headers = appHeaders();
    const types: Record<string, string> = { js: 'text/javascript', wasm: 'application/wasm', html: 'text/html' };
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname;
        const respond = (body: BodyInit, type: string): Response =>
          new Response(body, { headers: { ...headers, 'content-type': type } });
        if (path === '/')
          return respond(
            `<!doctype html><meta charset="utf-8"><script type="application/json" id="assets">${JSON.stringify(assets)}</script><script type="module" src="/__page.js"></script>`,
            'text/html',
          );
        if (path === '/__page.js') return respond(scriptText, types.js as string);
        if (path.startsWith('/assets/'))
          return respond(Bun.file(join(dist, path)), types[path.split('.').pop() ?? ''] ?? 'application/octet-stream');
        return new Response('not found', { status: 404 });
      },
    });
    const profile = await mkdtemp(join(tmpdir(), 'fy-tiny-dictation-'));
    const context = await chromium.launchPersistentContext(profile, {
      executablePath: process.env.CHROME_PATH ?? 'google-chrome',
      headless: true,
      locale: 'en-US',
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        `--use-file-for-fake-audio-capture=${CLIP}%noloop`,
        ...(process.env.CHROME_ARGS ?? '').split(' ').filter(word => word !== ''),
      ],
    });
    const origin = `http://127.0.0.1:${server.port}`;
    const refused: string[] = [];
    try {
      const tab = context.pages()[0] ?? (await context.newPage());
      tab.on('crash', () => console.log('[page crashed]'));
      tab.on('pageerror', error => console.log(`[page error] ${error.message}`));
      const open = async (): Promise<void> => {
        await tab.goto(`${origin}/`);
        await tab.waitForFunction(() => (globalThis as { __api?: unknown }).__api !== undefined);
      };
      const call = <T>(method: string, ...args: unknown[]): Promise<T> =>
        tab.evaluate(
          ([name, parameters]) =>
            (globalThis as unknown as { __api: Record<string, (...a: unknown[]) => unknown> }).__api[name as string]!(
              ...(parameters as unknown[]),
            ),
          [method, args] as const,
        ) as Promise<T>;
      const PACK = 'tinyasr-en-ru-uk';

      // 1. a fresh device
      await open();
      const fresh = await call<State>('state');
      console.log('fresh →', JSON.stringify({ engine: fresh.engine, heardIn: fresh.heardIn, cards: fresh.cards }));
      expect(fresh.engine).toBeNull();
      expect(fresh.cards.filter(id => id.startsWith('tinyasr-'))).toEqual([PACK]);
      expect(fresh.snapshots[PACK]?.phase).toBe('absent');

      // 2. choose, install with the real files, the test at the end
      await call('choose', PACK);
      const began = Date.now();
      const installed = await call<Snapshot>('install', PACK);
      console.log(
        'install →',
        installed.phase,
        `${Math.round((Date.now() - began) / 1000)} s`,
        installed.totalBytes,
        installed.error,
      );
      expect(installed.error).toBe('');
      expect(installed.phase).toBe('installed');
      expect((await call<State>('state')).engine).toBe(PACK);

      // 3. a recorded sentence as the microphone
      const heard = await call<{ text: string; failure: string; afterStopMs: number }>('dictate', PACK, 5_000);
      console.log('dictation →', JSON.stringify(heard), `${came(heard.text)} of ${words(SENTENCE).length} words`);
      expect(heard.failure).toBe('');
      expect(came(heard.text)).toBeGreaterThanOrEqual(6);

      // 4. German: its pack is listed with its size and not installed; one press back to Parakeet 110M
      await call('setLanguage', 'de');
      const german = await call<State>('state');
      expect(german.heardIn).toBe('de');
      expect(german.cards).toContain('tinyasr-fr-de');
      expect(german.cards).toContain(PACK);
      expect(german.snapshots['tinyasr-fr-de']?.phase).toBe('absent');
      console.log('German pack asked for, size →', german.snapshots['tinyasr-fr-de']?.totalBytes);
      expect(german.snapshots['tinyasr-fr-de']?.totalBytes ?? 0).toBeGreaterThan(30_000_000);
      // English is chosen and installed, the language is German, the microphone is pressed: nobody speaks first and is refused.
      await call('choose', PACK);
      const refusedAtOnce = await call<{ refused: string; microphoneAsks: number }>('pressMicrophone', PACK);
      console.log('microphone pressed with German →', JSON.stringify(refusedAtOnce));
      expect(refusedAtOnce.microphoneAsks).toBe(0);
      expect(refusedAtOnce.refused).toContain('not German');
      expect(refusedAtOnce.refused).toContain('Install the one for German');
      await call('choose', 'parakeet-tdt-110m');
      expect((await call<State>('state')).engine).toBe('parakeet-tdt-110m');
      await call('setLanguage', null);

      // 5. the choice and the install survive a new page
      await call('choose', PACK);
      await open();
      const again = await call<State>('state');
      expect(again.engine).toBe(PACK);
      expect(again.snapshots[PACK]?.phase).toBe('installed');

      // 6. every request but the page's own is refused: an installed model works without the network
      await context.route('**/*', async route => {
        if (new URL(route.request().url()).origin === origin) await route.continue();
        else {
          refused.push(route.request().url());
          await route.abort();
        }
      });
      await open();
      const offline = await call<State>('state');
      expect(offline.snapshots[PACK]?.phase).toBe('installed');
      const quiet = await call<{ text: string; failure: string; afterStopMs: number }>('dictate', PACK, 5_000);
      console.log(
        'dictation with the network refused →',
        JSON.stringify(quiet),
        `${came(quiet.text)} of ${words(SENTENCE).length}`,
      );
      expect(quiet.failure).toBe('');
      expect(came(quiet.text)).toBeGreaterThanOrEqual(6);
      console.log('requests refused while offline →', refused);
      expect(refused.filter(url => url.includes('huggingface.co'))).toEqual([]);

      const violations = await tab.evaluate(() => (globalThis as { __violations?: string[] }).__violations ?? []);
      console.log('policy violations →', violations);
      expect(violations.filter(violation => !violation.endsWith('/__page.js'))).toEqual([]);
    } finally {
      await context.close().catch(() => undefined);
      server.stop(true);
      await rm(profile, { recursive: true, force: true });
    }
  }, 1_200_000);
});
