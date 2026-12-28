import { describe, expect, it } from 'bun:test';
import { ensureDom, interact, mount, must, RouterProvider, ShellContext, WithViewPlace } from '@ferretry/app/testing';
import type { ReactNode } from 'react';

ensureDom();
import type { PullPage, ReviewThread } from '../../../contract/index.ts';
import { CiTab } from '../../../app/features/pr-page/ci-tab.tsx';
import { Conversation, ENTRY_STEP } from '../../../app/features/pr-page/conversation.tsx';
import { PullHeader } from '../../../app/features/pr-page/header.tsx';
import { hasControls, writtenOut } from '../../../app/features/diff/visible-text.tsx';
import { COLLAPSED_CHARS, cutAtGap, SafeProse } from '../../../app/features/pr-page/safe-prose.tsx';
import { ThreadCard } from '../../../app/features/threads/thread-card.tsx';

/**
 * PR page text is from strangers (E4): a hidden control character is drawn as a visible chip on EVERY page path (the
 * description and comments, the title, a Files-tab review comment), every link it draws follows the "Open links in"
 * setting like any other link in the app and shows where it goes, and a page is drawn in a bounded few nodes.
 */
const URL = 'https://github.com/octo/demo/pull/7';

/** The whole requested control set: U+202A–202E, U+2066–2069, U+200B–200F, U+FEFF. */
const CODES = [
  ...[0x202a, 0x202b, 0x202c, 0x202d, 0x202e],
  ...[0x2066, 0x2067, 0x2068, 0x2069],
  ...[0x200b, 0x200c, 0x200d, 0x200e, 0x200f],
  0xfeff,
];
const CONTROLS = String.fromCodePoint(...CODES);
const LABELS = CODES.map(code => `U+${code.toString(16).toUpperCase().padStart(4, '0')}`);
const chips = (root: Element): (string | null)[] =>
  [...root.querySelectorAll('[data-diff-control]')].map(chip => chip.getAttribute('data-diff-control'));
const NO_RAW = /[‪-‮⁦-⁩​-‏﻿]/u;

const taken: string[] = [];
const provision = {
  activate: (click: Event, target: { readonly href: string | undefined }): boolean => {
    click.preventDefault();
    taken.push(target.href ?? '');
    return true;
  },
  open: () => undefined,
  sheet: null,
  destination: () => 'in-app',
};
const shell = {
  runtime: {
    linkProvision: () => provision,
    subscribe: () => () => undefined,
    version: () => 0,
  },
};
const placed = (child: ReactNode) => (
  <ShellContext.Provider value={shell as never}>
    <WithViewPlace place={{ daemon: 'desk', machine: 'Desk' } as never}>{child}</WithViewPlace>
  </ShellContext.Provider>
);
const tap = (link: Element) =>
  interact(() => link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));

