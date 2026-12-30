/** One model file, cut or changed in one place, given to the library in a program of its own. argv: kind file(asr|vad) how arg */
import { open, pcmOf } from './tiny.ts';
const [kind = '', which = '', how = '', arg = '0'] = process.argv.slice(2); const M = process.env.TINY_MODELS ?? '';
let asr = new Uint8Array(await Bun.file(`${M}/en-ru-uk.tzf`).arrayBuffer()), vad = new Uint8Array(await Bun.file(`${M}/silero_vad.onnx`).arrayBuffer());
let seed = Number(arg) * 2654435761 + 1; const rnd = (n: number) => { seed = (Math.imul(seed ^ (seed >>> 15), 2246822519) + 0x9e3779b9) >>> 0; return seed % n; };
let b = which === 'asr' ? asr : vad;
if (how === 'cut') b = b.slice(0, Math.floor(b.length * Number(arg)));
if (how === 'cutbytes') b = b.slice(0, Number(arg) < 0 ? b.length + Number(arg) : Number(arg));
if (how === 'head') b[rnd(Math.min(20_000, b.length))] = rnd(256);
if (how === 'any') b[rnd(b.length)] ^= 1 + rnd(255);
if (how === 'big') b.set([255, 255, 255, 255 >> rnd(2)], rnd(Math.min(20_000, b.length - 4)));
if (how === 'many') for (let i = 0; i < 200; i += 1) b[rnd(b.length)] = rnd(256);
if (which === 'asr') asr = b; else vad = b;
const tiny = await open(kind); const refused = tiny.load(asr, vad);
if (how === 'none') { const all = await pcmOf(process.env.TINY_CLIP ?? ''), pcm = new Float32Array(48_000); pcm.set(all.subarray(0, 32_000)); console.log(tiny.whole(pcm, 'en')); process.exit(0); }
if (refused !== undefined) { console.log(`REFUSED ${refused}`); process.exit(0); }
const all = await pcmOf(process.env.TINY_CLIP ?? ''), pcm = new Float32Array(32_000 + 16_000); pcm.set(all.subarray(0, 32_000)); /* 2 s of the sentence, 1 s of silence */ const whole = tiny.whole(pcm, 'en'); const live = tiny.live(pcm, 'en').text; console.log(`TAKEN ${whole === process.env.TINY_WANT ? 'same words' : 'other words'} | ${whole.slice(0, 70)} | ${live.slice(0, 40)}`); process.exit(0);
