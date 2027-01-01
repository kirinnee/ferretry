import { afterEach, describe, expect, it } from 'bun:test';
import type { ReactNode } from 'react';
import { PENDING_PROSE_ATTRIBUTE } from '../../../src/prose/pending-prose.ts';
import { holdsAll, type LiveOnPage, plainOf, ShownWhole, signsOf } from '../../../src/prose/shown-whole.tsx';
import { interact, type Mounted, mount } from '../../support/dom.ts';

/** WHAT IS APPROVED IS SHOWN WHOLE, looked at on the page itself. Made-up words. */

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const look = async (written: string, page: ReactNode, live?: LiveOnPage) => {
  const said: boolean[] = [];
  const tree = (text: string, drawn: ReactNode) => (
    <ShownWhole
      onShown={whole => said.push(whole)}
      plain={`plain ${text}`}
      written={text}
      {...(live === undefined ? {} : { live })}
    >
      {drawn}
    </ShownWhole>
  );
  const mounted = await mount(tree(written, page));
  view = mounted;
  const box = () => mounted.container.querySelector('[data-shown-whole]') as HTMLElement;
  return {
    said,
    box,
    as: () => box().dataset.shownWhole,
    again: (text: string, drawn: ReactNode) => mounted.render(tree(text, drawn)),
  };
};

describe('the signs a page must show', () => {
  it('are those of the text, without the marks a page draws as a shape', () => {
    for (const [written, signs] of [
      ['# The shed', 'Theshed'],
      ['> - 1. **Paint** `moss_*green`', 'Paintmoss_*green'],
      ['a \\*b\\* &lt;i> &amp;amp; <https://a.example/x_y>', 'a*b*<i>&amp;https://a.example/x_y'],
      ['| a | b \\| c |', 'ab|c'],
      ['|---|:-:|', ''],
      ['---', ''],
      ['``a`b`` `c', 'a`b`c'],
      ['~~~ts\n# a \\*\n~~\n~~~\n# b', '#a\\*~~b'],
      ['```a`b', '```a`b'],
      ['#nohead -', '#nohead-'],
      ['the _old_ *red\\_one* a_b _c_d __e__ _f\\_', 'theoldred_onea_b_c_d__e___f_'],
    ] as const)
      expect(signsOf(written).replaceAll(/\s/gu, '')).toBe(signs);
  });

  it('must all stand there, in their order', () => {
    expect(holdsAll('a b\nc', 'a - b, c!')).toBe(true);
    expect(holdsAll('a b c', 'a c b')).toBe(false);
    expect(holdsAll('aa', 'a')).toBe(false);
  });
});

it('a text written for the page is read back by its letters', () => {
  const page = [
    '> - 1. **Paint** `moss_*green` |',
    '---',
    'a \\*b &lt;i> &amp;amp; <https://a.example/x_y>',
    '~~~ts',
    '# a \\*',
    '~~~',
  ];
  expect(plainOf(page.join('\n'))).toBe(
    ['> - 1. **Paint** `moss_*green` |', '---', 'a *b <i> &amp; https://a.example/x_y', '~~~ts', '# a \\*', '~~~'].join(
      '\n',
    ),
  );
});