describe('hidden control characters in a PR body', () => {
  it('draws U+202E as a visible chip, never passing it on', async () => {
    const mounted = await mount(<SafeProse sourceUrl={URL} text={'looks fine ‮evil.exe and **bold​here**'} />);
    const root = mounted.container;
    const labels = chips(root);
    expect(labels).toEqual(['U+202E', 'U+200B']);
    expect(must(root.querySelector('[data-diff-control="U+202E"]'), 'the chip').textContent).toBe('<U+202E>');
    expect(root.textContent).not.toContain('‮');
    expect(root.textContent).not.toContain('​');
    await mounted.unmount();
  });

  it('marks the whole control set in a description, a comment and a review, and a lone U+FEFF is not "no description"', async () => {
    const entry = (over: object) => ({
      author: { login: 'mallory-fake' },
      createdAt: '2026-02-02T09:00:00Z',
      url: `${URL}#x`,
      ...over,
    });
    const page = {
      kind: 'page',
      pull: { url: URL, body: '﻿', author: { login: 'a' }, createdAt: '2026-02-01T10:00:00Z' },
      comments: [entry({ id: '1', body: `see ${CONTROLS}` })],
      reviews: [entry({ id: '2', verdict: 'commented', body: `and ${CONTROLS}`, submittedAt: '2026-02-03T09:00:00Z' })],
      truncated: false,
    } as unknown as PullPage;
    const mounted = await mount(<Conversation page={page} />);
    const [description, comment, review] = [...mounted.container.querySelectorAll('[data-pull-entry]')];
    expect(description?.textContent).not.toContain('No description provided');
    expect(chips(must(description, 'the description'))).toEqual(['U+FEFF']);
    expect(chips(must(comment, 'the comment'))).toEqual(LABELS);
    expect(chips(must(review, 'the review'))).toEqual(LABELS);
    expect(mounted.container.textContent).not.toMatch(NO_RAW);
    await mounted.unmount();
  });

  it('marks the whole control set in the title', async () => {
    const pull = {
      repo: { owner: 'octo', name: 'demo' },
      title: `Fix ${CONTROLS}`,
      number: 7,
      state: 'open',
      draft: false,
      review: 'none',
      ci: 'none',
      author: { login: 'a' },
      requestedReviewers: [],
      url: URL,
      createdAt: '2026-02-01T10:00:00Z',
      updatedAt: '2026-02-01T10:00:00Z',
      commits: 1,
      changedFiles: 1,
      additions: 1,
      deletions: 0,
    } as never;
    const mounted = await mount(<PullHeader pull={pull} />);
    expect(chips(must(mounted.container.querySelector('h1'), 'the title'))).toEqual(LABELS);
    expect(must(mounted.container.querySelector('h1'), 'the title').textContent).not.toMatch(NO_RAW);
    await mounted.unmount();
  });

  it('marks the whole control set in a Files-tab review comment', async () => {
    const thread: ReviewThread = {
      id: 't1',
      resolved: false,
      outdated: false,
      path: 'src/a.ts',
      line: 3,
      side: 'right',
      comments: [
        {
          id: 'c1',
          author: { login: 'mallory-fake' },
          body: `rename ${CONTROLS}`,
          createdAt: '2026-02-02T09:00:00Z',
          url: `${URL}#d1`,
        },
      ],
    };
    const mounted = await mount(<ThreadCard thread={thread} />);
    const body = must(mounted.container.querySelector('[data-thread-comment] p'), 'the comment');
    expect(chips(body)).toEqual(LABELS);
    expect(mounted.container.textContent).not.toMatch(NO_RAW);
    await mounted.unmount();
  });

  it('draws a very long run of controls as a bounded few chips that still say how many there are', async () => {
    const mounted = await mount(<SafeProse sourceUrl={URL} text={`a${'​'.repeat(900)}b`} />);
    const labels = chips(mounted.container);
    expect(labels.length).toBeLessThanOrEqual(101);
    expect(labels.at(-1)).toBe('800 more');
    expect(mounted.container.textContent).not.toMatch(NO_RAW);
    await mounted.unmount();
  });
});

describe('what the chat’s own reader is given of a long text', () => {
  it('ends at an empty line outside every fence, so no link, table or code is cut in two', () => {
    expect(cutAtGap('one\n\ntwo\n\nthree and more', 14)).toBe('one\n\ntwo\n');
    const code = 'one\n\n```\na\n\nb\n\nc\n```\nend';
    expect(cutAtGap(code, code.length - 6)).toBe('one\n');
    expect(cutAtGap(`one\n\n${'~'.repeat(4)}\n~~~\n\nb`, 100)).toBe('one\n');
    expect(cutAtGap('no gap at all in here', 10)).toBeUndefined();
  });

  it('holds every hidden character as a mark, and at most a hundred marks', () => {
    expect(writtenOut('a\u202Eb')).toBe('a⟨U+202E⟩b');
    expect(NO_RAW.test(writtenOut(CONTROLS.repeat(20)))).toBe(false);
    expect(writtenOut('\u200B'.repeat(150))).toEndWith('⟨50 more⟩');
  });

  it('knows the letters that carry a message nobody sees, and leaves a joined emoji and a script its joiner', () => {
    expect(writtenOut('a\u2060b\u2064c\u00ADd\u{E0041}e\u001Bf')).toBe(
      'a⟨U+2060⟩b⟨U+2064⟩c⟨U+00AD⟩d⟨U+E0041⟩e⟨U+001B⟩f',
    );
    for (const whole of ['\u{1F469}\u200D\u{1F467} and \u2764\uFE0F', '\u0646\u200C\u0647', 'one\n\ttwo\r\n', ''])
      expect(writtenOut(whole)).toBe(whole);
    expect([hasControls('plain'), hasControls('caf\u00E9'), hasControls('a\u2060b')]).toEqual([false, false, true]);
  });
});

