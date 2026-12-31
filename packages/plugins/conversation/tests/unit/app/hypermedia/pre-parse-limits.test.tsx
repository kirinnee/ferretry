/**
 * r12 H11a — THE PRE-PARSE LIMITS. A message over a pre-parse limit is not handed to the parser: it is shown as plain text
 * with a one-line note. The limits are the WHOLE message's: nothing is counted per line or per paragraph, so a file tree, a table or a
 * diagram of many names is drawn. Every test builds its message from COUNTS of neutral filler. The speed claim (one linear pass over a
 * 300 KB message in about 20 ms) is `tests/perf/app/hypermedia/pre-parse-limits.test.ts`; what hostile text costs the real worker is
 * `tests/integration/app/durian-worker-hostile.test.ts`.
 */
import { describe, expect, it } from 'bun:test';
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { interact, mount } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { exceedsPreParseLimits, PRE_PARSE_LIMITS } from '../../../../app/hypermedia/limits.ts';
import { readMessage } from '../../../../app/hypermedia/parse-message.ts';
import { PLAIN_TEXT_NOTE } from '../../../../app/hypermedia/plain-fallback.tsx';
import { fixture, inShell } from './surface-fixture.tsx';

const { messageOpeners, messageEmphasisRuns } = PRE_PARSE_LIMITS;
const times = (unit: string, count: number): string => unit.repeat(count);
const FENCE = '`'.repeat(3);

describe('the limits are the ones chosen', () => {
  it('are the counts the code names', () => {
    expect(PRE_PARSE_LIMITS).toEqual({
      messageOpeners: 5_000,
      messageEmphasisRuns: 10_000,
    });
  });
});

/** Sixty made-up names with an underscore in them: the tree, the table and the diagram are one paragraph each. */
const NAMES = Array.from({ length: 60 }, (_, n) => `garden_bed_${n}`);
const TREE = [`${FENCE}filetree`, 'shed/', ...NAMES.map(name => `  ${name}.sql  # rows of ${name}`), FENCE].join('\n');
const TABLE = ['| name | holds |', '| --- | --- |', ...NAMES.map(name => `| ${name} | the ${name} rows |`)].join('\n');
const DIAGRAM = [
  `${FENCE}mermaid`,
  'flowchart TB',
  ...Array.from({ length: 40 }, (_, n) => `  a${n}[Bed ${n}] --> b${n}[Row ${n}]`),
  FENCE,
].join('\n');
const LINKS = times('[a](https://example.com) ', 60);
const DESIGN = [
  '# The garden plan',
  'A **bold** start and an _italic_ word.',
  TREE,
  '## Tables',
  TABLE,
  '## Flow',
  DIAGRAM,
  LINKS,
].join('\n\n');

describe('a page of many names is drawn, never turned into plain text', () => {
  for (const [name, text, type] of [
    ['a file tree of 60 names with an underscore', TREE, 'filetree'],
    ['a table of 60 such names', TABLE, 'markdown'],
    ['a diagram with 80 boxes', DIAGRAM, 'host'],
    ['60 links in one paragraph', LINKS, 'markdown'],
  ] as const)
    it(`reads ${name}`, () => {
      expect(exceedsPreParseLimits(text)).toBe(false);
      expect(readMessage(text, 'p-')?.doc.blocks.map(block => block.type)).toEqual([type]);
    });

  it('reads a long design page with all of them, part by part', () => {
    expect(readMessage(DESIGN, 'p-')?.doc.blocks.map(block => block.type)).toEqual([
      'markdown',
      'filetree',
      'markdown',
      'host',
      'markdown',
    ]);
  });

  it('counts nothing per line or per paragraph: marks, spaces and length in one block are only the message totals', () => {
    expect(exceedsPreParseLimits(times('[a](b) ', messageOpeners / 2))).toBe(false);
    expect(exceedsPreParseLimits(times('* a ', messageEmphasisRuns))).toBe(false);
    expect(exceedsPreParseLimits(`${times('x', 3_000)}${times(' ', 200)}x`)).toBe(false);
  });
});

