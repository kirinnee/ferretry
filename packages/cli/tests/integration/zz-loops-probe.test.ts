import { it, setDefaultTimeout } from 'bun:test';
import { LOOP_WORDS, loopsWalk } from './support/loops-walk.ts';
setDefaultTimeout(240_000);
for (const loops of ['off', 'on'] as const)
  it(`probe ${loops}`, async () => {
    for (const { place, text, code } of await loopsWalk(loops)) {
      const lines = text
        .replaceAll('\\n', '\n')
        .split('\n')
        .filter(line => LOOP_WORDS.test(line));
      console.log(`WALK ${loops} [${place}] exit ${code} ${lines.length === 0 ? 'clean' : ''}`);
      for (const line of lines)
        for (const part of line.match(
          /.{0,170}\b(?:loops?|rounds?|review(?:s|ed|er|ers)?|nobody else|another ferret|somebody else)\b.{0,130}/giu,
        ) ?? [line.slice(0, 300)])
          console.log(`WALK      > ${part}`);
      if (code !== 0) console.log(`WALK      ! ${text.slice(0, 300).replaceAll('\n', ' ')}`);
    }
  });
