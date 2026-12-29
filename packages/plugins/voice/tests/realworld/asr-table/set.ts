/**
 * THE ONE SET OF RECORDINGS for comparing speech engines: `bun set.ts <outDir>` writes `<id>.wav` (16 kHz, mono) and `set.json`. The choice is fixed,
 * so everybody who runs it gets the same recordings. Needs `ffmpeg`, `curl`, `tar`. Nothing here is a recording of a person we know, and nothing is shipped.
 *
 *   clean        LibriSpeech test-clean, 5 of each of its 40 readers            CC BY 4.0
 *   fleurs       FLEURS English test, one of each sentence                      CC BY 4.0
 *   accents      EdAcc test, talk between two people, no mainstream US English  CC BY-SA 4.0
 *   far          AMI test, one microphone on the table (a real far room)        CC BY 4.0
 *   noisy, room  100 of `clean`: speech-shaped noise at 10 dB; a made-up room (0.6 s of echo, louder than the voice itself, noise at 20 dB)
 *   commands     our reply voice (made up) says names of files and commands     no person
 *   short        Speech Commands v0.02 test: yes, no, stop, go, off, up          CC BY 4.0
 *   nothing      silence, typing, knocks, breath, coughs, a vacuum cleaner (ESC-50, CC BY-NC 3.0, measured only), a cello (public domain)
 *   german, spanish   FLEURS test                                               CC BY 4.0
 *   mixed        an English and a German sentence of FLEURS, one after the other (put together here, two different people)
 */
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readPcm, wavOf } from '../voice-rig/clip.ts';
import { CONDITIONS } from '../voice-accuracy/engine-run.ts';
import { startReplyOnly } from '../voice-accuracy/engines.ts';
import type { Clip } from './read.ts';
import { COMMANDS } from './sentences.ts';

const out = process.argv[2];
if (out === undefined) throw new Error('usage: bun set.ts <outDir>');
const raw = `${out}-raw`;
await mkdir(out, { recursive: true });
await mkdir(raw, { recursive: true });
const clips: Clip[] = [];
const FLEURS = 'https://huggingface.co/datasets/google/fleurs/resolve/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data';
const FROM = {
  libri: 'LibriSpeech test-clean, openslr.org/12, CC BY 4.0',
  fleurs: 'FLEURS test, google/fleurs@70bb2e84b9, CC BY 4.0',
  edacc: 'EdAcc test, edinburghcstr/edacc@d9ae7bd344, CC BY-SA 4.0',
  ami: 'AMI test, single distant microphone, edinburghcstr/ami@46f28f2503, CC BY 4.0',
  commands: 'Speech Commands v0.02 test, CC BY 4.0',
  esc: 'ESC-50, CC BY-NC 3.0, measured only',
  cello: 'Bach BWV 1007 Prelude, Wikimedia Commons, public domain',
  own: 'made by this script',
  voice: 'the reply voice (Kokoro), no person',
};
async function sh(command: string): Promise<void> {
  const run = Bun.spawn(['bash', '-o', 'pipefail', '-c', command], { stdout: 'inherit', stderr: 'inherit' });
  if ((await run.exited) !== 0) throw new Error(`failed: ${command.slice(0, 200)}`);
}
const quoted = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;
/** Any sound file to our wav. */
const convert = async (from: string, id: string, cut = ''): Promise<void> =>
  sh(`ffmpeg -nostdin -v error -y ${cut} -i ${quoted(from)} -ac 1 -ar 16000 -c:a pcm_s16le -fflags +bitexact -flags:a +bitexact ${quoted(join(out as string, `${id}.wav`))}`);
