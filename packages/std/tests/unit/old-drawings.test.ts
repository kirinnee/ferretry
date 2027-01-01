import { describe, expect, test } from 'bun:test';
import { oldDrawings, oldDrawingsLine } from '../../src/drawn-parts.ts';

const F = '`'.repeat(3);

describe('a drawing in a language that is no longer drawn', () => {
  test.each([
    ['a message', `The beds:\n\n${F}mermaid\ngraph TB\n  A-->B\n${F}`, ['Mermaid']],
    ['a fence with words behind its name', `${F} mermaid title="Beds"\nA\n${F}`, ['Mermaid']],
    ['tildes', '~~~fy-render\ntype: svg\n~~~', ['fy-render']],
    ['a field of a document', `type: decision\nbody: |\n  See:\n  ${F}mermaid\n  A\n  ${F}\n`, ['Mermaid']],
    ['a quote and a list', `> - ${F}x\n\n> ${F}\n- ${F}mermaid\n  A\n  ${F}`, ['Mermaid']],
    ['both, each once', [F + 'fy-render', F, F + 'mermaid', F, F + 'mermaid', F].join('\n'), ['fy-render', 'Mermaid']],
    ['one whose end is missing', `${F}mermaid\nA-->B`, ['Mermaid']],
    ['after another fence that ended', `${F}ts\nconst a = 1;\n${F}\n${F}mermaid\nA\n${F}`, ['Mermaid']],
    ['lines that end as on Windows', `a\r\n${F}mermaid\r\nA\r\n${F}`, ['Mermaid']],
  ])('is found in %s', (_where, text, names) => {
    expect(oldDrawings(text)).toEqual(names);
  });

  test.each([
    ['a sentence', 'We no longer draw mermaid, and fy-render is gone.'],
    ['a code span', `Never write \`mermaid\`, or \`\`\`mermaid\`\`\` in a line.`],
    ['a code span that begins its line', `${F}mermaid${F} is gone.\n\nAnd so on.`],
    ['an example inside a longer fence', `\`${F}md\n${F}mermaid\nA\n${F}\n\`${F}`],
    ['the words of another fence', `${F}sh\nrg mermaid\n${F}`],
    ['another language that only begins so', `${F}mermaids\nA\n${F}`],
    ['the parts that are drawn', `${F}graph\na -> b\n${F}`],
    ['nothing', ''],
  ])('is not found in %s', (_where, text) => {
    expect(oldDrawings(text)).toEqual([]);
  });
});

test('the one line names each language once, and says what to write instead', () => {
  const mermaid = `${F}mermaid\nA\n${F}`;
  const render = `${F}fy-render\ntype: svg\n${F}`;
  expect(oldDrawingsLine(['words', mermaid, mermaid])).toBe(
    'Mermaid shows as code here. Write it as graph, sequence, state or chart.',
  );
  expect(oldDrawingsLine([mermaid, render])).toBe(
    'Mermaid and fy-render show as code here. Write them as graph, sequence, state, chart or interactive.',
  );
  expect(oldDrawingsLine(['words'])).toBeUndefined();
});
