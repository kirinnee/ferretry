/** `bun spread.ts <out>`: from every file of the way \`both\` three results: the wide search alone, the narrow one alone, and wide with the narrow one where it came back empty or with far fewer words. */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import type { Heard, Result } from './read.ts';
const dir = process.argv[2] as string;
const count = (text: string): number => text.trim().split(/\s+/u).filter(Boolean).length;
for (const file of (await readdir(dir)).filter(name => name.startsWith('both-') && name.endsWith('.json'))) {
  const all = JSON.parse(await readFile(`${dir}/${file}`, 'utf8')) as Result;
  const note = (one: Heard) => one.note as unknown as { four: string; one: string; fourMs: number; oneMs: number };
  const ways: Record<string, (one: Heard) => Heard> = {
    wide: h => ({ id: h.id, text: note(h).four, ms: note(h).fourMs }),
    narrow: h => ({ id: h.id, text: note(h).one, ms: note(h).oneMs }),
    'wide-else-narrow': h => (note(h).four.trim() === '' ? { id: h.id, text: note(h).one, ms: note(h).fourMs + note(h).oneMs } : { id: h.id, text: note(h).four, ms: note(h).fourMs }),
    'longer-one': h => ({ id: h.id, text: count(note(h).four) < 0.7 * count(note(h).one) ? note(h).one : note(h).four, ms: note(h).fourMs + note(h).oneMs }),
  };
  for (const [name, take] of Object.entries(ways)) await writeFile(`${dir}/${name}-${file.slice(5)}`, JSON.stringify({ ...all, engine: `${all.engine.replace(' both', '')} ${name}`, heard: all.heard.map(take) }));
}
