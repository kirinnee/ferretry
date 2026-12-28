import { afterEach, expect, it } from 'bun:test';
import { ShownWhole, WorkProse } from '@ferretry/app';
import { ensureDom, interact, type Mounted, mount, settleUntil } from '@ferretry/app/testing';
import { draw, installFyRenderDom } from '../../../../conversation/tests/unit/app/hypermedia/fy-render-draw.tsx';
import { ApprovedProse } from '../../../app/views/prose.tsx';
import { letterForLetter } from '../../../contract/index.ts';

/**
 * WHAT IS APPROVED IS SHOWN WHOLE, WHATEVER THE TEXT IS: pieces of Markdown put together at random, written out and drawn by both readers a page may
 * have (Conversation's and the shell's own). Every sign of the text stands on the page in its order, no link leads elsewhere than it says, and no
 * picture is there. The seed is fixed; `SEED` and `N` in the environment try others. Made-up words.
 */

ensureDom();
installFyRenderDom();
let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

let seed = Number(process.env.SEED ?? 11);
const below = (most: number): number => {
  seed = (seed * 1_664_525 + 1_013_904_223) >>> 0;
  return Math.floor((seed / 2 ** 32) * most);
};
let count = 0;
const word = (): string => {
  count += 1;
  return `w${String(count)}q`;
};
const PIECES: readonly (string | (() => string))[] = [
  ...[
    '`',
    '`',
    '``',
    '```',
    '|',
    '|',
    ' | ',
    '<b>',
    '</b>',
    '<b title="`">',
    '*',
    '**',
    '_',
    '~',
    '~~',
    '\\',
    '\\',
    '\n',
    '\n\n',
    ' ',
    ' ',
    '\t',
  ],
  ...[
    '\n- ',
    '\n> ',
    '\n    ',
    '\n# ',
    ' #',
    '\n1. ',
    '\n---\n',
    '\n===\n',
    '\n```\n',
    '\n~~~\n',
    ':::',
    '&amp;',
    '&#39;',
    '&lt;',
    '"',
    '(',
    ')',
    '[',
    ']',
    '!',
  ],
  ...['[^1]', '[ ] ', '==', '$', '{', '}', ':kbd[a]', '&', '<', '>'],
  word,
  word,
  word,
  () => `**${word()}**`,
  () => `[${word()}](https://${word()}.example)`,
  () => `[${word()}](https://${word()}.example)`,
  () => `![${word()}](https://${word()}.example)`,
  () => `<!-- ${word()} -->`,
  () => `https://${word()}.example/a`,
  () => `www.${word()}.example`,
  () => `<https://${word()}.example>`,
  () => `me@${word()}.example`,
  () => `[${word()}]: https://${word()}.example`,
  () => `\n| ${word()} | ${word()} |\n|---|---|\n| `,
  () => `\n${word()} | ${word()}\n-|-\n`,
  () => `\n|${word()}\n---\n`,
  () => `\n- ${word()}\n---\n`,
  '\n\n    ',
];

/** The signs that are never only a mark of Markdown, and no space. A list's number is drawn beside the words, not in them. */
const strip = (text: string): string =>
  text.replaceAll(/^(?:[\s>*+-]|\d+\. )*/gmu, '').replaceAll(/[\s|*#>+~_:=`-]/gu, '');
const readable = (address: string): string => {
  try {
    return decodeURI(address);
  } catch {
    return address;
  }
};
const faultOf = (text: string, page: HTMLElement): string | undefined => {
  if (page.querySelector('img') !== null) return 'a picture';
  for (const link of page.querySelectorAll('a[href]')) {
    const address = readable(link.getAttribute('href') ?? '');
    if (
      !address.startsWith('#') &&
      !['', 'http://', 'mailto:'].some(kind => address === kind + readable(link.textContent ?? ''))
    )
      return `a link to ${address}`;
  }
  const drawn = strip(page.textContent ?? '');
  let from = 0;
  for (const sign of strip(text)) {
    const at = drawn.indexOf(sign, from);
    if (at < 0) return `no ${sign}`;
    from = at + sign.length;
  }
  return undefined;
};

const MANY = Number(process.env.N ?? 300);

it('draws every sign of any text, in both readers', async () => {
  const bad: string[] = [];
  const texts = new Set<string>();
  for (let at = 0; at < MANY; at += 1) {
    count = 0;
    const text = Array.from({ length: 3 + below(10) }, () => {
      const piece = PIECES[below(PIECES.length)] ?? '';
      return typeof piece === 'string' ? piece : piece();
    }).join('');
    texts.add(text);
    const page = await draw(letterForLetter(text));
    const fault = faultOf(text, page.container as HTMLElement);
    await page.unmount();
    if (fault !== undefined) bad.push(`${JSON.stringify(text)}: ${fault}`);
    // The shell's own reader, with the look at the page around it: it never has to fall back to code.
    let shown: boolean | undefined;
    view = await mount(<ApprovedProse onShown={whole => (shown = whole)} terms={[]} text={text} />);
    await settleUntil(() => shown === true, 'the text stands', interact);
    const own = view.container as HTMLElement;
    if (own.querySelector('[data-shown-whole="page"]') === null) bad.push(`${JSON.stringify(text)}: stands as code`);
    const other = faultOf(text, own);
    if (other !== undefined) bad.push(`${JSON.stringify(text)}: ${other}, in the shell's own reader`);
    await view.unmount();
    view = null;
  }
  expect(bad).toEqual([]);
  // A generator that goes round in a small circle would try the same few texts again and again.
  expect(texts.size).toBeGreaterThan(MANY * 0.9);
}, 600_000);

it('turns the text into plain code by the look at the page alone, when it was not written for the page', async () => {
  for (const text of [
    'the bed <!-- and the peas -->',
    '[the peas](https://garden.example)',
    '![the peas](https://garden.example/i.png)',
    'the bed\n\n[peas]: https://garden.example',
    '| a | b |\n|---|---|\n| 1 | 2 | and the peas |',
  ]) {
    let shown: boolean | undefined;
    view = await mount(
      <ShownWhole onShown={whole => (shown = whole)} plain={text} written={letterForLetter(text)}>
        <WorkProse text={text} />
      </ShownWhole>,
    );
    await settleUntil(() => shown === true, 'the text stands', interact);
    expect(view.container.querySelector('[data-shown-whole="code"] pre')?.textContent).toBe(text);
    await view.unmount();
    view = null;
  }
});
