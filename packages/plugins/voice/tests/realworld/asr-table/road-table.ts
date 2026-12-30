/** `bun road-table.ts <road.json>...`: every word once, in one of these: right, wrong, EMPTY (the engine was asked and wrote nothing), NOTICED BUT NOT ASKED (the detector saw a voice, no turn reached the engine), NEVER NOTICED. And beside it: how many went on to the chat. */
import { readFile } from 'node:fs/promises';
import { errorsOf } from './count.ts';
interface Road { which: string; how: string; every: number; files: { file: number; words: { id: string; text: string; at: number }[] }[]; runs: { way: string; file: number; seen: { noticed: number[]; spotted?: { at: number; what: string }[]; heard: { at: number; text: string; seconds: number }[]; sent: { at: number; text: string }[]; log: Record<string, number>; failed?: string; floor?: number } }[] }
for (const path of process.argv.slice(2)) {
  const road = JSON.parse(await readFile(path, 'utf8')) as Road;
  console.log(`\n### ${road.which}, ${road.how}`);
  for (const way of [...new Set(road.runs.map(run => run.way))]) {
    const n = { right: 0, wrong: 0, empty: 0, unasked: 0, never: 0, spotted: 0, noticed: 0, chat: 0, chatRight: 0, twice: 0 }, by: Record<string, number[]> = {}, wrong: string[] = [], log: Record<string, number> = {}; let words = 0, stray = 0; const given: number[] = [], floors: number[] = [];
    const runs = road.runs.filter(run => run.way === way);
    for (const { file, seen } of runs) {
      if (seen.failed !== undefined) console.log(`   ${way}-${String(file)} FAILED ${seen.failed}`);
      if (seen.floor !== undefined) floors.push(seen.floor);
      for (const [key, count] of Object.entries(seen.log)) log[key] = (log[key] ?? 0) + count;
      const list = road.files.find(one => one.file === file)?.words ?? [];
      const slot = (at: number): number => Math.floor((at - (list[0]?.at ?? 0) - 0.3) / road.every);
      stray += seen.heard.filter(h => list[slot(h.at)] === undefined).length;
      list.forEach((word, i) => {
        words += 1;
        const heard = seen.heard.filter(h => slot(h.at) === i), sent = seen.sent.filter(s => slot(s.at) === i);
        given.push(...heard.map(h => h.seconds));
        const noticed = seen.noticed.some(at => slot(at) === i);
        if (noticed) n.noticed += 1;
        if (seen.spotted?.some(one => slot(one.at) === i) === true) n.spotted += 1;
        const text = heard.map(h => h.text).join(' ').trim();
        const right = errorsOf(word.text, text, true).wer === 0;
        if (heard.length === 0) n[noticed ? 'unasked' : 'never'] += 1; else if (text === '') n.empty += 1; else if (right) n.right += 1; else { n.wrong += 1; wrong.push(`${word.text}>${text}`); }
        if (heard.length > 1) n.twice += 1;
        if (sent.length > 0) n.chat += 1;
        // The chat gets the words with a mark before them, and a lone 'stop' as the order to stop.
        if (sent.some(s => (word.text === 'stop' && s.text.includes('interrupted: the person stopped you')) || errorsOf(word.text, s.text.replace(/^(\(voice[^)]*\)\s*)+/u, ''), true).wer === 0)) n.chatRight += 1;
        const mine = (by[word.text] ??= [0, 0]); mine[1] = (mine[1] ?? 0) + 1; if (right && heard.length > 0) mine[0] = (mine[0] ?? 0) + 1;
      });
    }
    given.sort((a, b) => a - b);
    console.log(`${way} | of ${String(words)}: RIGHT ${String(n.right)}, wrong ${String(n.wrong)}, EMPTY ${String(n.empty)}, NOTICED BUT NOT ASKED ${String(n.unasked)}, NEVER NOTICED ${String(n.never)} | to the chat ${String(n.chat)}, right ${String(n.chatRight)} | detector saw a voice at ${String(n.noticed)}, stop words heard one at ${String(n.spotted)} | the engine was given ${(given[Math.floor(given.length / 2)] ?? 0).toFixed(2)} s in the middle | heard twice ${String(n.twice)}, outside of a word ${String(stray)}${floors.length === 0 ? '' : ` | noise that left the page ${floors.map(f => (f === 0 ? '-inf' : (20 * Math.log10(f)).toFixed(0))).join(' ')} dB`}`);
    console.log(`   by word: ${Object.entries(by).map(([word, [ok, of]]) => `${word} ${String(ok)}/${String(of)}`).join(', ')}`);
    if (wrong.length > 0) console.log(`   wrong: ${wrong.slice(0, 14).join('; ')}`);
    console.log(`   log: ${Object.entries(log).filter(([key]) => /lone|settled|outcome|dropped|failed|unclosed|held/u.test(key)).map(([key, count]) => `${key} ${String(count)}`).join(', ').slice(0, 400)}`);
  }
}
