/** THROWAWAY: the first word after an Unmute, in real Chrome through the shipped microphone, then the machine's real stream and speech engine. */
import { expect, setDefaultTimeout, test } from 'bun:test';
import { chromium } from 'playwright-core';
import { decodeDownlinkUnit, encodeUplinkUnit } from '../../contract/index.ts';
import { VoiceStream } from '../../daemon/lib/stream/session.ts';
import { realCodecs } from '../support/daemon/stream-codec.ts';
import { startReplyOnly, startSpeechOnly } from './voice-accuracy/engines.ts';
setDefaultTimeout(1_800_000);
const ALL = [
  { text: 'Yes.', delays: [200, 500], tries: 3 },
  { text: 'Yes, run the tests.', delays: [0, 100, 200, 500], tries: 5 },
];
const CASES = process.env.FIRST_PART === 'yes' ? ALL.slice(0, 1) : ALL.slice(1);
const SHUFFLE = Number(process.env.FIRST_SEED ?? '7');
const say = (line: string): void => console.log(`FIRST|${line}`);
const clock = {
  nowMs: () => performance.now(),
  every: (ms: number, fn: () => void) => { const t = setInterval(fn, ms); return () => clearInterval(t); },
  after: (ms: number, fn: () => void) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); },
};
const plain = (text: string): string => text.toLowerCase().replace(/\(voice mode on\)|\(voice\)/gu, '').replace(/[^a-z ]/gu, '').replace(/\s+/gu, ' ').trim();

test('the first word after an Unmute', async () => {
  // The clip: the product's own synthetic voice, cut to begin exactly with its first sound.
  const reply = await startReplyOnly();
  const clips: { text: string; delays: number[]; tries: number; b64: string; ms: number }[] = [];
  for (const { text, delays, tries } of CASES) {
  const spoken = (await reply.speak(text)).samples;
  const top = spoken.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const first = spoken.findIndex(v => Math.abs(v) > top * 0.02);
  const pcm = Int16Array.from(spoken.slice(first), v => Math.max(-32768, Math.min(32767, Math.round(v * 32767))));
  say(`clip: "${text}", ${(pcm.length / 16).toFixed(0)} ms, ${(first / 16).toFixed(0)} ms of silence cut from its start, loudest ${top.toFixed(2)}`);
  clips.push({ text, delays, tries, ms: pcm.length / 16, b64: Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString('base64') });
  }
  await reply.unload();

  const runs: { text: string; build: string; delay: number; n: number; units: { packet: string; after: number }[] }[] = [];
  const executablePath = Bun.which('google-chrome') ?? Bun.which('chromium') ?? undefined;
  for (const build of ['old', 'new']) {
    const path = `${import.meta.dir}/../../app/lib/stream/${build === 'old' ? 'mic-source-old.ts' : 'mic-source.ts'}`;
    const entry = `${import.meta.dir}/zz-first-page-${build}.ts`;
    await Bun.write(entry, (await Bun.file(`${import.meta.dir}/zz-first-page.ts`).text()).replace('@@MIC@@', path));
    const built = await Bun.build({ entrypoints: [entry], target: 'browser', format: 'esm', define: { 'import.meta.env.DEV': 'false' } });
    if (!built.success) throw new Error(built.logs.join('\n'));
    const js = await (built.outputs[0] as Blob).text();
    using server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: r => new URL(r.url).pathname === '/p.js' ? new Response(js, { headers: { 'content-type': 'text/javascript' } }) : new Response('<!doctype html><body></body><script type=module src=/p.js></script>', { headers: { 'content-type': 'text/html' } }) });
    for (const { text, delays, tries, b64, ms } of clips) {
    const browser = await chromium.launch({ ...(executablePath === undefined ? {} : { executablePath }), headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
    try {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${server.port}/`);
      await page.waitForFunction(() => (globalThis as any).__first !== undefined);
      await page.evaluate(clip => (globalThis as any).__first.start(clip), b64);
      for (let n = 0; n < tries; n += 1)
        for (const delay of delays) {
          await page.evaluate(d => (globalThis as any).__first.set(d), delay);
          await Bun.sleep(3_000 + Math.random() * 130);
          await page.mouse.click(100, 100);
          await Bun.sleep(delay + ms + 700);
          const got = await page.evaluate(() => (globalThis as any).__first.take());
          expect(got.error).toBe('');
          runs.push({ text, build, delay, n, units: got.units });
          await page.mouse.click(100, 100);
        }
    } finally { await browser.close(); }
    }
  }
  say(`${runs.length} takes, units each ${Math.min(...runs.map(r => r.units.length))} to ${Math.max(...runs.map(r => r.units.length))}`);
  // Both builds mixed, so that the engine's own warming up falls on neither.
  let seed = SHUFFLE;
  const mixed = runs.map(run => ({ run, key: (seed = (seed * 48271) % 2147483647) })).sort((a, b) => a.key - b.key).map(x => x.run);

  const engine = await startSpeechOnly();
  const table = new Map<string, string[]>();
  try {
    for (const run of mixed) {
      const sent: string[] = [];
      let nonce: string | undefined;
      let last = '';
      const stream = new VoiceStream({
        engine, clock: clock as never, codecs: realCodecs(),
        downstream: { send: frame => { const s = decodeDownlinkUnit('clean', frame as Uint8Array).snapshot; nonce = s.nonce; last = s.last?.outcome ?? s.error?.code ?? last; return (frame as Uint8Array).byteLength; }, close: () => undefined, bufferedBytes: () => 0 },
        streamId: 'first',
        nonce: () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join(''),
        send: async (_f, message) => { sent.push(message); return { ok: true }; },
        mayChat: () => true, resolveFerret: async r => r, recordSent: () => undefined, claimFerret: () => () => undefined, onEnd: () => undefined,
        log: { info: () => undefined },
      });
      await stream.open();
      stream.fromClient(JSON.stringify({ t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'chat', ferretId: 'first-ferret', session: 'vm-first' }));
      const quiet = run.units[0]?.packet as string;
      const packets = [...run.units.map(u => u.packet), ...Array.from({ length: 60 }, () => quiet)];
      const begun = performance.now();
      for (const [i, packet] of packets.entries()) {
        stream.fromClient(encodeUplinkUnit('clean', { packet: Uint8Array.from(Buffer.from(packet, 'base64')), control: 'none', echo: nonce }));
        await Bun.sleep(Math.max(0, begun + (i + 1) * 40 - performance.now()));
      }
      for (let i = 0; i < 40 && sent.length === 0; i += 1) await Bun.sleep(100);
      stream.fromClient(encodeUplinkUnit('clean', { packet: new Uint8Array(0), control: 'end', echo: nonce }));
      await Bun.sleep(100);
      const words = sent.map(plain).join(' / ') || `(nothing sent; ${last})`;
      const key = `${run.text}|${run.build}|${run.delay}`;
      table.set(key, [...(table.get(key) ?? []), words]);
      say(`try|${run.text}|${run.build}|${run.delay} ms|${run.n}|${words}`);
    }
  } finally { await engine.unload(); }
  for (const { text, delays } of CASES) for (const delay of delays) for (const build of ['old', 'new']) {
    const got = table.get(`${text}|${build}|${delay}`) ?? [];
    say(`ROW|"${text}" said ${delay} ms after the press|${build}|whole ${got.filter(w => w === plain(text)).length} of ${got.length}|begins with "yes" ${got.filter(w => w.startsWith('yes')).length}|heard: ${[...new Set(got)].join(' ; ')}`);
  }
});
