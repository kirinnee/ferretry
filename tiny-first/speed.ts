/** First look: load, memory, speed of one clip, one program per line. argv: kind threads */
import { open, pcmOf } from './tiny.ts';
const [kind = '', threads = '1'] = process.argv.slice(2), M = process.env.TINY_MODELS ?? ''; const rss = () => Math.round(process.memoryUsage.rss() / 1e6), base = rss();
const vad = new Uint8Array(await Bun.file(`${M}/silero_vad.onnx`).arrayBuffer()); let asr: Uint8Array | undefined = new Uint8Array(await Bun.file(`${M}/en-ru-uk.tzf`).arrayBuffer());
const tiny = await open(kind); const t0 = performance.now(); const no = tiny.load(asr, vad); if (no !== undefined) throw new Error(no); const loadMs = performance.now() - t0; asr = undefined; Bun.gc(true); tiny.threads(Number(threads));
const pcm = await pcmOf(process.env.TINY_CLIP ?? ''), s = pcm.length / 16_000; const timed = <T>(f: () => T): [T, number, number] => { const c = process.cpuUsage(), t = performance.now(); const v = f(); const d = process.cpuUsage(c); return [v, performance.now() - t, (d.user + d.system) / 1000]; };
tiny.whole(pcm, 'en'); const [text, ms, cpu] = timed(() => tiny.whole(pcm, 'en')); const [live, liveMs, liveCpu] = timed(() => tiny.live(pcm, 'en'));
console.log(`SPEED|${process.arch} ${kind} threads ${threads}|load ${loadMs.toFixed(0)} ms|program before ${base} MB, now ${rss()} MB${'memory' in tiny ? `, wasm heap ${Math.round((tiny as unknown as { memory(): number }).memory() / 1e6)} MB` : ''}|whole ${s.toFixed(1)} s in ${ms.toFixed(0)} ms, cpu ${cpu.toFixed(0)}|live ${liveMs.toFixed(0)} ms, cpu ${liveCpu.toFixed(0)}|langs ${tiny.langs().join(' ')}|"${text}"|"${live.text}"|eou ${live.eou.join(' ')}`);
process.exit(0);
