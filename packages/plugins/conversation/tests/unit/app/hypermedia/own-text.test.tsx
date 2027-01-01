/** A PERSON'S OWN WORDS lose no letter when the marks among them are drawn: only what clearly reads as a mark is one. */
import { describe, expect, it } from 'bun:test';
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { mount } from '@ferretry/app/testing';
import { asTyped } from '../../../../app/hypermedia/as-typed.ts';
import { createDurianReader } from '../../../../app/hypermedia/durian-reader.ts';
import { HypermediaDocument } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { OwnText } from '../../../../app/hypermedia/own-text.tsx';
import { inProcessReader, untilDrawn, withDurianReader } from '../../../support/durian-reader.tsx';
import { fixture, inShell } from './surface-fixture.tsx';

const FENCE = '`'.repeat(3);
const { surface } = fixture();

const drawn = async (body: string, there = '.dh-doc') => {
  const view = await mount(
    inShell(
      <ReferenceSurfaceProvider surface={surface}>
        <OwnText body={body} />
      </ReferenceSurfaceProvider>,
    ) as never,
  );
  await untilDrawn(view.container, there);
  return view;
};
/** The signs a person reads. The room between them is the page's: a paragraph has no line end in it. */
const tight = (text: string): string => text.replace(/\s+/gu, '');
const read = (element: Element | null | undefined): string => {
  const words = element?.cloneNode(true) as Element | undefined;
  for (const mark of words?.querySelectorAll('.h-anchor') ?? []) mark.remove();
  return tight(words?.textContent ?? '');
};

/** Words that Markdown would take letters from, or draw as something else. */
const LETTERS: readonly string[] = [
  '2*3*4 pots',
  '5 * 3 * 2, or 2 ** 3',
  'a List<Rose> and <b>not bold</b>, <details> and <!-- a note -->',
  'the folder C:\\*\\_beds',
  'the folder C:\\beds\\\nnext line',
  '&amp; is written so, and &#42; too',
  'snake_case_name and __init__.py, or __init__ alone',
  'use foo_bar_ and _foo here',
  'two  spaces, a [box] and 5 < 6 > 4',
  'a line\nand the next line',
  '1. yes\n3. no\n7. later',
  '1) yes\n\n3) no',
  '+ one more\n+ and another',
  'the glob src/**/*.ts and lib/**/*.tsx',
  '*.ts and *.js, **/*.md or **/*.ts',
  'Bash(git:*) and Bash(rm:*), refs/heads/*:refs/heads/*',
  '~one~ and a~b~c, ~/x and ~/y',
  'f[i](x) and a[0][1]',
  'see [1] here\n\n[1]: the seed book',
  'above\n---\nbelow\n***\nagain\n===\nthe end',
  'above\n-\nbelow',
  '\n    four spaces a*b\n  two',
  'curl it \\\n  -H "x: 1" \\\n  -d 2',
  '$5 and $10, "quotes" -- ... (c), a^2^ and ==so==',
  '>5 pots and #5, -3 degrees',
  ':::llm\nfor whom?\n:::',
  ':kbd[Ctrl] and :spark[1,2,3] and [[page:home]]',
  'a | b\n--|--\n1 | 2 | and the kale',
  '| a | b |',
  `${FENCE}ts\nnever closed`,
  'a `tick alone',
  '<voice>hello</voice>',
];

