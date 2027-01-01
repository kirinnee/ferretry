/** D — the rendered diff IS Durian's viewer: its frame, its controls, its parts drawn in both versions; nothing a stranger's text names is asked for. */
import { describe, expect, it } from 'bun:test';
import { interact, mount, must, ShellContext, WithViewPlace } from '@ferretry/app/testing';
import MarkdownDiff from '../../../../app/hypermedia/md-diff.tsx';
import { LONG_DIFF_CHARACTERS } from '../../../../app/hypermedia/md-diff-options.ts';

const OURS = <p data-own-view="">our view</p>;
const draw = async (oldText: string | undefined, newText: string | undefined, mode?: 'split' | 'unified') =>
  await mount(<MarkdownDiff fallback={OURS} mode={mode} newText={newText} oldText={oldText} trust="stranger" />);
const fence = (opening: string, ...body: string[]): string => ['```' + opening, ...body, '```', ''].join('\n');
const side = (root: Element, name: 'old' | 'new'): Element =>
  must(root.querySelector(`.dh-cell[data-side="${name}"]`), `the ${name} version`);

describe('the rendered diff is the viewer of the package', () => {
  it('stands with its own head and all of its controls: Rendered or Raw, Unified or Split', async () => {
    const { container, unmount } = await draw('# The old beds\n', '# The beds\n');
    expect(container.querySelectorAll('.dh-diff')).toHaveLength(1);
    expect(container.querySelector('.dh-stats')?.textContent).toBe('1 changed');
    const controls = [...container.querySelectorAll<HTMLElement>('.dh-ctl button')];
    expect(controls.map(each => each.textContent)).toEqual(['Rendered', 'Raw', 'Unified', 'Split']);
    expect(controls.filter(each => each.closest('[hidden]') !== null)).toEqual([]);
    expect(container.querySelector('.dh-del')?.textContent).toContain('old');
    expect(container.querySelector('[data-own-view]')).toBeNull();
    await interact(() => must(controls[1], 'Raw').click());
    expect(container.querySelector('.dh-diff')?.getAttribute('data-view')).toBe('raw');
    await unmount();
  });

  it('begins in one column when that was chosen for every diff, and else lays itself out', async () => {
    const chosen = await draw('one\n', 'two\n', 'unified');
    expect(chosen.container.querySelector('.dh-diff')?.getAttribute('data-want')).toBe('unified');
    await chosen.unmount();
    const own = await draw('one\n', 'two\n');
    expect(own.container.querySelector('.dh-diff')?.getAttribute('data-want')).toBe('auto');
    await own.unmount();
  });

  it('says light or dark on its own box, which its stylesheet and its parts read', async () => {
    const { container, unmount } = await draw('one\n', 'two\n');
    expect(container.querySelector('.fy-dh12')?.getAttribute('data-theme')).toBe('light');
    await unmount();
  });
});

describe('a part of a changed file is drawn in both versions', () => {
  // Each kind's own element: a part shown as its words is a `.dh-fallback`.
  const PARTS: readonly (readonly [name: string, before: string, after: string, drawn: string])[] = [
    ['filetree', fence('filetree', 'beds/', '  roses.md'), fence('filetree', 'beds/', '  beans.md'), '.fx-list'],
    ['terminal', fence('terminal', '$ water roses'), fence('terminal', '$ water beans'), '.term'],
    ['timeline', fence('timeline', '2026-03 Seeds'), fence('timeline', '2026-04 Seeds'), '[data-dh-part="timeline"]'],
    ['stats', fence('stats', 'Beds "3"'), fence('stats', 'Beds "4"'), '[data-dh-part="stats"]'],
    ['math', fence('math', 'a + b'), fence('math', 'a + c'), '[data-dh-part="math"]'],
    [
      'chart',
      fence('chart', 'kind: bar', 'x: { values: [a] }', 'series:', '  - data: [1]'),
      fence('chart', 'kind: bar', 'x: { values: [a] }', 'series:', '  - data: [2]'),
      '[data-dh-part="chart"]',
    ],
  ];
  for (const [name, before, after, drawn] of PARTS)
    it(name, async () => {
      const { container, unmount } = await draw(before, after);
      for (const version of ['old', 'new'] as const)
        expect(side(container, version).querySelector(drawn), `${name}, ${version}`).not.toBeNull();
      expect(container.querySelector('.dh-fallback, .dh-error')).toBeNull();
      await unmount();
    });

  it('and a word that names no part is the package’s own code, line by line', async () => {
    const { container, unmount } = await draw(
      fence('mermaid', 'flowchart LR', '  A --> Beans') + '\n' + fence('ts', 'const a = 1;'),
      fence('mermaid', 'flowchart LR', '  A --> Leeks') + '\n' + fence('ts', 'const a = 1;'),
    );
    expect(container.querySelector('.dh-mermaid, iframe')).toBeNull();
    for (const word of ['Beans', 'Leeks']) expect(container.textContent).toContain(word);
    expect(container.querySelector('.code-block .ch-pre')?.textContent).toContain('const a = 1;');
    await unmount();
  });
});

