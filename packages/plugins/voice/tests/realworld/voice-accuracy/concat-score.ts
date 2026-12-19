/** Concatenated WER of a browser run (all sent speech vs all references, in order): robust to which clip a message is bucketed in.
 *   bun concat-score.ts <clipDir> <label>... [--glossary]   (--glossary applies the daemon's stream/glossary.ts to every message first, to show what a run WITHOUT the fix would have scored with it) */
import { join } from 'node:path';
import { spoken } from './score-sends.ts';
import { pct, score } from './wer.ts';
import { applyGlossary } from '../../../daemon/lib/stream/glossary.ts';
const [dir, ...rest] = process.argv.slice(2);
const fix = rest.includes('--glossary');
const refs = JSON.parse(await Bun.file(join(dir as string, 'refs.json')).text()) as Record<string, string>;
const ref = Object.values(refs).join(' ');
for (const label of rest.filter(r => r !== '--glossary')) {
  const run = JSON.parse(await Bun.file(join(dir as string, `browser-${label}.json`)).text()) as {
    sent: { message: string }[];
  };
  const said = spoken(run.sent).map(m => (fix ? applyGlossary(m) : m));
  const s = score(ref, said.join(' '));
  console.log(
    `${label}${fix ? '+glossary' : ''}: WER ${pct(s.wer)} (sub ${String(s.sub)} del ${String(s.del)} ins ${String(s.ins)} / ${String(s.ref)}); ${String(said.length)} messages`,
  );
}