describe('a person’s own words', () => {
  for (const words of LETTERS)
    it(`keep every letter beside a mark: ${JSON.stringify(words)}`, async () => {
      const view = await drawn(`**Now** so.\n\n${words}`);
      expect(view.container.querySelector('strong')?.textContent).toBe('Now');
      expect(read(view.container.querySelector('.dh-doc'))).toBe(tight(`Now so. ${words}`));
      expect(view.container.querySelectorAll('strong, em, b, del, s, h1, h2, hr, table, li, a, pre')).toHaveLength(1);
      await view.unmount();
    });

  it('with no mark among them are exactly what was typed, and ask for no reader', () => {
    for (const words of LETTERS) expect([words, asTyped(words).marks]).toEqual([words, false]);
  });

  /** What was typed, what stands there, and what draws it. */
  const MARKS: readonly (readonly [typed: string, shown: string, by: string])[] = [
    ['**bold** and _slant_', 'bold and slant', 'strong, em'],
    ['**Ship**: now, ("**so**") **#1 thing**.', 'Ship: now, ("so") #1 thing.', 'strong'],
    ['~~old~~ new', 'old new', 'del, s'],
    ['***both*** and **_both_**', 'both and both', 'strong em, em strong'],
    ['**two\nlines**', 'two lines', 'strong'],
    ['# A plan #5 ##', 'A plan #5 ##', 'h1, h2, h3'],
    ['- one\n- **two**\n    - three', 'one two three', 'li li'],
    ['- [ ] to do\n- [x] done', 'to do done', 'li input, li [role="checkbox"], li svg'],
    ['> said *so*', 'said so', 'blockquote em'],
    ['a `b*c*d` e', 'a b*c*d e', 'code'],
    ['a [name](https://a.example/?b=1&c=_2_) here', 'a name here', 'a[href="https://a.example/?b=1&c=_2_"]'],
    ['see https://a.example/x_y_z?q=*a* now', 'see https://a.example/x_y_z?q=*a* now', 'a'],
    ['| a | b |\n|---|---|\n| 1*2*3 | **4** |', 'a b 1*2*3 4', 'td strong'],
  ];
  for (const [typed, shown, by] of MARKS)
    it(`draw what clearly is a mark: ${JSON.stringify(typed)}`, async () => {
      const view = await drawn(typed);
      expect(view.container.querySelector(by), by).not.toBeNull();
      expect(read(view.container.querySelector('.dh-doc'))).toBe(tight(shown));
      await view.unmount();
    });

  it('keep what stands in code, and draw its box and its parts', async () => {
    const view = await drawn(
      `Run \`a*b*c <x> &amp; C:\\*\`:\n\n${FENCE}ts\nconst a: List<Rose> = 2*3*4; // \\* &amp;\n${FENCE}\n\n${FENCE}filetree\nshed/\n  __init__.py\n${FENCE}\n\n:::tabs\n## Dry\n2*3*4\n## Wet\nWait.\n:::`,
      '[data-dh-part="filetree"], .fx-list',
    );
    const code = [...view.container.querySelectorAll('code')].map(each => each.textContent?.trim());
    expect(code.slice(0, 2)).toEqual(['a*b*c <x> &amp; C:\\*', 'const a: List<Rose> = 2*3*4; // \\* &amp;']);
    expect(view.container.textContent).toContain('__init__.py');
    expect(view.container.querySelector('.tabs, [data-dh-part="tabs"]')?.textContent).toContain('2*3*4');
    await view.unmount();
  });

  it('stand as they were typed while they are read, and for good when they cannot be', async () => {
    const typed = '**Now** 2*3*4 and C:\\beds';
    const never = createDurianReader({ spawn: () => new Promise<never>(() => undefined) });
    const broken = inProcessReader(() => {
      throw new Error('not read');
    });
    for (const [reader, there] of [
      [never, '[data-fy-hypermedia]'],
      [broken, '[data-fy-plain-note]'],
    ] as const) {
      const words = <HypermediaDocument text={asTyped(typed).source} typed={typed} />;
      const view = await mount(
        inShell(
          <ReferenceSurfaceProvider surface={surface}>{withDurianReader(words, reader)}</ReferenceSurfaceProvider>,
        ) as never,
      );
      await untilDrawn(view.container, there);
      expect(view.container.textContent).toContain(typed);
      expect(view.container.textContent).not.toContain('\\*');
      await view.unmount();
    }
  });

  it('whatever they are: pieces put together at random lose nothing but the marks', async () => {
    let seed = Number(process.env.SEED ?? 7);
    const below = (most: number): number => {
      seed = (seed * 1_664_525 + 1_013_904_223) >>> 0;
      return Math.floor((seed / 2 ** 32) * most);
    };
    const PIECES = [
      ...[
        '*',
        '**',
        '_',
        '__',
        '~',
        '~~',
        '`',
        '``',
        '\\',
        '[',
        ']',
        '(',
        ')',
        '](',
        '<b>',
        '</b>',
        '<',
        '>',
        '&amp;',
        '!',
        '$',
      ],
      ...[
        ' ',
        ' ',
        ' ',
        '\n',
        '\n\n',
        '\n- ',
        '\n> ',
        '\n# ',
        '\n1. ',
        '\n+ ',
        '\n    ',
        '\n\n    ',
        '\n---\n',
        '\n===\n',
        '|',
      ],
      ...[
        '\n|',
        ':',
        '::',
        ':::',
        '/',
        '.',
        ',',
        '"',
        '{',
        '}',
        '^',
        '=',
        '==',
        '-',
        '#',
        '\t',
        '%',
        '@',
        '\n\\',
        '  \n',
      ],
    ];
    for (let round = 0; round < Number(process.env.N ?? 250); round += 1) {
      let word = 0;
      const typed = Array.from({ length: 4 + below(14) }, () => {
        if (below(2) === 0) return PIECES[below(PIECES.length)] ?? '';
        word += 1;
        return `w${word}q`;
      }).join('');
      const { source } = asTyped(typed);
      const view = await mount(
        inShell(
          <ReferenceSurfaceProvider surface={surface}>
            <HypermediaDocument text={source} typed={typed} />
          </ReferenceSurfaceProvider>,
        ) as never,
      );
      await untilDrawn(view.container, '.dh-doc').catch(() => undefined);
      const [wanted, got] = [tight(typed), read(view.container.querySelector('.dh-doc'))];
      // Every sign of what stands there was typed, in its order; what is gone is a mark, never a word.
      let at = 0;
      let gone = '';
      for (const sign of wanted) {
        if (got[at] === sign) at += 1;
        else gone += sign;
      }
      const lost = got.slice(at) + gone.replace(/[*_~`>#|-]/gu, '');
      expect(lost === '' ? '' : JSON.stringify({ lost, typed, source })).toBe('');
      await view.unmount();
    }
  }, 120_000);
});
