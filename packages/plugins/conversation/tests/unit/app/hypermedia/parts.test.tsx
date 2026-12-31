/**
 * r12 H4 — the parts a message draws, under our policy. Drawn for real in happy-dom over a fake reference surface; the
 * Chromium evidence (CSP, Trusted Types, the real sinks, WebGL) is `hypermedia-csp.visual.test.ts`.
 */
import { describe, expect, it } from 'bun:test';
import { type ReferenceSurface, ReferenceSurfaceProvider } from '@ferretry/app';
import { interact, mount, must, settleUntil } from '@ferretry/app/testing';
import { resolve } from 'node:path';
import type { ReactNode } from 'react';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { ProvidedProse } from '../../../../app/hypermedia/provided-prose.tsx';
import { FEW } from '../../../../app/render/diagram-door.tsx';
import { fixture, inShell } from './surface-fixture.tsx';

const FENCE = '`'.repeat(3);
const fence = (info: string, ...body: readonly string[]): string => [`${FENCE}${info}`, ...body, FENCE].join('\n');
const llm = (...body: readonly string[]): string => [':::llm', ...body, ':::'].join('\n');
const disclosures = (root: ParentNode): Element[] => [...root.querySelectorAll('details[data-fy-llm-only]')];

/** A surface whose fences record what they were asked to draw (the mermaid slot's one door), and draw a marker. */
const surfaceWith = (drawn: string[]): ReferenceSurface => {
  const f = fixture();
  return {
    ...f.surface,
    fences: {
      draw: ({ node }): ReactNode => {
        // The fence node holds one `<code>` element with one text child: the body the reader would read.
        const code = node?.children?.[0] as { children?: readonly { value?: string }[] } | undefined;
        drawn.push((code?.children?.[0]?.value ?? '').replace(/\n$/u, ''));
        return <div data-fy-render-type="mermaid">drawn</div>;
      },
    },
  };
};

const draw = async (text: string, surface = fixture().surface) => {
  const tree = inShell(
    <ReferenceSurfaceProvider surface={surface}>
      <HypermediaProse text={text} />
    </ReferenceSurfaceProvider>,
  ) as ReactNode;
  const mounted = await mount(tree as never);
  await interact(() => Promise.resolve());
  return mounted;
};

describe('the parts a message draws', () => {
  it('draws a file tree, an editor, a tier list, an alignment grid as Durian parts (tabs and rows: held-fences.test.tsx)', async () => {
    const text = [
      fence('filetree', 'app/', '  main.ts  (new)'),
      fence('editor', 'file: a.ts', '---', 'const a = 1;'),
      fence('tierlist', 'S: [a, b]', 'A: [c]'),
      fence('alignment', 'x: [low, high]', 'y: [cheap, dear]', 'items:', '  - name: one', '    at: [0.2, 0.7]'),
    ].join('\n\n');
    const { container, unmount } = await draw(text);
    const parts = [...container.querySelectorAll('.dh-doc [data-dh-part]')].map(p => p.getAttribute('data-dh-part'));
    expect(parts).toContain('filetree');
    expect(container.querySelector('[data-dh-missing]')).toBeNull();
    await unmount();
  });

  it('colours a code block of a language that comes late (Kotlin), while its text stands from the start', async () => {
    const { container, unmount } = await draw(fence('kotlin', 'val answer = 42'));
    const code = () => must(container.querySelector('.code-block code'), 'the code');
    expect(code().textContent).toBe('val answer = 42');
    await settleUntil(() => code().querySelector('.hljs-number') !== null, 'the colours of the block', interact);
    expect(code().textContent).toBe('val answer = 42');
    await unmount();
  });

  it('does not draw a code walk: it is the text an LLM reads, with no part and no error', async () => {
    const { container, unmount } = await draw(
      fence('codewalk', '- file: src/api.ts', '  note: the entry point'),
      fixture().surface,
    );
    expect(container.querySelector('.dh-doc .cw, .dh-doc [data-dh-part="codewalk"] .cw')).toBeNull();
    expect(container.querySelector('.dh-error')).toBeNull();
    await unmount();
  });
});

