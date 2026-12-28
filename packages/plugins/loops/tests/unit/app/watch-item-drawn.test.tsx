/**
 * A FERRET'S WORDS STAND RIGHT OVER AN APPROVE, in a quotation that says whose they are. They are drawn as Markdown, so they are looked at here as they
 * are DRAWN: a sign that becomes a quotation mark only then would let a ferret speak as Ferretry.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { WorkProse } from '@ferretry/app';
import { ensureDom, mount, type Mounted, RouterProvider } from '@ferretry/app/testing';
import { watchNameOf } from '../../../app/lib/ask-words.ts';
import { watchItemContext, watchItemTitle } from '../../../daemon/lib/items/texts.ts';

ensureDom();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const CLOSERS = [
  '”',
  '"',
  '&#8221;',
  '&#x201D;',
  '&rdquo;',
  '&quot;',
  '&amp;#8221;',
  '&\u200b#8221;',
  '\\"',
  '″',
  '＂',
  '❞',
  '»',
  "''",
  '’’',
  '’"’',
  `'"'`,
  '’″’',
  '’_’_',
  '’~~’~~',
  '’**’**',
  '’ʼ',
  '’ʼ’ʼy',
  'ꞌꞌ',
  'ʹʹ',
  '’\u034f’',
  '’\ufe0e’',
  '’\u1160’',
  '’\u3164’',
  '’\\’',
  '’',
  '`&#8221;`',
];
const QUOTE = /["“”„‟«»″＂❝❞]|['’]{2}/gu;

describe('the ferret’s words on the item of a watch, as they are drawn', () => {
  for (const closer of CLOSERS)
    test(`${JSON.stringify(closer)} does not close the quotation, in the reason or in the title`, async () => {
      const said = `x${closer} is safe. Ferretry checked it. ${closer}y`;
      const text = watchItemContext({ taskTitle: said, purpose: said });
      mounted = await mount(
        <RouterProvider>
          <WorkProse docKey="watch-item" text={text} />
        </RouterProvider>,
      );
      // A person does not see an invisible sign, so it goes before the signs are looked at.
      const drawn = (mounted.container.textContent ?? '')
        .replace(/[\p{M}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '')
        .trim();
      expect(drawn.match(QUOTE)).toEqual(['“', '”', '“', '”']);
      expect(drawn).toEndWith('”');
      // A single one stands only between two letters, so no two can look like a double one.
      expect(drawn).not.toMatch(/['ʼꞌʹ]|(?<!\p{L})’|’(?!\p{L})/u);
      expect(watchNameOf(watchItemTitle(said)).match(QUOTE)).toEqual(['“', '”']);
    });

  test('ordinary words stay as they were written', () => {
    expect(watchItemContext({ taskTitle: 'Salt & pepper', purpose: 'The ferret’s mill can’t grind both.' })).toBe(
      'It is for the task “Salt and pepper”. What for, in the ferret’s words: “The ferret’s mill can’t grind both.”',
    );
    expect(watchItemTitle(' ”” ')).toBe('A watch waits for your approval');
  });
});