const add = async (clip: Omit<Clip, 'seconds'>): Promise<void> => {
  const pcm = await readPcm(join(out as string, `${clip.id}.wav`));
  if (pcm.length < 1600) throw new Error(`${clip.id} is empty`);
  clips.push({ ...clip, seconds: pcm.length / 16_000 });
};
const save = async (pcm: Int16Array, clip: Omit<Clip, 'seconds'>): Promise<void> => {
  await writeFile(join(out as string, `${clip.id}.wav`), wavOf(pcm.length / 16_000, [{ at: 0, pcm }]));
  await add(clip);
};
const to16 = (audio: Float32Array): Int16Array => Int16Array.from(audio, s => Math.max(-32768, Math.min(32767, Math.round(s * 32767))));
const spread = <T>(all: readonly T[], count: number): T[] =>
  all.length <= count ? [...all] : Array.from({ length: count }, (_, i) => all[Math.floor((i * all.length) / count)] as T);
const wordCount = (text: string): number => text.trim().split(/\s+/u).length;
async function json(url: string): Promise<unknown> {
  for (let turn = 0; ; turn += 1) {
    const answer = await fetch(url);
    if (answer.ok) return await answer.json();
    if (turn === 7) throw new Error(`${String(answer.status)} ${url}`);
    await Bun.sleep(3000 * (turn + 1));
  }
}

// clean
await sh(`curl -sfL --retry 5 https://www.openslr.org/resources/12/test-clean.tar.gz | tar xz -C ${quoted(raw)}`);
const libri = join(raw, 'LibriSpeech/test-clean');
for (const reader of (await readdir(libri)).sort()) {
  const lines: { file: string; text: string }[] = [];
  for (const chapter of (await readdir(join(libri, reader))).sort())
    for (const line of (await readFile(join(libri, reader, chapter, `${reader}-${chapter}.trans.txt`), 'utf8')).trim().split('\n').sort()) {
      const [name, ...said] = line.split(' ');
      if (said.length >= 6 && said.length <= 45) lines.push({ file: join(libri, reader, chapter, `${name as string}.flac`), text: said.join(' ') });
    }
  for (const [n, one] of spread(lines, 5).entries()) {
    const id = `clean-${reader}-${String(n)}`;
    await convert(one.file, id);
    await add({ id, set: 'clean', lang: 'en', text: one.text, from: FROM.libri });
  }
}
console.log(`clean: ${String(clips.length)}`);

// FLEURS
const byLang: Record<string, Clip[]> = {};
for (const [place, lang, set, count] of [['en_us', 'en', 'fleurs', 150], ['de_de', 'de', 'german', 100], ['es_419', 'es', 'spanish', 100]] as const) {
  const dir = join(raw, place);
  await mkdir(dir, { recursive: true });
  await sh(`curl -sfL --retry 5 ${FLEURS}/${place}/audio/test.tar.gz | tar xz -C ${quoted(dir)}`);
  const rows = (await (await fetch(`${FLEURS}/${place}/test.tsv`)).text()).trim().split('\n').map(line => line.split('\t'));
  const once = new Map<string, { file: string; text: string }>();
  for (const row of rows.sort((a, b) => (a[1] as string).localeCompare(b[1] as string)))
    if (!once.has(row[0] as string)) once.set(row[0] as string, { file: join(dir, 'test', row[1] as string), text: row[2] as string });
  for (const [n, one] of spread([...once.values()], count).entries()) {
    const id = `${set}-${String(n)}`;
    await convert(one.file, id);
    await add({ id, set, lang, text: one.text, from: FROM.fleurs });
  }
  byLang[lang] = clips.filter(clip => clip.set === set);
  console.log(`${set}: ${String(byLang[lang]?.length)}`);
}