describe('a text with a yes beside it, looked at where it stands', () => {
  it('is whole when every sign stands there', async () => {
    const { said, as, box } = await look('# Dig\n\nthe *bed*', <p>Dig the *bed* twice</p>);
    expect(as()).toBe('page');
    expect(box().textContent).toBe('Dig the *bed* twice');
    expect(said).toEqual([true]);
  });

  it('is not looked at while it is still being read, and the yes waits', async () => {
    const { said, as, box, again } = await look('the bed', <p {...{ [PENDING_PROSE_ATTRIBUTE]: '' }}>the</p>);
    expect(said).toEqual([false]);
    expect(as()).toBe('page');
    await again('the bed', <p>the bed</p>);
    await interact(() => Promise.resolve());
    expect(said).toEqual([false, true]);
    expect(box().textContent).toBe('the bed');
  });

  it('stands there as plain code when a sign is missing, and that is whole; another text is tried as a page again', async () => {
    const { said, as, box, again } = await look('the bed and the peas', <p>the bed</p>);
    expect(as()).toBe('code');
    expect(box().querySelector('pre')?.textContent).toBe('plain the bed and the peas');
    expect(said).toEqual([false, true]);
    await again('the leek', <p>the leek</p>);
    expect(as()).toBe('page');
    expect(said.at(-1)).toBe(true);
  });

  it('stands there in its pieces instead, when the view has them, and then they say when all of it stands', async () => {
    const said: boolean[] = [];
    view = await mount(
      <ShownWhole onShown={whole => said.push(whole)} pieces={<p>two pieces</p>} written="the bed and the peas">
        the bed
      </ShownWhole>,
    );
    expect(view.container.querySelector('[data-shown-whole]')?.getAttribute('data-shown-whole')).toBe('pieces');
    expect(view.container.textContent).toBe('two pieces');
    expect(said).toEqual([false]);
  });

  it('reads the plain text back from the page’s when none is given', async () => {
    view = await mount(<ShownWhole written={'the &lt;b>'}>the</ShownWhole>);
    expect(view.container.querySelector('pre')?.textContent).toBe('the <b>');
  });

  it('is not whole while a sign of it is one that nobody sees: the code says it by its number', async () => {
    const { as, box } = await look('1\uFE01 bed', <p>{'1\uFE01 bed'}</p>);
    expect(as()).toBe('code');
    expect(box().querySelector('pre')?.textContent).toBe('plain 1<U+FE01> bed');
  });

  it('is looked at again when a word of it goes', async () => {
    const { as, box, said } = await look('the bed', <p>the bed</p>);
    await interact(() => {
      (box().querySelector('p') as HTMLElement).firstChild!.nodeValue = 'the';
    });
    await interact(() => Promise.resolve());
    expect(as()).toBe('code');
    expect(said).toEqual([true, false, true]);
  });

  it('shows where every link leads, and draws no picture nobody named', async () => {
    const page = (address: string, words: string) => <a href={address}>{words}</a>;
    for (const [address, words] of [
      ['https://a.example/x', 'https://a.example/x'],
      ['https://a.example/%C3%A4', 'https://a.example/ä'],
      ['http://www.a.example', 'www.a.example'],
      ['mailto:me@a.example', 'me@a.example'],
      ['#dig', 'x'],
      ['https://a.example/%', 'https://a.example/%'],
    ] as const) {
      expect((await look('x', <p>x {page(address, words)}</p>)).as()).toBe('page');
      await view?.unmount();
    }
    expect((await look('x', <p>{page('https://b.example', 'x')}</p>)).as()).toBe('code');
    await view?.unmount();
    expect(
      (
        await look(
          'x',
          <p>
            x <img alt="" src="https://b.example/i.png" />
          </p>,
        )
      ).as(),
    ).toBe('code');
    await view?.unmount();
    const live: LiveOnPage = { link: address => address === '/rain', picture: address => address === '/bed.png' };
    const named = (
      <p>
        {page('/rain', 'x')}
        <img alt="" src="/bed.png" />
      </p>
    );
    expect((await look('x', named, live)).as()).toBe('page');
    await view?.unmount();
    // A reference of ours keeps its words, which are signs of the text.
    expect(
      (
        await look(
          '&amp;F1',
          <a data-fy-reference="task:F1" href="/t/F1">
            {'&F1'}
          </a>,
        )
      ).as(),
    ).toBe('page');
  });

  it('lets a link show its words alone only when its very address was named', async () => {
    const live: LiveOnPage = { link: address => address === '/rain', written: address => address === 'rain.md' };
    const drawn = (words: string) => (
      <p>
        See <a href="/rain">{words}</a>.
      </p>
    );
    const as = async (written: string, page: ReactNode, may?: LiveOnPage): Promise<string | undefined> => {
      await view?.unmount();
      return (await look(written, page, may)).as();
    };
    expect(await as('See [the **rain** \\[1\\]](rain.md).', drawn('the rain [1]'), live)).toBe('page');
    // Nobody named it, or it is another one: its address is part of the text, and does not stand there.
    expect(await as('See [the rain](rain.md).', drawn('the rain'), { link: () => true })).toBe('code');
    expect(await as('See [the rain](rain.md#and-dig).', drawn('the rain'), live)).toBe('code');
    expect(await as('See [the rain](rain.md "and dig").', drawn('the rain'), live)).toBe('code');
    // Named, but the page leaves out one of its words, or leads somewhere else.
    expect(await as('See [the rain](rain.md).', drawn('the'), live)).toBe('code');
    expect(await as('See [the rain](rain.md).', <a href="/dry">See the rain.</a>, live)).toBe('code');
    // A picture is no link: naming the address of one says nothing about the other.
    expect(await as('See ![the rain](rain.md).', <p>See the rain.</p>, live)).toBe('code');
    // In a code block nothing is a link.
    expect(await as('```\n[the rain](rain.md)\n```', <pre>the rain</pre>, live)).toBe('code');
  });

  it('lets an outside link hide its address only when the same one stands right behind it', async () => {
    const live: LiveOnPage = { beside: true };
    const written = 'See [the **bed**](https://a.example/x) (<https://a.example/x>).';
    const drawn = (first: string, second = first, between = ' (') => (
      <p>
        See <a href={first}>the bed</a>
        {between}
        <a href={second}>{second}</a>).
      </p>
    );
    const as = async (text: string, page: ReactNode, may?: LiveOnPage): Promise<string | undefined> => {
      await view?.unmount();
      return (await look(text, page, may)).as();
    };
    const good = 'https://a.example/x';
    expect(await as(written, drawn(good), live)).toBe('page');
    expect(await as(written, drawn(good))).toBe('code');
    // It leads elsewhere, the address says another one, or words stand between the two.
    expect(await as(written, drawn('https://b.example', good), live)).toBe('code');
    expect(await as(written, drawn('https://b.example'), live)).toBe('code');
    expect(await as(written, drawn(good, good, ' (never '), live)).toBe('code');
    // The page shows the link and leaves the address out.
    expect(
      await as(
        written,
        <p>
          See <a href={good}>the bed</a>.
        </p>,
        live,
      ),
    ).toBe('code');
  });

  it('takes the box of a task for its sign, ticked or not', async () => {
    const live: LiveOnPage = { beside: true };
    const drawn = (ticked: boolean) => (
      <ul>
        <li>
          <input checked={ticked} readOnly type="checkbox" /> dig
        </li>
      </ul>
    );
    for (const [written, page, as] of [
      ['- [x] dig', drawn(true), 'page'],
      ['- [ ] dig', drawn(false), 'page'],
      ['- [ ] dig', drawn(true), 'code'],
      ['- [x] dig', <p key="none">dig</p>, 'code'],
    ] as const) {
      expect((await look(written, page, live)).as(), written).toBe(as);
      await view?.unmount();
    }
  });

  it('asks nothing of a formula or a small part whose source the view shows, and everything of the words around it', async () => {
    const live: LiveOnPage = { sourced: true };
    const written = 'The area $x^2$ and :spark[3,5] cost \\$5.';
    expect((await look(written, <p>The area and cost $5.</p>, live)).as()).toBe('page');
    await view?.unmount();
    expect((await look(written, <p>The area and cost.</p>, live)).as()).toBe('code');
    await view?.unmount();
    expect((await look(written, <p>The area and cost $5.</p>)).as()).toBe('code');
    await view?.unmount();
    // A dollar sign inside a formula does not end it: the words behind it are words.
    expect((await look('$a\\$b$ and dig $x$', <p>nothing else</p>, live)).as()).toBe('code');
  });

  it('reads a long line of opened links at once', () => {
    const line = '[a'.repeat(50_000);
    expect(signsOf(line, { written: () => true })).toBe(line);
    expect(signsOf(line, { beside: true, sourced: true })).toBe(line);
  });

  it('counts no word that is out of sight, none of a button, and leaves out the meaning of a term', async () => {
    expect(
      (
        await look(
          'the peas',
          <p>
            the <span hidden>peas</span>
          </p>,
        )
      ).as(),
    ).toBe('code');
    await view?.unmount();
    expect(
      (
        await look(
          'the peas',
          <p>
            the <button type="button">peas</button>
          </p>,
        )
      ).as(),
    ).toBe('code');
    await view?.unmount();
    const term = (
      <p>
        the{' '}
        <span data-fy-term="peas">
          <button type="button">peas</button>
          <span data-card-term-tip="peas">
            <a href="https://b.example">more</a>
          </span>
        </span>
      </p>
    );
    expect((await look('the peas', term)).as()).toBe('page');
  });

  it('reads the word Durian draws for a term as the text’s own, and its open meaning as not the text’s', async () => {
    const drawn = (open: boolean) => (
      <p>
        the{' '}
        <span data-dh-inline="glossary">
          <button className="glossary-term" data-dh-slot="term" type="button">
            peas
          </button>
        </span>
        {open ? (
          <span data-dh-slot="popover" role="dialog">
            a green seed more
          </span>
        ) : null}
      </p>
    );
    // The word of the term is a button and stands in the text; a meaning that is open is read by nobody as the text.
    expect((await look('the peas', drawn(false))).as()).toBe('page');
    await view?.unmount();
    expect((await look('the peas', drawn(true))).as()).toBe('page');
    await view?.unmount();
    expect((await look('the peas seed', drawn(true))).as()).toBe('code');
  });

  it('says nothing of a page that is itself out of sight', async () => {
    const said: boolean[] = [];
    view = await mount(
      <div hidden>
        <ShownWhole onShown={whole => said.push(whole)} plain="x" written="the peas">
          the
        </ShownWhole>
      </div>,
    );
    expect(said).toEqual([false]);
    expect(view.container.querySelector('[data-shown-whole]')?.getAttribute('data-shown-whole')).toBe('page');
  });
});