describe('an author’s :::llm text is the disclosure beside a part, never the part’s own text (C7)', () => {
  for (const [name, part] of [
    ['filetree', fence('filetree', 'app/', '  main.ts')],
    ['tierlist', fence('tierlist', 'S: [a]')],
    ['tabs', [':::tabs', '#### A', 'one', '#### B', 'two', ':::'].join('\n')],
    ['chart', fence('chart', 'kind: bar', 'x: [a, b]', 'series:', '  - name: s', '    data: [1, 2]')],
    ['codewalk', fence('codewalk', '- file: src/api.ts', '  note: entry')],
  ] as const)
    it(`${name}: shown collapsed as "LLM-only text", and not poured into a fallback box`, async () => {
      const { container, unmount } = await draw([part, '', llm(`About the ${name}.`)].join('\n'));
      const [only, ...rest] = disclosures(container);
      expect(rest).toEqual([]);
      expect((only as HTMLDetailsElement).open).toBe(false);
      expect(only?.querySelector('summary')?.textContent).toBe('LLM-only text');
      expect(only?.querySelector('pre')?.textContent).toBe(`About the ${name}.`);
      // The author's text is nowhere else: not in a `pre[data-dh-missing]` standing in for the part.
      expect(container.querySelector('pre[data-dh-missing]')?.textContent ?? '').not.toContain(`About the ${name}.`);
      await unmount();
    });
});

describe('a mermaid part is drawn by our renderer', () => {
  const diagram = fence('mermaid', 'flowchart LR', '  A --> B');

  it('hands each step to the one fy-render door as a mermaid block, and draws what that returns', async () => {
    const asked: string[] = [];
    const { container, unmount } = await draw(diagram, surfaceWith(asked));
    expect(asked).toEqual(['type: mermaid\nalt: Mermaid diagram\n---\nflowchart LR\n  A --> B']);
    expect(container.querySelectorAll('[data-fy-render-type="mermaid"]').length).toBe(1);
    // Durian's own mermaid library is not in the page: its host-drawn part says so.
    expect(container.querySelector('[data-dh-mermaid="host"]')).not.toBeNull();
    expect(container.querySelector('[data-mermaid]')).toBeNull();
    await unmount();
  });

  it('starts a step only when it is first shown (a stepped diagram is not a frame per step)', async () => {
    const asked: string[] = [];
    const steps = fence(
      'mermaid',
      'flowchart LR',
      '%% @step First arrow',
      '  A --> B',
      '%% @step Second arrow',
      '  B --> C',
    );
    const { container, unmount } = await draw(steps, surfaceWith(asked));
    expect(asked.length).toBe(1);
    expect(asked[0]).toContain('alt: First arrow');
    expect(asked[0]).toContain('A --> B');
    const next = must(container.querySelector<HTMLButtonElement>('.dg .btn-go:not(:disabled)'), 'the next-step button');
    await interact(() => next.click());
    expect(asked.length).toBe(2);
    expect(asked[1]).toContain('B --> C');
    await unmount();
  });

  it('keeps a step title on ONE header line, so it cannot add a header of its own', async () => {
    const asked: string[] = [];
    const { unmount } = await draw(
      fence('mermaid', 'flowchart LR', '%% @step Then alt: other', '  A --> B'),
      surfaceWith(asked),
    );
    for (const body of asked) expect(body.split('\n').filter(line => line.startsWith('alt:')).length).toBe(1);
    await unmount();
  });

  it('shows the source as code when the surface lent no fences (a reader outside a ferret)', async () => {
    const { container, unmount } = await draw(diagram, fixture().surface);
    expect(container.querySelector('.fy-hm-mermaid-source')?.textContent).toBe('flowchart LR\n  A --> B');
    expect(container.querySelector('svg.mermaid, .dh-doc [data-mermaid] svg')).toBeNull();
    await unmount();
  });
});