// accents, far
interface Row {
  readonly row: { readonly text: string; readonly accent?: string; readonly speaker?: string; readonly speaker_id?: string; readonly audio: readonly { readonly src: string }[] };
}
async function rows(name: string, config: string, total: number, pages: number, each: number, set: string, from: string, may: (row: Row['row']) => boolean): Promise<void> {
  let n = 0;
  for (let page = 0; page < pages; page += 1) {
    const offset = Math.floor((page * total) / pages);
    const got = (await json(`https://datasets-server.huggingface.co/rows?dataset=${name}&config=${config}&split=test&offset=${String(offset)}&length=60`)) as { rows: Row[] };
    for (const { row } of spread(got.rows.filter(one => may(one.row)), each)) {
      const id = `${set}-${String(n)}`;
      const file = join(raw, `${id}.src`);
      await sh(`curl -sfL --retry 5 ${quoted((row.audio[0] as { src: string }).src)} -o ${quoted(file)}`);
      await convert(file, id);
      await add({ id, set, lang: 'en', text: row.text, from: `${from}${row.accent === undefined ? '' : `; ${row.accent}`}` });
      n += 1;
    }
  }
  console.log(`${set}: ${String(n)}`);
}
const plain = (text: string): boolean => !/[<>[\]()*]/u.test(text) && wordCount(text) >= 6 && wordCount(text) <= 40;
await rows('edinburghcstr/edacc', 'default', 9289, 30, 4, 'accents', FROM.edacc, row => plain(row.text) && !/mainstream us|southern british/iu.test(row.accent ?? ''));
await rows('edinburghcstr/ami', 'sdm', 12_600, 25, 4, 'far', FROM.ami, row => plain(row.text));

// noise, a made-up room
const noisy = CONDITIONS['snr-10'] as (audio: Float32Array) => Float32Array;
const quietly = CONDITIONS['snr-20'] as (audio: Float32Array) => Float32Array;
let state = 77;
const random = (): number => {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
  return state / 2 ** 32 - 0.5;
};
/** The echo of a room: noise that dies away by 60 dB in 0.6 s, twice the power of the voice that comes straight. */
const echo = Float32Array.from({ length: 9600 }, (_, i) => (i < 80 ? 0 : random() * 10 ** ((-3 * i) / 9600)));
const power = echo.reduce((sum, x) => sum + x * x, 0);
echo.forEach((x, i) => { echo[i] = x * Math.sqrt(2 / power); });
echo[0] = 1;
function inRoom(audio: Float32Array): Float32Array {
  const wet = new Float32Array(audio.length + echo.length);
  for (let i = 0; i < audio.length; i += 1) {
    const x = audio[i] as number;
    if (x !== 0) for (let k = 0; k < echo.length; k += 1) wet[i + k] = (wet[i + k] as number) + x * (echo[k] as number);
  }
  const top = wet.reduce((most, x) => Math.max(most, Math.abs(x)), 1e-9);
  return quietly(wet.map(x => (x / top) * 0.4));
}
for (const clip of spread(clips.filter(one => one.set === 'clean'), 100)) {
  const audio = Float32Array.from(await readPcm(join(out, `${clip.id}.wav`)), s => s / 32768);
  await save(to16(noisy(audio)), { ...clip, id: `noisy-${clip.id}`, set: 'noisy', from: `${clip.from}; with noise at 10 dB` });
  await save(to16(inRoom(audio)), { ...clip, id: `room-${clip.id}`, set: 'room', from: `${clip.from}; in a made-up room` });
}
console.log('noisy, room');

// short words
await mkdir(join(raw, 'sc'), { recursive: true });
await sh(`curl -sfL --retry 5 http://download.tensorflow.org/data/speech_commands_test_set_v0.02.tar.gz | tar xz -C ${quoted(join(raw, 'sc'))}`);
for (const word of ['yes', 'no', 'stop', 'go', 'off', 'up'])
  for (const [n, file] of spread((await readdir(join(raw, 'sc', word))).sort(), 20).entries()) {
    const id = `short-${word}-${String(n)}`;
    await convert(join(raw, 'sc', word, file), id);
    const pcm = await readPcm(join(out, `${id}.wav`));
    const padded = new Int16Array(pcm.length + 16_000);
    padded.set(pcm, 8000);
    await save(padded, { id, set: 'short', lang: 'en', text: word, from: FROM.commands });
  }