describe('the whole message', () => {
  it('passes the opener total at its limit and is over one past it, brackets and destinations together', () => {
    expect(exceedsPreParseLimits(times('[a]\n\n', messageOpeners))).toBe(false);
    expect(exceedsPreParseLimits(times('[a]\n\n', messageOpeners + 1))).toBe(true);
    expect(exceedsPreParseLimits(times('[a](b)\n\n', messageOpeners / 2))).toBe(false);
    expect(exceedsPreParseLimits(times('[a](b)\n\n', messageOpeners / 2 + 1))).toBe(true);
    expect(exceedsPreParseLimits(times('](b)\n\n', messageOpeners))).toBe(false);
    expect(exceedsPreParseLimits(times('](b)\n\n', messageOpeners + 1))).toBe(true);
  });

  it('passes the emphasis-run total at its limit and is over one past it, each mark counted', () => {
    for (const mark of ['*', '_', '~']) {
      expect(exceedsPreParseLimits(times(`${mark}\n\n`, messageEmphasisRuns))).toBe(false);
      expect(exceedsPreParseLimits(times(`${mark}\n\n`, messageEmphasisRuns + 1))).toBe(true);
    }
    // The three kinds share the one total.
    const half = messageEmphasisRuns / 2;
    expect(exceedsPreParseLimits(`${times('*\n\n', half)}${times('~\n\n', half)}`)).toBe(false);
    expect(exceedsPreParseLimits(`${times('*\n\n', half)}${times('~\n\n', half + 1)}`)).toBe(true);
  });

  it('draws a long document of ordinary paragraphs, far under every total', () => {
    const paragraph =
      'A **bold** and an _italic_ word, a [link](https://example.com), ~~struck~~ text, and more words.';
    const text = times(`${paragraph}\n\n`, 300);
    expect(exceedsPreParseLimits(text)).toBe(false);
    expect(readMessage(text, 'p-')).not.toBeNull();
  });
});

describe('what is counted', () => {
  it('counts a `]` only when a `(` follows it', () => {
    expect(exceedsPreParseLimits(times(']', messageOpeners + 1))).toBe(false);
    expect(exceedsPreParseLimits(`${times(']x', messageOpeners + 1)}]`)).toBe(false);
    expect(exceedsPreParseLimits(times('](', messageOpeners + 1))).toBe(true);
  });

  it('counts a run once, whatever its length, and each change of mark as a new run', () => {
    expect(exceedsPreParseLimits(times('*', messageEmphasisRuns + 1))).toBe(false);
    expect(exceedsPreParseLimits(times('**a ', messageEmphasisRuns))).toBe(false);
    expect(exceedsPreParseLimits(times('*_', messageEmphasisRuns / 2))).toBe(false);
    expect(exceedsPreParseLimits(times('*_', messageEmphasisRuns / 2 + 1))).toBe(true);
  });
});

describe('a normal message passes', () => {
  it('passes the empty message and plain prose', () => {
    expect(exceedsPreParseLimits('')).toBe(false);
    expect(exceedsPreParseLimits('Hello there.')).toBe(false);
  });

  it('passes a rich message: headings, a list, links, emphasis, a table, a code block, a log', () => {
    const table = ['| a | b |', '| - | - |', ...Array.from({ length: 20 }, (_, n) => `| row ${n} | [x](y) |`)].join(
      '\n',
    );
    const code = [`${FENCE}ts`, ...Array.from({ length: 30 }, (_, n) => `const v${n} = list[${n}];`), FENCE].join('\n');
    const log = Array.from({ length: 20 }, (_, n) => `[12:00:${n}] [INFO] step ${n} done`).join('\n');
    const text = [
      '# Title',
      'A **bold** and an *italic* word, a [link](https://example.com) and `code`.',
      '- one\n- two\n- three',
      table,
      code,
      log,
    ].join('\n\n');
    expect(exceedsPreParseLimits(text)).toBe(false);
    expect(readMessage(text, 'p-')).not.toBeNull();
  });
});