describe('only the strict entry of Durian reaches the app', () => {
  /**
   * `durian-markdown/react` (the full entry) brings every part Durian has, with the libraries each loads. The app imports the core, the
   * strict entry, the stylesheets and the lists of parts the builds cut down to ours (`partList` in `vite-durian.ts`), and nothing else:
   * a new import of any other entry is this test failing, and a review.
   */
  const ALLOWED = new Set([
    'durian-markdown',
    'durian-markdown/react/parts',
    'durian-markdown/react/strict',
    'durian-markdown/styles.css',
    // The drawings that come with a chunk of their own (`app/hypermedia/late-parts.tsx`): our builds cut this entry down to them.
    'durian-markdown/react',
    'durian-markdown/late-styles.css',
    'durian-markdown/react/chart',
    'durian-markdown/chart-styles.css',
    // The animation's lazy chunk (`app/hypermedia/late-animation.tsx`), with the sheets of its stage.
    'durian-markdown/react/animation',
    'durian-markdown/animation-styles.css',
    // The diagrams' lazy chunk (`app/hypermedia/late-diagram.tsx`): two files the package names no entry for, and their sheet.
    'durian-markdown/react/diagram',
    'durian-markdown/scene',
    'durian-markdown/diagram-styles.css',
    // The diff viewer's lazy chunk (`app/hypermedia/md-diff.tsx`): the model, the view, and its own sheet.
    'durian-markdown/diff',
    'durian-markdown/diff/view',
    'durian-markdown/diff-styles.css',
    // The package's own code block, for the code of a rendered diff that is no diagram (`app/hypermedia/md-diff-code.tsx`).
    'durian-markdown/react/markdown',
  ]);
  const SPECIFIER = /(?:from|import\()\s*['"](durian-markdown[^'"]*)['"]/gu;
  const roots = ['app', 'tests'].map(folder => resolve(import.meta.dir, '../../../..', folder));
  const sourcesOf = (folder: string): string[] =>
    [...new Bun.Glob('**/*.{ts,tsx}').scanSync({ cwd: folder, absolute: true })].filter(
      path => !path.includes('/node_modules/'),
    );

  it('imports no other entry of the package, in any source or test of the Conversation plugin', async () => {
    const bad: string[] = [];
    for (const folder of roots)
      for (const path of sourcesOf(folder)) {
        const text = await Bun.file(path).text();
        for (const match of text.matchAll(SPECIFIER))
          if (!ALLOWED.has(match[1] ?? '')) bad.push(`${path.split('/plugins/conversation/')[1]}: ${match[1]}`);
      }
    expect(bad).toEqual([]);
  });

  it('asks for the full entry in the one module that is loaded late', async () => {
    const folder = roots[0] ?? '';
    const asks = await Promise.all(
      sourcesOf(folder).map(async path =>
        (await Bun.file(path).text()).includes("from 'durian-markdown/react'") ? [path] : [],
      ),
    );
    expect(asks.flat().map(path => path.slice(folder.length))).toEqual(['/hypermedia/late-parts.tsx']);
  });
});

// A page that does NOT ask for illustrations is drawn with no door (`WorkProse` removes `fences`): this is the surface it has, and
// what `fy agenda guide` says such text shows as plain text stands on these rows. A page that asks is the describe at the end.
describe('a surface with no door draws no diagram, chart, picture or HTML', () => {
  const noDoor = (): ReferenceSurface => {
    const { fences: _door, ...rest } = surfaceWith([]);
    return rest;
  };

  it('shows a mermaid fence as its source, never as a diagram', async () => {
    const { container, unmount } = await draw(fence('mermaid', 'flowchart LR', '  A --> B'), noDoor());
    expect(container.querySelector('[data-fy-render-type]')).toBeNull();
    expect(must(container.querySelector('.fy-hm-mermaid-source code'), 'the source').textContent).toContain('A --> B');
    await unmount();
  });

  it('shows an fy-render chart, a chart fence that is no chart and an animation with one step as code', async () => {
    const text = [
      fence('fy-render', 'type: chart', 'alt: costs', '---', '{kind: bar}'),
      fence('chart', 'kind: bar'),
      fence('animation', 'box a "a"', '@step One'),
    ].join('\n\n');
    const { container, unmount } = await draw(text, noDoor());
    expect(container.querySelector('[data-fy-render-type]')).toBeNull();
    expect(container.querySelector('canvas, svg[data-chart]')).toBeNull();
    expect(container.textContent).toContain('type: chart');
    expect(container.textContent).toContain('kind: bar');
    await unmount();
  });

  it('shows a Markdown image as its words and raw HTML as text', async () => {
    const { container, unmount } = await draw(
      '![a pie](https://example.com/p.png)\n\n<b>bold</b> <script>1</script>',
      noDoor(),
    );
    expect(container.querySelector('img, b, script')).toBeNull();
    expect(container.textContent).toContain('a pie');
    expect(container.textContent).toContain('<b>');
    await unmount();
  });
});

// A page that asks (`illustrations`) is lent the narrower door by Conversation's view: a diagram draws there, and every other
// kind of page keeps it as code (the rows above).
describe('a page that asks to draw illustrations', () => {
  const noDoor = (): ReferenceSurface => {
    const { fences: _door, ...rest } = surfaceWith([]);
    return rest;
  };
  const page = async (text: string, illustrations: boolean) => {
    const tree = inShell(
      <ReferenceSurfaceProvider surface={noDoor()}>
        <ProvidedProse text={text} {...(illustrations ? { illustrations } : {})} />
      </ReferenceSurfaceProvider>,
    ) as ReactNode;
    const mounted = await mount(tree as never);
    await interact(() => Promise.resolve());
    return mounted;
  };
  const diagram = fence('mermaid', 'flowchart LR', '  A --> B');
  const picture = fence('fy-render', 'type: image', 'alt: tracker', 'src: https://example.com/p.png', '---');

  it('draws a mermaid fence through the page door', async () => {
    const { container, unmount } = await page(diagram, true);
    expect(container.querySelector('.fy-hm-mermaid-source')).toBeNull();
    expect(container.querySelector('[data-fy-render-type="mermaid"]')).not.toBeNull();
    await unmount();
  });

  const strange = async (text: string, illustrations: true | 'diagrams', strangers = true) => {
    const tree = inShell(
      <ReferenceSurfaceProvider surface={noDoor()}>
        <ProvidedProse
          illustrations={illustrations}
          {...(strangers ? { strangers: { standIn: <em>by itself</em> } } : {})}
          text={text}
        />
      </ReferenceSurfaceProvider>,
    ) as ReactNode;
    const mounted = await mount(tree as never);
    await interact(() => Promise.resolve());
    return mounted;
  };

  it('keeps it as source in a text of strangers, also when the page asks', async () => {
    const { container, unmount } = await strange(diagram, true);
    expect(container.querySelector('.fy-hm-mermaid-source code')).not.toBeNull();
    expect(container.querySelector('[data-fy-render-type]')).toBeNull();
    await unmount();
  });

  it('draws a few of the diagrams of such texts by itself, over all of them, and each one more when it is asked for', async () => {
    const many = Array.from({ length: FEW }, (_, at) => fence('mermaid', 'flowchart LR', `  A${at} --> B`)).join(
      '\n\n',
    );
    const drawn = (root: Element) => root.querySelectorAll('[data-fy-render-type="mermaid"]').length;
    const first = await strange(many, 'diagrams');
    expect([drawn(first.container), first.container.querySelector('[data-diagram-waits]')]).toEqual([FEW, null]);
    const second = await strange(`${diagram}\n\n${diagram}`, 'diagrams', false);
    expect(drawn(second.container)).toBe(0);
    expect(second.container.querySelector('[data-diagram-waits="diagram"] code')?.textContent).toContain('A --> B');
    // The picture comes where it was pressed.
    expect(second.container.querySelector('[data-diagram-waits]')?.firstElementChild?.tagName).toBe('BUTTON');
    await interact(() => (second.container.querySelector('[data-diagram-waits] button') as HTMLButtonElement).click());
    expect([drawn(second.container), second.container.querySelectorAll('[data-diagram-waits]').length]).toEqual([1, 1]);
    await second.unmount();
    await first.unmount();
    // The places are free again.
    const third = await strange(diagram, 'diagrams');
    expect(drawn(third.container)).toBe(1);
    await third.unmount();
  });

  it('draws a diagram and a chart, and nothing else, in a text that anybody may have written', async () => {
    const chart = fence(
      'fy-render',
      'type: chart',
      'alt: a bar',
      '---',
      '{kind: bar, x: [a], series: [{name: s, data: [1]}]}',
    );
    const others = [
      fence('fy-render', 'type: svg', 'alt: a box', '---', '<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>'),
      fence('fy-render', 'type: html', 'alt: a button', '---', '<b>Approve</b>'),
      fence(
        'fy-render',
        'type: lottie',
        'alt: moves',
        '---',
        '{"v":"5.7.0","fr":30,"ip":0,"op":30,"w":10,"h":10,"layers":[]}',
      ),
      picture,
    ];
    for (const strangers of [true, false]) {
      for (const [text, type] of [
        [diagram, 'mermaid'],
        [chart, 'chart'],
      ] as const) {
        const { container, unmount } = await strange(text, 'diagrams', strangers);
        expect(container.querySelector('[data-fy-render-type]')?.getAttribute('data-fy-render-type')).toBe(type);
        await unmount();
      }
      for (const text of others) {
        const { container, unmount } = await strange(text, 'diagrams', strangers);
        expect(container.querySelector('[data-fy-render-type], img')).toBeNull();
        expect(container.textContent).toContain('type: ');
        await unmount();
      }
    }
  });

  it('keeps a mermaid fence as source on a page that did not ask', async () => {
    const { container, unmount } = await page(diagram, false);
    expect(container.querySelector('.fy-hm-mermaid-source code')).not.toBeNull();
    await unmount();
  });

  it('keeps a picture named by an https address as code even when it asks', async () => {
    const { container, unmount } = await page(picture, true);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('src: https://example.com/p.png');
    await unmount();
  });
});
