/** A `references` fence is a list only when the same text cites one of its ids: `contract/cited-references.ts`, and the reading of it. */
import { describe, expect, it } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { citedReferencesFence, readReferenceList } from '../../../../contract/cited-references.ts';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { mustRead } from './must-read.ts';
import { inShell } from './surface-fixture.tsx';

const FENCE = '`'.repeat(3);
const list = (...body: readonly string[]): string => [`${FENCE}references`, ...body, FENCE].join('\n');
const SMITH = [
  '- id: smith2020',
  '  title: "A paper: one"',
  '  author: Smith, J.',
  '  year: 2020',
  '  url: https://example.com/a',
];

const drawn = (text: string) => mustRead(text, 'p-').doc.blocks;
const cites = (text: string): number => (JSON.stringify(drawn(text)).match(/"name":"references"/gu) ?? []).length;

describe('readReferenceList', () => {
  it('reads a list of flat entries, quoted or not, with comments and blank lines', () => {
    expect(
      readReferenceList(['# list', '', ...SMITH, "- id: 'o''neil'", '  year: 1999 # about'].join('\n')) as unknown,
    ).toEqual([
      { id: 'smith2020', title: 'A paper: one', author: 'Smith, J.', year: '2020', url: 'https://example.com/a' },
      { id: "o'neil", year: '1999' },
    ]);
  });

  it('refuses every other shape', () => {
    for (const text of [
      'title: no list',
      '- just words',
      '- id: a\n  tags: [x]',
      '- id: a\n  more:\n    deep: 1\n  id: b',
      '- id: &x a',
      '- id: *x',
      '- id: !!js x',
      '- id: |\n  text',
      '- id: a\n- id: "open',
      "- id: 'a'b'",
      '- id: a\n    - id: b',
    ])
      expect(() => readReferenceList(text), text).toThrow();
  });

  it('keeps a key that is an object’s own word as data', () => {
    const [entry] = readReferenceList('- id: a\n  constructor: b');
    expect(Object.keys(entry ?? {})).toEqual(['id', 'constructor']);
  });
});

describe('which fence is a list', () => {
  it('is the first one the text cites, and none without a citation', () => {
    expect(citedReferencesFence(`${list(...SMITH)}\n`.split('\n'))).toBeUndefined();
    expect(citedReferencesFence(`See [@other].\n${list(...SMITH)}`.split('\n'))).toBeUndefined();
    expect(citedReferencesFence(`See [@smith2020, p. 3; @x].\n${list(...SMITH)}`.split('\n'))).toBe(1);
    expect(citedReferencesFence(`See [@b].\n${list('- id: a')}\n${list('- id: b')}`.split('\n'))).toBe(4);
  });

  it('does not count a citation written inside a fence', () => {
    expect(citedReferencesFence([FENCE, '[@smith2020]', FENCE, ...list(...SMITH).split('\n')])).toBeUndefined();
  });

  it('leaves a list too long, or one that is not closed, as it is', () => {
    const long = Array.from({ length: 101 }, (_, at) => `- id: r${String(at)}`);
    expect(citedReferencesFence(`[@r1]\n${list(...long)}`.split('\n'))).toBeUndefined();
    expect(citedReferencesFence(['[@smith2020]', `${FENCE}references`, ...SMITH])).toBeUndefined();
  });
});

describe('a message that cites its list', () => {
  const text = `The effect is known [@smith2020] and again [@smith2020].\n\n${list(...SMITH)}`;

  it('draws the list, and each citation as its number', () => {
    const blocks = drawn(text);
    expect(blocks.map(block => block.type)).toEqual(['markdown', 'references']);
    expect(blocks[1]).toMatchObject({ type: 'references', data: { entries: [{ id: 'smith2020', num: 1, uses: 2 }] } });
    expect(cites(text)).toBe(2);
    expect(mustRead(text, 'p-').doc.problems).toEqual([]);
  });

  it('links only an address the message’s own link rule allows, in the list and in the card', async () => {
    for (const [url, linked] of [
      ['https://example.com/a', true],
      ['javascript:alert(1)', false],
    ] as const) {
      const mounted = await mount(
        inShell(<HypermediaProse text={text.replace('https://example.com/a', url)} />) as ReactNode as never,
      );
      await interact(() => Promise.resolve());
      await interact(() => mounted.container.querySelector<HTMLElement>('.cite-mark')?.click());
      expect(document.querySelector('.cite-card')?.textContent).toContain('A paper: one');
      const hrefs = [...document.querySelectorAll('.refs a, .cite-card a')].map(a => a.getAttribute('href') ?? '');
      expect(hrefs.includes(url)).toBe(linked);
      expect(hrefs.filter(href => !/^(?:https:|#)/u.test(href))).toEqual([]);
      await mounted.unmount();
    }
  });

  it('an #anchor with a broken escape does nothing on a click, and throws nothing', async () => {
    const mounted = await mount(inShell(<HypermediaProse text={text} />) as ReactNode as never);
    await interact(() => Promise.resolve());
    const failures: unknown[] = [];
    const seen = (event: ErrorEvent): void => {
      failures.push(event.message);
      event.preventDefault();
    };
    window.addEventListener('error', seen);
    const back = mounted.container.querySelector<HTMLAnchorElement>('.refs a[href^="#"]');
    back?.setAttribute('href', '#%');
    await interact(() => back?.click());
    window.removeEventListener('error', seen);
    expect(back).not.toBeNull();
    expect(failures).toEqual([]);
    await mounted.unmount();
  });

  it('is code and words when the list is not cited, or cannot be read', () => {
    for (const plain of [text.replaceAll('[@smith2020]', '[@else]'), text.replace('  year: 2020', '  year: [2020]')]) {
      expect(drawn(plain).map(block => block.type)).toEqual(['markdown']);
      expect(JSON.stringify(drawn(plain))).toContain('"lang":"references"');
      expect(cites(plain)).toBe(0);
    }
  });
});
