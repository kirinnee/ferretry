/** `bun dictate-table.ts <dictate.json>...`: a word or a sentence after a long quiet, and two sentences with a long quiet between them. */
import { readFile } from 'node:fs/promises';
import { errorsOf } from './count.ts';
interface Run { way: string; id: string; kind: string; parts: string[]; heard: string[]; given: number[]; noticed: number; ended: string; afterStopMs: number }
const words = (text: string): string[] => text.toLowerCase().replace(/[^a-z0-9' ]+/gu, ' ').split(/\s+/u).filter(Boolean);
/** How much of `part` is in `heard`, in its order (the longest common run of words, with gaps). */
function found(part: string, heard: string): number {
  const a = words(part), b = words(heard);
  if (a.length === 1) return b.some(word => errorsOf(part, word, true).wer === 0) ? 1 : 0; /* a single word, counted as everywhere: yeah is yes */ let row = new Array<number>(b.length + 1).fill(0);
  for (const x of a) { const next = [0]; for (let j = 1; j <= b.length; j += 1) next[j] = x === b[j - 1] ? (row[j - 1] as number) + 1 : Math.max(row[j] as number, next[j - 1] as number); row = next; }
  return (row[b.length] as number) / Math.max(1, a.length);
}
for (const path of process.argv.slice(2)) {
  const { which, runs } = JSON.parse(await readFile(path, 'utf8')) as { which: string; runs: Run[] };
  console.log(`\n### dictation through the computer, ${which}`);
  for (const [kind, name] of [['a', 'a word, 3 s of quiet, Stop'], ['b', 'a sentence, 4 s of quiet, a sentence, Stop'], ['c', 'talk with an accent, 3 s of quiet, Stop'], ['d', "'yes', 4 s of quiet, 'stop', Stop"], ['e', 'a sentence, 4 s of quiet, one short word, Stop']] as const)
    for (const way of [...new Set(runs.map(run => run.way))]) {
      const of = runs.filter(run => run.kind === kind && run.way === way); if (of.length === 0) continue;
      const text = (run: Run): string => run.heard.join(' ').trim(), score = of.map(run => errorsOf(run.parts.join(' '), text(run), true));
      const ref = score.reduce((sum, one) => sum + one.ref, 0), share = (pick: (one: (typeof score)[number]) => number): string => ((100 * score.reduce((sum, one) => sum + pick(one), 0)) / ref).toFixed(1);
      const lost = of[0]?.parts.length !== 2 ? '' : ` | HALF LOST: first ${String(of.filter(run => found(run.parts[0] as string, text(run)) < 0.3).length)}, second ${String(of.filter(run => found(run.parts[1] as string, text(run)) < 0.3).length)}`;
      const given = of.flatMap(run => run.given).sort((x, y) => x - y), after = of.map(run => run.afterStopMs).sort((x, y) => x - y);
      console.log(`${name} | ${way} | ${String(of.length)} takes: wholly right ${String(score.filter(one => one.wer === 0).length)}, EMPTY ${String(of.filter(run => run.heard.length > 0 && text(run) === '').length)}, NO TURN ${String(of.filter(run => run.heard.length === 0).length)}${lost} | words: missing ${share(one => one.del)}, wrong ${share(one => one.sub)}, added ${share(one => one.ins)} % | the engine was given ${(given[Math.floor(given.length / 2)] ?? 0).toFixed(1)} s | text after Stop ${String(Math.round(after[Math.floor(after.length / 2)] ?? 0))} ms | never ended ${String(of.filter(run => run.ended.startsWith('NEVER')).length)}`);
      const bad = of.filter((run, i) => (score[i]?.wer ?? 0) > 0.5 || (run.parts.length === 2 && run.parts.some(part => found(part, text(run)) < 0.3))).slice(0, 6);
      if (bad.length > 0) console.log(`   ${bad.map(run => `${run.id}: "${text(run).slice(0, 70)}"`).join(' ; ')}`);
    }
}
