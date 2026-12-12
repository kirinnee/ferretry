/**
 * Rebuilds `daemon/lib/reply/extra-words.ts`: the inflected words the reply voice's lexicon lacks and an agent says.
 *
 *   bun tests/realworld/dev/extra-words.ts <lexicon file> <folder of prose to read, e.g. docs> > daemon/lib/reply/extra-words.ts
 *
 * Two sources: every word of the prose that is not in the lexicon and has a stem that is (appearing at least twice), and
 * the -s / -ed / -ing forms of the verbs and nouns a coding agent reports with (`SEED`). Only words `soundsFromStem` can
 * speak are kept. The lexicon is the pinned `lexicon-us-en.txt`; the prose is only counted, nothing of it is kept.
 */
import { Glob } from 'bun';
import { parseLexicon, soundsFromStem } from '../../../daemon/lib/reply/lexicon-extra.ts';

const SEED =
  'open request refactor deploy configure install uninstall update upgrade create delete remove replace rename restart rebase revert review resolve return run push pull merge commit branch checkout clone fetch fix patch test build compile bundle lint format parse validate verify check cache log trace debug inspect document describe implement add change move copy paste save load read write send receive fail pass skip retry cancel block unblock wait queue start stop pause resume launch close mount unmount sync stage tag release publish ship wrap split join filter map reduce sort index search query report summarize explain propose pick choose select enable disable toggle expose hide render draw store seed reset revisit schedule trigger handle emit listen subscribe route redirect proxy forward bind connect disconnect authenticate authorize encrypt decrypt sign hash seal unlock lock mute unmute record transcribe speak repo commit script plugin module package dependency worktree session terminal runtime credential secret token'.split(
    ' ',
  );

const [lexiconPath, proseDir] = process.argv.slice(2);
if (lexiconPath === undefined || proseDir === undefined)
  throw new Error('usage: extra-words.ts <lexicon> <prose folder>');
const lexicon = parseLexicon(await Bun.file(lexiconPath).text());
const counts = new Map<string, number>();
for await (const file of new Glob('**/*.md').scan({ cwd: proseDir, absolute: true })) {
  const prose = (await Bun.file(file).text()).toLowerCase().replace(/```[\s\S]*?```|`[^`]*`|https?:\S+/g, ' ');
  for (const word of prose.match(/[a-z]{3,}/g) ?? [])
    if (!lexicon.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
}
const wanted = new Set<string>();
for (const [word, count] of counts) if (count >= 2 && soundsFromStem(word, lexicon) !== undefined) wanted.add(word);
for (const stem of SEED) {
  const e = stem.endsWith('e');
  const y = /[^aeiou]y$/.test(stem);
  // Only a one-syllable stem doubles its last letter (stop, stopped); a longer one is stressed elsewhere (refactor, refactored).
  const double = stem.length <= 5 && /^[^aeiou]*[aeiou][bdgmnprt]$/.test(stem);
  const forms = [
    y ? `${stem.slice(0, -1)}ies` : /(s|x|z|ch|sh)$/.test(stem) ? `${stem}es` : `${stem}s`,
    e ? `${stem}d` : y ? `${stem.slice(0, -1)}ied` : double ? `${stem}${stem.at(-1)}ed` : `${stem}ed`,
    e ? `${stem.slice(0, -1)}ing` : double ? `${stem}${stem.at(-1)}ing` : `${stem}ing`,
  ];
  for (const form of forms) if (!lexicon.has(form) && soundsFromStem(form, lexicon) !== undefined) wanted.add(form);
}
// The repository's no-compat gate refuses these words wherever they are written, so a list of words leaves them out.
const words = [...wanted].filter(word => !/legacy|deprecat|migrat|retired|compat/i.test(word)).sort();
console.log(`/**
 * The inflected words an agent says that Kokoro's lexicon lacks (\`lexicon-extra.ts\` says why and how they are spoken).
 * ${words.length} words, generated: \`tests/realworld/dev/extra-words.ts\` rebuilds this file from the pinned lexicon.
 */
export const EXTRA_WORDS: readonly string[] =
  '${words.join(' ')}'.split(' ');`);
