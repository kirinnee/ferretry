/** The table: `bun table.ts <setDir> <resultFile>...`. The first result is what the others are compared with, on the same recordings. */
import { readFile } from 'node:fs/promises';
import { difference, errorsOf, withLuck, wordsOf } from './count.ts';
import { readSet, type Result } from './read.ts';

const [setDir, ...files] = process.argv.slice(2) as string[];
const clips = await readSet(setDir as string);
const results = await Promise.all(files.map(async file => JSON.parse(await readFile(file, 'utf8')) as Result));
const pct = (x: number): string => (x * 100).toFixed(1);
const signed = (x: number): string => `${x > 0 ? '+' : ''}${pct(x)}`;
const middle = (all: readonly number[], at: number): number => [...all].sort((a, b) => a - b)[Math.min(all.length - 1, Math.floor(all.length * at))] ?? 0;
/** German and Spanish numbers are not cleaned, so these are counted a second time without every recording in which anybody wrote a digit. */
const digits = new Set([...clips.map(clip => [clip.id, clip.text] as const), ...results.flatMap(result => result.heard.map(one => [one.id, one.text] as const))].filter(([, text]) => /\d/u.test(text)).map(([id]) => id));
const groups = [...new Set(clips.map(clip => clip.set))].flatMap(set => {
  const of = clips.filter(clip => clip.set === set);
  return of.some(clip => clip.lang !== 'en') || set === 'mixed' ? [{ set, of }, { set: `${set}, without digits`, of: of.filter(clip => !digits.has(clip.id)) }] : [{ set, of }];
});
for (const { set, of } of groups) {
  const words = of.reduce((sum, clip) => sum + (clip.text === '' ? 0 : clip.text.trim().split(/\s+/u).length), 0);
  console.log(`\n### ${set}: ${String(of.length)} recordings, ${String(words)} words`);
  const scored = (result: Result) => {
    const by = new Map(result.heard.map(one => [one.id, one.text]));
    return of.every(clip => by.has(clip.id)) ? of.map(clip => errorsOf(clip.text, by.get(clip.id) as string, clip.lang === 'en')) : undefined;
  };
  const base = results[0] === undefined ? undefined : scored(results[0]);
  for (const result of results) {
    const by = new Map(result.heard.map(one => [one.id, one]));
    const mine = scored(result);
    if (mine === undefined) continue;
    const ms = of.map(clip => by.get(clip.id)?.ms ?? 0);
    const time = `text after ${Math.round(middle(ms, 0.5)).toString()} ms (slowest tenth ${Math.round(middle(ms, 0.9)).toString()})`;
    if (words === 0) {
      const made = of.map(clip => wordsOf(by.get(clip.id)?.text ?? ''));
      console.log(`${result.engine} | invents words in ${String(made.filter(n => n > 0).length)} of ${String(of.length)}, ${String(made.reduce((a, b) => a + b, 0))} words | ${time}`);
      const what = of.filter((_, i) => (made[i] ?? 0) > 0).slice(0, 8).map(clip => `${clip.id}: "${(by.get(clip.id)?.text ?? '').slice(0, 60)}"`);
      if (what.length > 0) console.log(`    ${what.join(' ; ')}`);
      continue;
    }
    const luck = withLuck(mine);
    const diff = base === undefined || result === results[0] ? undefined : difference(mine, base);
    const verdict = diff === undefined ? '' : ` | against the first: ${signed(diff.by)} (${signed(diff.low)} to ${signed(diff.high)}), ${diff.low > 0 ? 'WORSE' : diff.high < 0 ? 'BETTER' : 'no sure difference'}`;
    const empty = of.filter(clip => (by.get(clip.id)?.text ?? '').trim() === '').length;
    const sum = (pick: (one: (typeof mine)[number]) => number): string => pct(mine.reduce((all, one) => all + pick(one), 0) / mine.reduce((all, one) => all + one.ref, 0));
    const kinds = `missing ${sum(one => one.del)}, wrong ${sum(one => one.sub)}, added ${sum(one => one.ins)}`;
    const whole = set === 'short' ? ` | right: ${String(mine.filter(s => s.wer === 0).length)} of ${String(of.length)}` : '';
    console.log(`${result.engine} | ${pct(luck.wer)} % wrong (${pct(luck.low)} to ${pct(luck.high)})${whole}${verdict} | ${kinds} | no text at all: ${String(empty)} | ${time}`);
    const langs = result.heard.filter(one => one.note !== undefined && 'lang' in one.note && of.some(clip => clip.id === one.id)).map(one => String(one.note?.lang));
    if (langs.length > 0) console.log(`    finder: ${Object.entries(Object.groupBy(langs, one => one)).map(([lang, n]) => `${lang} ${String(n?.length)}`).join(', ')}`);
  }
}
console.log('\nTO KNOW: LibriSpeech lies near what many engines were trained on; where it flatters one, fleurs, accents and far decide. "nothing" is the engine alone: in a call the voice detector stands before every one of them.');
console.log('\n### what each costs');
for (const r of results) {
  const slow = r.heard.map(one => one.note?.slowestMs).filter((one): one is number => typeof one === 'number');
  console.log(`${r.engine} | ${r.where} | download ${((r.downloadBytes ?? 0) / 1048576).toFixed(1)} MiB | loads in ${String(Math.round(r.loadMs ?? 0))} ms | top ${String(Math.round(r.topMiB ?? 0))} MiB | ${(r.cpuPerSecond ?? 0).toFixed(3)} s of one processor for 1 s of sound${slow.length === 0 ? '' : ` | slowest piece ${String(Math.round(middle(slow, 0.99)))} ms`}`);
}
