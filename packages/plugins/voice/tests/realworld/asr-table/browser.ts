/**
 * THE BROWSER HALF: a real Chrome, 390 wide, one thread, at full speed and slowed 4 times (the yardstick of docs/voice/dictation.md), each engine in a page of
 * its own: `bun browser.ts <setDir> <tinyDir> <tinyWasm> <outFile> [slow,...]`. Parakeet 110M is fetched from its pins and checked by hash.
 */
import { chromium } from 'playwright-core';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { SHERPA_MODELS, SHERPA_RUNTIME } from '../../../app/lib/stt/sherpa-models.ts';
import { readSet, type Clip } from './read.ts';

const [setDir, tinyDir, tinyWasm, outFile, slows = '1,4'] = process.argv.slice(2) as string[];
if (outFile === undefined && setDir !== '--build') throw new Error('usage: bun browser.ts <setDir> <tinyDir> <tinyWasm> <outFile> [slow,...]');
// As `app/vite-voice.ts` names it for the shipped page: the file beside the package's entry, in the pinned version.
const dist = dirname(Bun.resolveSync('@sherpaw/asr', import.meta.dir));
const runtimeFile = join(dist, 'prebuilt/asr.wasm');
const glue = join(dist, 'asr-B3QtWJoU.js');
console.log(`glue ${glue}, runtime ${runtimeFile}`);
const built = await Bun.build({
  entrypoints: [join(import.meta.dir, 'page.ts')],
  target: 'browser',
  plugins: [{ name: 'glue', setup: build => {
    build.onResolve({ filter: /^sherpa-glue$/ }, () => ({ path: glue }));
    // Its branch for Node is never walked in a page, but the builder refuses to see it.
    build.onLoad({ filter: /asr-B3QtWJoU\.js$/ }, async ({ path }) => {
      const text = await Bun.file(path).text(); const parts = text.split('await import("module")');
      if (parts.length !== 2) throw new Error('the glue is not as it was');
      return { contents: parts.join('{}'), loader: 'js' };
    });
  } }],
});
if (!built.success) throw new AggregateError(built.logs, 'the page did not build');
const script = await (built.outputs[0] as Blob).text();
if (setDir === '--build') { console.log(`the page builds, ${String(script.length)} characters`); process.exit(0); }