// nothing said
const kinds = { keyboard_typing: 20, mouse_click: 8, door_wood_knock: 8, breathing: 8, coughing: 8, vacuum_cleaner: 8 };
const esc = (await (await fetch('https://raw.githubusercontent.com/karolpiczak/ESC-50/master/meta/esc50.csv')).text()).trim().split('\n').slice(1).map(line => line.split(','));
for (const [kind, count] of Object.entries(kinds))
  for (const [n, row] of spread(esc.filter(one => one[3] === kind), count).entries()) {
    const id = `nothing-${kind}-${String(n)}`;
    const file = join(raw, `${id}.wav`);
    await sh(`curl -sfL --retry 5 https://raw.githubusercontent.com/karolpiczak/ESC-50/master/audio/${row[0] as string} -o ${quoted(file)}`);
    await convert(file, id);
    await add({ id, set: 'nothing', lang: 'en', text: '', from: FROM.esc });
  }
await sh(`curl -sfL --retry 5 -A 'speech-measure/1.0' 'https://upload.wikimedia.org/wikipedia/commons/9/9d/Bach_-_Cello_Suite_no._1_in_G_major%2C_BWV_1007_-_I._Pr%C3%A9lude.ogg' -o ${quoted(join(raw, 'cello.ogg'))}`);
for (let n = 0; n < 10; n += 1) {
  await convert(join(raw, 'cello.ogg'), `nothing-cello-${String(n)}`, `-ss ${String(5 + n * 9)} -t 8`);
  await add({ id: `nothing-cello-${String(n)}`, set: 'nothing', lang: 'en', text: '', from: FROM.cello });
  // A quiet room: not zeros, as no microphone gives zeros.
  await save(Int16Array.from({ length: 128_000 }, () => Math.round(random() * 2 * (4 + n * 6))), { id: `nothing-quiet-${String(n)}`, set: 'nothing', lang: 'en', text: '', from: FROM.own });
}

// two languages in one recording
for (const [n, one] of spread(byLang.en as Clip[], 30).entries()) {
  const two = spread(byLang.de as Clip[], 30)[n] as Clip;
  const [a, b] = [await readPcm(join(out, `${one.id}.wav`)), await readPcm(join(out, `${two.id}.wav`))];
  const both = new Int16Array(a.length + 4800 + b.length);
  both.set(a);
  both.set(b, a.length + 4800);
  await save(both, { id: `mixed-${String(n)}`, set: 'mixed', lang: 'en', text: `${one.text} ${two.text}`, from: `${FROM.fleurs}; two put together` });
}

// commands
const voice = await startReplyOnly();
for (const [n, text] of COMMANDS.entries())
  await save(to16((await voice.speak(text)).samples), { id: `commands-${String(n)}`, set: 'commands', lang: 'en', text, from: FROM.voice });
await voice.unload();

// What decides most is heard first: a run that is cut off loses the end of this list only.
const ORDER = ['commands', 'short', 'nothing', 'accents', 'clean', 'far', 'fleurs', 'noisy', 'room', 'german', 'spanish', 'mixed'];
clips.sort((x, y) => ORDER.indexOf(x.set) - ORDER.indexOf(y.set));
await writeFile(join(out, 'set.json'), JSON.stringify(clips, null, 1));
await rm(raw, { recursive: true, force: true });
const sets = [...new Set(clips.map(clip => clip.set))];
for (const set of sets) {
  const of = clips.filter(clip => clip.set === set);
  console.log(`SET|${set}|${String(of.length)} recordings|${(of.reduce((sum, clip) => sum + clip.seconds, 0) / 60).toFixed(1)} min|${String(of.reduce((sum, clip) => sum + (clip.text === '' ? 0 : wordCount(clip.text)), 0))} words`);
}
process.exit(0);
