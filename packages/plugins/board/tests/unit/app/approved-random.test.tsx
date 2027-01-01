import { afterEach, expect, it } from 'bun:test';
import { ShownWhole, WorkProse } from '@ferretry/app';
import { ensureDom, interact, type Mounted, mount, settleUntil } from '@ferretry/app/testing';
import { draw, installFrameDom } from '../../../../conversation/tests/unit/app/hypermedia/chat-draw.tsx';
import { ApprovedProse } from '../../../app/views/prose.tsx';
import { letterForLetter } from '../../../contract/index.ts';

/**
 * WHAT IS APPROVED IS SHOWN WHOLE, WHATEVER THE TEXT IS: pieces of Markdown put together at random, written out and drawn by both readers a page may
 * have (Conversation's and the shell's own). Every sign of the text stands on the page in its order, no link leads elsewhere than it says, and no
 * picture is there. Where the board draws an outside link and the box of a task, only their brackets are gone: the address stands behind the words. The seed is fixed; `SEED` and `N` in the environment try others. Made-up words.
 */

ensureDom();
installFrameDom();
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
  '\n- [x] ',
  '\n\n:::llm\n',
  '\n:::\n\n',
  () => `$${word()}$`,
  () => `[a ${word()}](https://${word()}.example/a?b=1&c=2)`,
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
/** Whether the same address stands behind a link that shows only words. */
const sameBehind = (link: Element, next: Element | undefined): boolean =>
  next !== undefined &&
  next.getAttribute('href') === link.getAttribute('href') &&
  next.textContent === next.getAttribute('href');
const faultOf = (text: string, page: HTMLElement, beside = false): string | undefined => {
  if (page.querySelector('img') !== null) return 'a picture';
  const links = [...page.querySelectorAll('a[href]')];
  for (const [index, link] of links.entries()) {
    const address = readable(link.getAttribute('href') ?? '');
    if (
      !address.startsWith('#') &&
      !(beside && sameBehind(link, links[index + 1])) &&
      !['', 'http://', 'mailto:'].some(kind => address === kind + readable(link.textContent ?? ''))
    )
      return `a link to ${address}`;
  }
  const signs = (words: string): string => (beside ? strip(words).replaceAll(/[[\]]/gu, '') : strip(words));
  // A ticked box is the "x" of its task: one that is missing, or not ticked, is a sign that does not stand there.
  const read = page.cloneNode(true) as HTMLElement;
  for (const box of read.querySelectorAll('input[type="checkbox"]'))
    box.replaceWith(box.hasAttribute('checked') ? 'x' : '');
  const drawn = signs(read.textContent ?? '');
  let from = 0;
  for (const sign of signs(text)) {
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
    let other = faultOf(text, own, true);
    // A formula is asked nothing where it stands: its signs are those of its source, one press away.
    const sources = own.querySelectorAll<HTMLButtonElement>('.fy-page-source__sign');
    if (other !== undefined && sources.length > 0) {
      await interact(() => {
        for (const source of sources) source.click();
      });
      other = faultOf(text, own, true);
    }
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
