import { it, setDefaultTimeout } from 'bun:test';
import { LOOP_WORDS, loopsWalk, type Said } from './support/loops-walk.ts';
setDefaultTimeout(240_000);
const WORDS =
  /.{0,170}\b(?:loops?|rounds?|review(?:s|ed|er|ers)?|nobody else|another ferret|somebody else)\b.{0,130}/giu;
for (const loops of ['off', 'on'] as const)
  it(`probe ${loops}`, async () => {
    const said: Said[] = [];
    try {
      await loopsWalk(loops, said);
    } finally {
      for (const { place, text: raw, code } of said) {
        const text = raw
          .split('\n')
          .filter(line => !/package\.json|devDependencies|^\s+\^$|^warn: /u.test(line))
          .join('\n');
        for (const line of text.split('\n')) console.log(`FULL ${loops} [${place}] ${line}`);
        const lines = text
          .replaceAll('\\n', '\n')
          .split('\n')
          .filter(line => LOOP_WORDS.test(line));
        console.log(`WALK ${loops} [${place}] exit ${code} ${lines.length === 0 ? 'clean' : ''}`);
        for (const line of lines)
          for (const part of line.match(WORDS) ?? [line.slice(0, 300)]) console.log(`WALK      > ${part}`);
        if (code !== 0 && code !== 200) console.log(`WALK      ! ${text.slice(0, 300).replaceAll('\n', ' ')}`);
      }
    }
  });