describe('a link in a PR page says where it goes', () => {
  it('draws the real address in the page beside a label that says something else', async () => {
    const text = '[https://github.com/octo/demo](https://evil.example/steal?x=1) and <https://example.com/doc>';
    const mounted = await mount(<SafeProse sourceUrl={URL} text={text} />);
    const dest = [...mounted.container.querySelectorAll('[data-link-address]')].map(node => node.textContent?.trim());
    // A label that already is the address says it once; one that is not shows the address it really opens.
    expect(dest).toEqual(['(https://evil.example/steal?x=1)']);
    await mounted.unmount();
  });
});

describe('links in a PR page follow the "Open links in" setting', () => {
  it('hands a tap on a body link to the setting', async () => {
    taken.length = 0;
    const mounted = await mount(placed(<SafeProse sourceUrl={URL} text="see [the doc](https://example.com/doc)" />));
    await tap(must(mounted.container.querySelector('[data-gh-link]'), 'the link'));
    expect(taken).toEqual(['https://example.com/doc']);
    await mounted.unmount();
  });

  it('hands a tap on a check link to the setting', async () => {
    taken.length = 0;
    const checks = {
      state: 'passing',
      total: 1,
      passed: 1,
      failed: 0,
      running: 0,
      queued: 0,
      items: [{ name: 'build', status: 'passed', url: 'https://github.com/octo/demo/runs/1' }],
    } as never;
    const pull = { url: URL } as never;
    const mounted = await mount(<RouterProvider>{placed(<CiTab checks={checks} pull={pull} />)}</RouterProvider>);
    await tap(must(mounted.container.querySelector('a[href$="/runs/1"]'), 'the check link'));
    expect(taken).toEqual(['https://github.com/octo/demo/runs/1']);
    await mounted.unmount();
  });

  it('hands a tap on a Files-tab comment link and thread link to the setting', async () => {
    taken.length = 0;
    const thread: ReviewThread = {
      id: 't1',
      resolved: false,
      outdated: false,
      path: 'src/a.ts',
      line: 3,
      side: 'right',
      omittedReplies: 2,
      comments: [
        {
          id: 'c1',
          author: { login: 'bob-fake' },
          body: 'hi',
          createdAt: '2026-02-02T09:00:00Z',
          url: `${URL}#discussion_r1`,
        },
      ],
    };
    const mounted = await mount(placed(<ThreadCard thread={thread} />));
    const links = [...mounted.container.querySelectorAll('a')];
    expect(links.map(link => link.textContent)).toEqual(['Open on GitHub', 'Open the thread']);
    for (const link of links) await tap(link);
    expect(taken).toEqual([`${URL}#discussion_r1`, `${URL}#discussion_r1`]);
    await mounted.unmount();
  });
});