describe('what the reader gets', () => {
  const draw = async (text: string) => {
    const tree = inShell(
      <ReferenceSurfaceProvider surface={fixture().surface}>
        <HypermediaProse text={text} />
      </ReferenceSurfaceProvider>,
    ) as ReactNode;
    const mounted = await mount(tree as never);
    await interact(() => Promise.resolve());
    return mounted;
  };

  it('readMessage answers null over a limit and a document at it', () => {
    expect(readMessage(times('[a](b) ', messageOpeners / 2 + 1), 'p-')).toBeNull();
    expect(readMessage(times('[a](b) ', messageOpeners / 2), 'p-')).not.toBeNull();
  });

  it('readMessage does not apply the limits to a FILE: the worker budget and the cap decide', () => {
    const over = times('[a](b) ', messageOpeners / 2 + 1);
    expect(readMessage(over, 'p-', false, undefined, true)).not.toBeNull();
    expect(readMessage(over, 'p-', false, undefined, false)).toBeNull();
  });

  it('says in one line why a FILE over the author cap is plain text, and says nothing for a chat message', async () => {
    const big = `# Big\n\n${'x'.repeat(300_001)}`;
    const file = await mount(
      inShell(
        <ReferenceSurfaceProvider surface={fixture().surface}>
          <HypermediaProse text={big} fileKey="file:BIG.md" />
        </ReferenceSurfaceProvider>,
      ) as never,
    );
    expect(file.container.querySelector('[data-fy-plain-note]')?.textContent).toBe(
      'Too large to format. Shown as text.',
    );
    expect(file.container.querySelector('pre.fy-hm-plain')?.textContent).toBe(big);
    await file.unmount();
    const chat = await mount(
      inShell(
        <ReferenceSurfaceProvider surface={fixture().surface}>
          <HypermediaProse text={big} />
        </ReferenceSurfaceProvider>,
      ) as never,
    );
    expect(chat.container.querySelector('[data-fy-plain-note]')).toBeNull();
    await chat.unmount();
  });

  it('shows the whole message as text, with the note, and nothing drawn', async () => {
    const text = `# Not a heading\n\n${times('[a](b) ', messageOpeners / 2 + 1)}`;
    const { container, unmount } = await draw(text);
    expect(container.querySelector('pre.fy-hm-plain')?.textContent).toBe(text);
    expect(container.querySelector('[data-fy-plain-note]')?.textContent).toBe(PLAIN_TEXT_NOTE);
    expect(PLAIN_TEXT_NOTE).toBe('shown as plain text');
    expect(container.querySelector('.dh-doc, a, h1')).toBeNull();
    await unmount();
  });

  it('shows markup as text, never as HTML', async () => {
    const text = `<b id="x">${times('*a ', messageEmphasisRuns + 1)}</b>`;
    const { container, unmount } = await draw(text);
    expect(container.querySelector('pre.fy-hm-plain')?.textContent).toBe(text);
    expect(container.querySelector('b, [id="x"]')).toBeNull();
    await unmount();
  });

  it('draws a long design page: its headings, its tree, its table and its links, with no note', async () => {
    const { container, unmount } = await draw(DESIGN);
    expect(container.querySelector('pre.fy-hm-plain')).toBeNull();
    expect([...container.querySelectorAll('h1, h2')].map(each => each.textContent?.replace(/^#/u, ''))).toEqual([
      'The garden plan',
      'Tables',
      'Flow',
    ]);
    expect(container.querySelectorAll('tbody tr')).toHaveLength(NAMES.length);
    expect(container.querySelectorAll('a[href="https://example.com"]')).toHaveLength(60);
    expect(container.querySelector('[data-fy-plain-note]')).toBeNull();
    await unmount();
  });

  it('shows a message over the size cap as text WITHOUT the note, as before', async () => {
    const { container, unmount } = await draw(`${times('a', 300_001)}`);
    expect(container.querySelector('pre.fy-hm-plain')).not.toBeNull();
    expect(container.querySelector('[data-fy-plain-note]')).toBeNull();
    await unmount();
  });
});

// The speed half (a 300 KB message checked in under 20 ms) is `tests/perf/app/hypermedia/pre-parse-limits.test.ts`.