describe('what a text of strangers may not do', () => {
  it('names a video, a picture or a script and nothing is asked for or run', async () => {
    const text = (word: string): string =>
      [
        `The ${word} book.`,
        '',
        '![the plan](https://example.com/beds.png)',
        '',
        fence(`video src="https://example.com/${word}.mp4" title="The pump"`),
        fence(`gallery`, `https://example.com/${word}.jpg "A bed"`),
        `<img src="https://example.com/x.png"><script>window.__ran = 1</script>`,
        '',
      ].join('\n');
    const { container, unmount } = await draw(text('old'), text('new'));
    expect(container.querySelector('[src], iframe, script, object, embed')).toBeNull();
    await unmount();
  });

  it('a link says where it goes and is ours', async () => {
    const { container, unmount } = await draw(undefined, 'Read [the book](https://example.com/book).\n');
    const link = must(container.querySelector('a[href="https://example.com/book"]'), 'the link');
    expect(link.hasAttribute('data-gh-link')).toBe(true);
    await unmount();
  });
});

describe('a link that a part draws itself', () => {
  const FILE = 'https://example.com/seeds.csv';
  const downloads = (name: string): string => fence('downloads', `${FILE} "${name}" 2 KB`);

  it('the Download of a file at an address goes the app’s own way of opening links, and not over the app', async () => {
    const opened: (string | undefined)[] = [];
    const provision = {
      activate: (click: Event, target: { readonly href: string | undefined }) => {
        opened.push(target.href);
        click.preventDefault();
        return true;
      },
      open: () => {},
      sheet: null,
      destination: () => 'in-app',
    };
    const shell = { runtime: { subscribe: () => () => {}, linkProvision: () => provision } };
    const { container, unmount } = await mount(
      <ShellContext value={shell as never}>
        <WithViewPlace place={{ daemon: 'd1', machine: 'garden' } as never}>
          <MarkdownDiff fallback={OURS} newText={downloads('The seeds')} oldText="" trust="stranger" />
        </WithViewPlace>
      </ShellContext>,
    );
    const link = must(container.querySelector<HTMLAnchorElement>('a[download]'), 'the Download');
    const press = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    await interact(() => link.dispatchEvent(press));
    expect(opened).toEqual([FILE]);
    expect(press.defaultPrevented).toBe(true);
    await unmount();
  });

  it('where nothing takes the press it opens beside the app; a file the page made itself is saved', async () => {
    const { container, unmount } = await draw('', downloads('The seeds'));
    const link = must(container.querySelector<HTMLAnchorElement>('a[download]'), 'the Download');
    // The test page follows no link: only what the browser would be told is read.
    container.addEventListener('click', event => event.preventDefault());
    await interact(() => link.click());
    expect([link.target, link.rel]).toEqual(['_blank', 'noopener noreferrer']);
    const made = document.createElement('a');
    made.href = 'blob:https://example.com/1';
    made.download = 'copy.pdf';
    must(container.querySelector('.dh-cell'), 'a cell').append(made);
    await interact(() => made.click());
    expect(made.target).toBe('');
    await unmount();
  });
});

describe('the work of a part', () => {
  it('is capped as for a text nobody reviewed: a chart of 1,500 values is not read, and says the limit', async () => {
    const chart = fence('chart', 'type: bar', `data: [${Array.from({ length: 1_500 }, () => 1).join(', ')}]`);
    const { container, unmount } = await draw(undefined, chart);
    expect(container.textContent).toContain('the limit is 1,000');
    await unmount();
  });
});

describe('the length of the text', () => {
  it('draws our own view and says why, for one very long line, without drawing the viewer', async () => {
    const { container, unmount } = await draw('old\n', `${'word '.repeat(LONG_DIFF_CHARACTERS / 5)}\n`);
    expect(container.querySelector('[data-md-diff-capped]')?.textContent).toContain(
      'a line of more than 100,000 characters',
    );
    expect(container.querySelector('[data-own-view]')).not.toBeNull();
    expect(container.querySelector('[data-md-diff]')).toBeNull();
    await unmount();
  });

  it('compares the whole of a long file: says so first, then the one change with its own line, the rest folded', async () => {
    const beds = Array.from(
      { length: 300 },
      (_, bed) => `Bed ${bed}. ${'The beans climb over the wall. '.repeat(20)}\n`,
    );
    const before = beds.join('\n');
    const after = before.replace('Bed 150. The beans', 'Bed 150. The roses');
    expect(before.length + after.length).toBeGreaterThan(LONG_DIFF_CHARACTERS);
    const { container, unmount } = await draw(before, after, 'unified');
    expect(container.textContent).toBe('Comparing a long file. This can take some seconds.');
    await interact(async () => {
      // The frame that draws the words, and the task behind it.
      await new Promise(done => requestAnimationFrame(() => setTimeout(done, 1)));
    });
    expect(container.querySelector('[data-md-diff-comparing], [data-own-view]')).toBeNull();
    expect(container.querySelector('.dh-stats')?.textContent).toBe('1 changed');
    expect(container.querySelector('.dh-ins')?.textContent).toContain('roses');
    expect(container.querySelector('.dh-tint-ins')?.getAttribute('data-src-new')).toBe('301-301');
    expect([...container.querySelectorAll('.dh-gap-btn')].map(each => each.textContent)).toEqual([
      '148 unchanged blocks',
      '147 unchanged blocks',
    ]);
    await unmount();
  }, 30_000);
});