describe('a page the wire allows at its limit is drawn in a bounded few nodes', () => {
  // 500 comments and 500 reviews, each 65,536 characters (the strings are shared, the shape is the wire's).
  const body = '​*a* '.repeat(13_200).slice(0, 65_536);
  const flood = {
    kind: 'page',
    pull: {
      url: URL,
      body,
      author: { login: 'a' },
      createdAt: '2026-02-01T10:00:00Z',
    },
    comments: Array.from({ length: 500 }, (_, index) => ({
      id: `c${index}`,
      author: { login: 'flood-fake' },
      body,
      createdAt: new Date(Date.UTC(2026, 1, 2, 0, 0, index)).toISOString(),
      url: `${URL}#c${index}`,
    })),
    reviews: Array.from({ length: 500 }, (_, index) => ({
      id: `r${index}`,
      author: { login: 'flood-fake' },
      verdict: 'commented',
      body,
      submittedAt: new Date(Date.UTC(2026, 1, 3, 0, 0, index)).toISOString(),
      url: `${URL}#r${index}`,
    })),
    truncated: false,
  } as unknown as PullPage;

  it('draws the description and the first few entries, collapsed, and more only when asked', async () => {
    const mounted = await mount(<Conversation page={flood} />);
    const entries = () => mounted.container.querySelectorAll('[data-pull-entry]').length;
    expect(entries()).toBe(1 + ENTRY_STEP);
    expect(mounted.container.querySelectorAll('*').length).toBeLessThan(12_000);
    // Every long text is cut to its first COLLAPSED_CHARS and offers the rest.
    const collapsed = mounted.container.querySelectorAll('[data-gh-collapsed]');
    expect(collapsed.length).toBe(1 + ENTRY_STEP);
    expect(must(collapsed[0], 'the button').textContent).toContain('65,536 characters');
    // (the chips for the controls in the first COLLAPSED_CHARS are in that count; the other ~64,000 characters are not)
    expect(must(mounted.container.querySelector('[data-gh-text]'), 'the text').textContent?.length).toBeLessThan(
      COLLAPSED_CHARS * 4,
    );
    const more = must(mounted.container.querySelector('[data-pull-more] button'), 'Show more');
    expect(more.textContent).toContain(`${1_000 - ENTRY_STEP} not shown yet`);
    await tap(more);
    expect(entries()).toBe(1 + 2 * ENTRY_STEP);
    await mounted.unmount();
  });

  it('never cuts inside a link: a bare URL straddling the collapse boundary is not drawn as a different link', async () => {
    const real = 'https://example.com/a/very/long/path/that/matters?token=abc';
    for (const prefix of [COLLAPSED_CHARS - 20, COLLAPSED_CHARS - 2, COLLAPSED_CHARS - 1]) {
      for (const wrap of [(u: string) => u, (u: string) => `<${u}>`]) {
        const text = `${'x '.repeat(Math.floor(prefix / 2))}${prefix % 2 === 1 ? ' ' : ''}${wrap(real)} ${'tail '.repeat(100)}`;
        const mounted = await mount(<SafeProse sourceUrl={URL} text={text} />);
        const hrefs = [...mounted.container.querySelectorAll('a')].map(a => a.getAttribute('href'));
        for (const href of hrefs) expect(href).toBe(real);
        await mounted.unmount();
      }
    }
    // a URL with nothing but itself in the first COLLAPSED_CHARS is not drawn as a link either
    const run = `${real}${'z'.repeat(COLLAPSED_CHARS)}`;
    const alone = await mount(<SafeProse sourceUrl={URL} text={`${'a'.repeat(COLLAPSED_CHARS - 20)}${run}`} />);
    for (const a of alone.container.querySelectorAll('a'))
      expect(a.getAttribute('href')).toBe(`${real}${'z'.repeat(COLLAPSED_CHARS)}`);
    await alone.unmount();
  });

  it('draws the run the cut lands in as plain text: no collapsed link differs from one in the expanded body', async () => {
    const hrefsOf = (root: Element): string[] =>
      [...root.querySelectorAll('a[data-gh-link]')].map(a => a.getAttribute('href') ?? '');
    const ok = 'https://example.com/ok';
    // `[ok](…)`, filler words, then `target` starting at character `position`, then a long tail
    const startingAt = (target: string, position: number): string => {
      const first = `[ok](${ok}) `;
      return `${first}${'x'.repeat(position - first.length - 1)} ${target} ${'tail '.repeat(100)}`;
    };
    const targets = [
      // the reviewer's case: an "http" inside the URL's own path
      'https://example.com/a?u=http://evil.example/p/q',
      // a query string, a fragment
      'https://example.com/search?q=one&r=two&s=three#frag',
      // a bare URL, an angle URL and a Markdown link, each whitespace-free
      'https://example.com/a/very/long/path/that/matters?token=abc',
      '<https://example.com/a/very/long/path/that/matters?token=abc>',
      '[md](https://example.com/a/very/long/path/that/matters?token=abc)',
    ];
    for (const target of targets) {
      // slide the cut through the whole target, so it lands before, inside and after every part of it
      for (let offset = 0; offset <= target.length + 2; offset += 1) {
        const closed = await mount(<SafeProse sourceUrl={URL} text={startingAt(target, COLLAPSED_CHARS - offset)} />);
        const shown = hrefsOf(closed.container);
        await tap(must(closed.container.querySelector('[data-gh-collapsed] button'), 'Show all'));
        const whole = new Set(hrefsOf(closed.container));
        for (const href of shown) expect(whole.has(href)).toBe(true);
        await closed.unmount();
      }
    }
    // one whitespace-free run longer than the whole collapsed head, with an "http" inside its own path or query: the
    // run is text from its first character on, never a link to the address cut at that inner "http"
    for (const run of [
      `https://example.com/a?u=http://evil.example/${'p'.repeat(COLLAPSED_CHARS + 200)}`,
      `https://example.com/a/http/b/${'q'.repeat(COLLAPSED_CHARS + 200)}`,
      `<https://example.com/a?u=http://evil.example/${'p'.repeat(COLLAPSED_CHARS + 200)}>`,
      `[md](https://example.com/a?u=http://evil.example/${'p'.repeat(COLLAPSED_CHARS + 200)})`,
    ]) {
      const long = await mount(<SafeProse sourceUrl={URL} text={`${run} after`} />);
      expect(hrefsOf(long.container)).toEqual([]);
      await long.unmount();
    }
    // a link wholly before the run stays a link; the run holding the cut is text
    // the cut inside the path's "http" (…?u=http|://evil…): the link before it is kept, none to the shortened address,
    // and the text of the run is all there
    const run = 'https://example.com/a?u=http://evil.example/p';
    const mounted = await mount(
      <SafeProse sourceUrl={URL} text={startingAt(run, COLLAPSED_CHARS - 'https://example.com/a?u=http'.length)} />,
    );
    expect(hrefsOf(mounted.container)).toEqual([ok]);
    expect(mounted.container.textContent).toContain('https://example.com/a?u=http');
    expect(mounted.container.textContent).not.toContain('://evil');
    await mounted.unmount();
  });

  it('cuts the text a reader sees, not the raw text: a comment never moves the collapsed head', async () => {
    const hrefsOf = (root: Element): string[] =>
      [...root.querySelectorAll('a[data-gh-link]')].map(a => a.getAttribute('href') ?? '');
    // 1,100 characters of comment sit inside the address: the raw text is long, but the first 1,000 raw characters end
    // inside the comment, so a raw cut would read `…/guide` where the whole text reads `…/guide/setup`
    const text = `https://example.com/guide<!--${'x'.repeat(1_100)}-->/setup ${'tail '.repeat(300)}`;
    const closed = await mount(<SafeProse sourceUrl={URL} text={text} />);
    const shown = hrefsOf(closed.container);
    expect(shown).toEqual(['https://example.com/guide/setup']);
    // the count says what a reader can read, not the comment
    // ('https://example.com/guide/setup ' is 32 characters, and 300 × 'tail ' is 1,500)
    expect(must(closed.container.querySelector('[data-gh-collapsed] button'), 'Show all').textContent).toContain(
      '1,532 characters',
    );
    await tap(must(closed.container.querySelector('[data-gh-collapsed] button'), 'Show all'));
    expect(hrefsOf(closed.container)).toEqual(shown);
    await closed.unmount();
    // a text that is long only because of its comment is not collapsed at all
    const quiet = await mount(<SafeProse sourceUrl={URL} text={`hello <!--${'y'.repeat(2_000)}--> world`} />);
    expect(quiet.container.querySelectorAll('[data-gh-collapsed]').length).toBe(0);
    expect(quiet.container.textContent).toContain('hello  world');
    await quiet.unmount();
  });

  it('strips comments once: an opener formed by removing a comment is text, collapsed and after Show all', async () => {
    // removing `<!-- maintainer note -->` joins `<` and `!-- after.` into a literal `<!--`, which is not a comment
    const lead = 'Before <<!-- maintainer note -->!-- after. ';
    const shortText = await mount(<SafeProse sourceUrl={URL} text={lead} />);
    expect(shortText.container.textContent).toContain('Before <!-- after.');
    await shortText.unmount();
    const mounted = await mount(<SafeProse sourceUrl={URL} text={`${lead}${'tail '.repeat(300)}`} />);
    expect(mounted.container.textContent).toContain('Before <!-- after. tail');
    await tap(must(mounted.container.querySelector('[data-gh-collapsed] button'), 'Show all'));
    expect(mounted.container.textContent).toContain('Before <!-- after. tail');
    expect(mounted.container.querySelectorAll('[data-gh-collapsed]').length).toBe(0);
    await mounted.unmount();
  });

  it('draws every block and span kind, and keeps a cut run in place inside a list item, a quote and a code block', async () => {
    const rich = await mount(
      <SafeProse
        sourceUrl={URL}
        text={
          '`c` **b** *i* ~~s~~ ![pic](https://example.com/p.png) ![](https://example.com/q.png)\n\n- one\n\n1. two\n\n> quoted\n\n```\nfenced\n```\n\n---'
        }
      />,
    );
    const root = rich.container;
    for (const tag of ['code', 'strong', 'em', 's', 'ul', 'ol', 'blockquote', 'pre', 'hr'])
      expect(root.querySelector(tag)).not.toBeNull();
    expect(root.querySelectorAll('.fy-code > pre + .fy-code-copy')).toHaveLength(1);
    await rich.unmount();
    const run = 'r'.repeat(COLLAPSED_CHARS + 50);
    for (const lead of ['- ', '> ', '```\n', '---\n\n']) {
      const mounted = await mount(<SafeProse sourceUrl={URL} text={`${lead}${run}`} />);
      expect(mounted.container.textContent).toContain('r'.repeat(900));
      expect(mounted.container.textContent?.includes('')).toBe(false);
      await mounted.unmount();
    }
  });

  it('copies a block of code as it is seen, a letter nobody sees by its mark', async () => {
    const copied: string[] = [];
    const before = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => void copied.push(text) },
    });
    try {
      const mounted = await mount(<SafeProse sourceUrl={URL} text={'```\nrun\u2060 it\n```'} />);
      await tap(must(mounted.container.querySelector('.fy-code-copy'), 'Copy'));
      expect(copied).toEqual(['run⟨U+2060⟩ it']);
      await mounted.unmount();
    } finally {
      if (before === undefined) Reflect.deleteProperty(navigator, 'clipboard');
      else Object.defineProperty(navigator, 'clipboard', before);
    }
  });

  it('opens a long text whole when asked', async () => {
    const mounted = await mount(
      <Conversation
        page={{ ...flood, pull: { ...flood.pull, body: body.slice(0, 3_000) }, comments: [], reviews: [] }}
      />,
    );
    const button = must(mounted.container.querySelector('[data-gh-collapsed] button'), 'Show all');
    await tap(button);
    expect(mounted.container.querySelectorAll('[data-gh-collapsed]').length).toBe(0);
    await mounted.unmount();
  });
});