const sha = (data: Uint8Array): string => new Bun.CryptoHasher('sha256').update(data).digest('hex');
const parakeet = new Map<string, Uint8Array>();
const runtime = new Uint8Array(await readFile(runtimeFile));
if (sha(runtime) !== SHERPA_RUNTIME.file.sha256) throw new Error('the runtime is not the pin');
parakeet.set('runtime', runtime);
for (const file of (SHERPA_MODELS[0] as (typeof SHERPA_MODELS)[number]).files) {
  const data = new Uint8Array(await (await fetch(file.url)).arrayBuffer());
  if (sha(data) !== file.sha256) throw new Error(`${file.role} is not the pin`);
  parakeet.set(file.role, data);
}
const server = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  fetch: request => {
    const path = new URL(request.url).pathname;
    if (path === '/') return new Response('<!doctype html><meta name=viewport content="width=device-width"><script type=module src=/page.js></script>', { headers: { 'content-type': 'text/html' } });
    if (path === '/page.js') return new Response(script, { headers: { 'content-type': 'text/javascript' } });
    if (path.startsWith('/parakeet/')) return new Response((parakeet.get(path.slice(10)) ?? new Uint8Array()) as BodyInit);
    if (path === '/tiny/wasm') return new Response(Bun.file(tinyWasm as string));
    if (path === '/tiny/model') return new Response(Bun.file(join(tinyDir as string, 'en-ru-uk.tzf.gz')), { headers: { 'content-type': 'application/octet-stream' } });
    if (path === '/tiny/vad') return new Response(Bun.file(join(tinyDir as string, 'silero_vad.onnx.gz')), { headers: { 'content-type': 'application/octet-stream' } });
    if (/^\/sound\/[\w-]+\.wav$/u.test(path)) return new Response(Bun.file(join(setDir as string, path.slice(7))));
    return new Response('', { status: 404 });
  },
});
const all = await readSet(setDir as string);
const pick = (set: string, count: number): Clip[] => {
  const of = all.filter(clip => clip.set === set);
  return Array.from({ length: Math.min(count, of.length) }, (_, i) => of[Math.floor((i * of.length) / count)] as Clip);
};
const clips = [...pick('clean', 20), ...pick('commands', 8), ...pick('short', 6), ...pick('far', 4)];
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? 'google-chrome', args: ['--no-sandbox'], headless: true });
console.log(`Chrome ${browser.version()}`);
const top = async (): Promise<number> => {
  const session = await browser.newBrowserCDPSession();
  const { processInfo } = await session.send('SystemInfo.getProcessInfo');
  const sizes = await Promise.all(processInfo.filter(one => one.type === 'renderer').map(async one => Number(/VmHWM:\s+(\d+) kB/u.exec(await readFile(`/proc/${String(one.id)}/status`, 'utf8').catch(() => ''))?.[1] ?? 0) / 1024));
  await session.detach();
  return Math.max(0, ...sizes);
};
interface Got { readonly text: string; readonly ms: number; readonly memory: number; readonly slowestMs?: number; readonly pushMs?: number; readonly finishMs?: number }
const middle = (list: readonly number[], at = 0.5): number => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * at))] ?? 0;
const rows: unknown[] = [];
for (const slow of slows.split(',').map(Number))
  for (const which of ['parakeet', 'tiny4', 'tiny1']) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    page.setDefaultTimeout(600_000);
    page.on('pageerror', error => console.log(`PAGE ${error.message}`));
    await page.goto(server.url.href);
    await page.waitForFunction(() => 'bench' in globalThis);
    const full = await page.evaluate(() => (globalThis as never as { bench: { work(): number } }).bench.work());
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: slow });
    const held = await page.evaluate(() => (globalThis as never as { bench: { work(): number } }).bench.work());
    const load = await page.evaluate(async name => await (globalThis as never as { bench: { load(n: string): Promise<{ ms: number; unpackMs: number }> } }).bench.load(name), which);
    const heard = async (id: string, live: boolean): Promise<Got> =>
      (await page.evaluate(async ([one, how]) => await (globalThis as never as { bench: { hear(i: string, l: boolean): Promise<unknown> } }).bench.hear(one as string, how as boolean), [id, live] as const)) as Got;
    const first = await heard((clips[0] as Clip).id, false);
    const whole: { clip: Clip; got: Got }[] = [];
    for (const clip of clips) whole.push({ clip, got: await heard(clip.id, false) });
    const live: { clip: Clip; got: Got }[] = [];
    if (which !== 'parakeet') for (const clip of clips.slice(0, slow > 1 ? 6 : 20)) live.push({ clip, got: await heard(clip.id, true) });
    const perSecond = whole.map(one => one.got.ms / 1000 / one.clip.seconds);
    const long = whole.filter(one => one.clip.seconds >= 4);
    const line = {
      which, slow, reallySlowed: held / full, loadMs: load.ms, unpackMs: load.unpackMs, firstMs: first.ms,
      afterStopMs: middle(whole.map(one => one.got.ms)), afterStopSlowMs: middle(whole.map(one => one.got.ms), 0.9),
      secondsFor10: 10 * middle((long.length > 0 ? long : whole).map(one => one.got.ms / 1000 / one.clip.seconds)), workPerSecond: middle(perSecond),
      livePushPerSecond: middle(live.map(one => (one.got.pushMs ?? 0) / 1000 / one.clip.seconds)), liveSlowestPieceMs: Math.max(0, ...live.map(one => one.got.slowestMs ?? 0)), liveFinishMs: middle(live.map(one => one.got.finishMs ?? 0)),
      wasmMiB: Math.max(...whole.map(one => one.got.memory)) / 1048576, pageTopMiB: await top(),
    };
    rows.push({ ...line, whole: whole.map(one => ({ id: one.clip.id, text: one.got.text, ms: one.got.ms })), live: live.map(one => ({ id: one.clip.id, ...one.got })) });
    console.log(`CHROME|${JSON.stringify(line, (_, v: unknown) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v))}`);
    await context.close();
    await writeFile(outFile, JSON.stringify(rows, null, 1));
  }
await writeFile(outFile, JSON.stringify(rows, null, 1));
await browser.close();
await server.stop(true);
process.exit(0);
