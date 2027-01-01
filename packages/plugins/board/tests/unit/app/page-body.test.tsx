import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, mount, type Mounted } from '@ferretry/app/testing';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { PageBody, type PageStands } from '../../../app/views/detail/page-body.tsx';
import { useEffect, useRef } from 'react';
import { type PagePictures, type PictureRead, usePagePictures } from '../../../app/hooks/use-page-pictures.ts';
import type { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { THIS_MACHINE } from '../../../app/lib/machine.ts';
import type { DesignPart, DesignPicture } from '../../../contract/index.ts';
import { flush } from './board-support.ts';

ensureDom();
let view: Mounted | null = null;
// The page of these tests says "load" of a picture the moment it has an address. Here it is said by the row, when it is time.
const pictureEvent = HTMLImageElement.prototype.dispatchEvent;
const putBack = rememberOwn(HTMLImageElement.prototype, 'dispatchEvent');
let mine: Event | null = null;
beforeEach(() => {
  HTMLImageElement.prototype.dispatchEvent = function (event) {
    return event === mine ? pictureEvent.call(this, event) : true;
  };
});
afterEach(async () => {
  putBack();
  await view?.unmount();
  view = null;
});

const FENCE = '```';
const DRAWING = `${FENCE}state title="The bed"\ndry -> wet "rain"\nwet -> dry\n${FENCE}`;
const picture = (path: string, type: DesignPicture['type'] = 'png'): DesignPicture => ({
  path,
  sha: path.replaceAll(/[^a-f0-9]/gu, '0').padEnd(64, '0'),
  bytes: 3000,
  type,
});
const BED = picture('pictures/bed.png');
const PLAN = picture('pictures/plan.svg', 'svg');
const svg = (inner: string): PictureRead => ({
  kind: 'picture',
  type: 'svg',
  base64: btoa(`<svg xmlns="http://www.w3.org/2000/svg">\n${inner}\n</svg>\n`),
});

const show = async (
  markdown: string,
  {
    waits = true,
    reads = {},
  }: { readonly waits?: boolean; readonly reads?: Readonly<Record<string, PictureRead>> } = {},
) => {
  const told: PageStands[] = [];
  const asked: string[] = [];
  let retried = 0;
  const pictures: PagePictures = {
    pictures: [BED, PLAN],
    read: sha => reads[sha],
    want: sha => {
      asked.push(sha);
      return () => undefined;
    },
    retry: () => {
      retried += 1;
    },
  };
  view = await mount(
    <PageBody
      docKey="task:F1:a:1"
      live={{}}
      markdown={markdown}
      onStands={stands => told.push(stands)}
      pictures={pictures}
      waits={waits}
    />,
  );
  await interact(flush);
  return { root: view.container, told, asked, retried: () => retried };
};
const fire = async (element: Element | null, type: string): Promise<void> => {
  if (element === null) throw new Error(`nothing to send ${type} to`);
  await interact(async () => {
    mine = new Event(type, { bubbles: type === 'click' });
    element.dispatchEvent(mine);
    await flush();
  });
};

it('draws slanted words slanted, and the yes still waits for every sign of the text', async () => {
  const { root, told } = await show('The shed keeps the _old_ hose, *not* moss_green or __init__.');
  expect([...root.querySelectorAll('em')].map(each => each.textContent)).toEqual(['old', 'not']);
  expect(root.textContent).toContain('keeps the old hose, not moss_green or __init__.');
  expect(told.at(-1)).toEqual({ whole: true, missing: [], broken: [] });
});

describe('a drawing on a page of a design', () => {
  it('holds no yes back, and has its source a press away while the version waits too', async () => {
    const { root, told } = await show(`Before.\n\n${DRAWING}\n\nAfter.`);
    expect(root.querySelector('[data-page-drawing]')).not.toBeNull();
    const source = root.querySelector('[data-source]') as HTMLElement;
    expect(source.dataset.source).toBe('folded');
    // One small sign in the corner of the drawing, and no line of its own.
    expect(source.textContent).toBe('');
    expect(source.querySelector('button.fy-page-source__sign svg')).not.toBeNull();
    expect(told.at(-1)).toEqual({ whole: true, missing: [], broken: [] });
    await fire(source.querySelector('button'), 'click');
    // The word behind the block's mark is read there too.
    expect(source.textContent).toContain('state title="The bed"');
    expect(told.at(-1)).toEqual({ whole: true, missing: [], broken: [] });
  });

  it('has its source a press away when nobody is asked for a yes', async () => {
    const { root, told } = await show(DRAWING, { waits: false });
    const name = root.querySelector('.fy-page-source__sign');
    expect(name?.getAttribute('aria-label')).toBe('Source, 2 lines');
    expect(name?.getAttribute('aria-expanded')).toBe('false');
    expect(root.querySelector('[data-source]')?.textContent).not.toContain('dry -> wet');
    expect(told.at(-1)).toEqual({ whole: true, missing: [], broken: [] });
    await fire(name, 'click');
    expect(root.querySelector('[data-source="asked"]')?.textContent).toContain('dry -> wet');
    await fire(name, 'click');
    expect(root.querySelector('[data-source="folded"]')).not.toBeNull();
  });
});

it('draws a box for one reader once, also when a formula in it runs over the end of the box', async () => {
  const { root, told } = await show('Before.\n\n:::human\n\n$$\nx\n:::\n$$\n\nAfter.');
  const [box, ...more] = [...root.querySelectorAll('[data-page-for="human"]')];
  expect(more).toEqual([]);
  expect(box?.textContent).toContain('For people only');
  expect(box?.textContent).not.toContain('After.');
  expect((root.textContent ?? '').split('After.')).toHaveLength(2);
  expect((root.textContent ?? '').split('Before.')).toHaveLength(2);
  expect(told.at(-1)).toEqual({ whole: true, missing: [], broken: [] });
});

describe('a picture of a text that has none of its own', () => {
  it('goes to the reader that draws, with its words and its address under it, and holds no yes', async () => {
    const told: PageStands[] = [];
    view = await mount(
      <PageBody
        docKey="task:F1:spec:1"
        live={{}}
        markdown={'Before.\n\n![A dry bed](media:bed.png)'}
        onStands={stands => told.push(stands)}
        pictures={undefined}
        waits
      />,
    );
    await interact(flush);
    const place = view.container.querySelector('figure[data-page-file="media:bed.png"]');
    expect(place?.querySelector('figcaption')?.textContent).toBe('A dry bed media:bed.png');
    expect(place?.querySelector('.fy-seg')).not.toBeNull();
    expect(told.at(-1)).toEqual({ whole: true, missing: [], broken: [] });
  });
});

describe('a picture on a page of a design', () => {
  const LINE = '![A dry bed](pictures/bed.png)';
  it('is asked for, holds the yes until it is there, and has its words and its path under it', async () => {
    const waiting = await show(LINE);
    expect(waiting.asked).toEqual([BED.sha]);
    expect(waiting.root.textContent).toContain('Reading the picture…');
    expect(waiting.told.at(-1)?.whole).toBe(false);
    await view?.unmount();
    const { root, told, asked } = await show(LINE, {
      reads: { [BED.sha]: { kind: 'picture', type: 'png', base64: 'AAAA' } },
    });
    expect(asked).toEqual([]);
    const image = root.querySelector('img');
    expect(image?.getAttribute('src')).toBe('data:image/png;base64,AAAA');
    expect(root.querySelector('figcaption')?.textContent).toBe('A dry bed pictures/bed.png');
    expect(told.at(-1)?.whole).toBe(false);
    await fire(image, 'load');
    expect(told.at(-1)).toEqual({ whole: true, missing: [], broken: [] });
    expect(root.querySelector('[data-source]')).toBeNull();
  });

  it('holds the yes by its name when it cannot be drawn, or could not be read', async () => {
    const broken = await show(LINE, { reads: { [BED.sha]: { kind: 'picture', type: 'png', base64: 'AAAA' } } });
    await fire(broken.root.querySelector('img'), 'error');
    expect(broken.root.textContent).toContain('This picture cannot be drawn (3 KB).');
    expect(broken.root.textContent).toContain('pictures/bed.png');
    expect(broken.told.at(-1)).toEqual({ whole: false, missing: [], broken: ['pictures/bed.png'] });
    await view?.unmount();
    const lost = await show(LINE, { reads: { [BED.sha]: { why: 'the machine did not answer' } } });
    expect(lost.root.querySelector('[role="alert"]')?.textContent).toContain('the machine did not answer');
    expect(lost.told.at(-1)).toEqual({ whole: false, missing: ['pictures/bed.png'], broken: [] });
    await fire(lost.root.querySelector('[role="alert"] button'), 'click');
    expect(lost.retried()).toBe(1);
  });

  it('of an SVG file says while the version waits that it may hold words nobody sees, when it holds more than shapes', async () => {
    const line = '![The plan](pictures/plan.svg)';
    const words = { [PLAN.sha]: svg('<title>water at noon</title>') };
    const asked = await show(line, { reads: words });
    expect(asked.root.querySelector('img')?.getAttribute('src')).toStartWith('data:image/svg+xml;base64,');
    // The file is never part of the page itself.
    expect(asked.root.querySelector('title')).toBeNull();
    const says = asked.root.querySelector('[data-source="folded"] .fy-page-source__says');
    expect(says?.textContent).toBe('This picture may hold words it does not show.');
    expect(asked.root.textContent).not.toContain('water at noon');
    // The yes waits for the picture, and for no source.
    expect(asked.told.at(-1)?.whole).toBe(false);
    await fire(asked.root.querySelector('img'), 'load');
    expect(asked.told.at(-1)?.whole).toBe(true);
    await fire(says ?? null, 'click');
    expect(asked.root.querySelector('[data-source="asked"]')?.textContent).toContain('water at noon');
    await view?.unmount();
    const after = await show(line, { reads: words, waits: false });
    expect(after.root.querySelector('[data-source="folded"]')).not.toBeNull();
    expect(after.root.querySelector('.fy-page-source__says')).toBeNull();
    await view?.unmount();
    const shapes = await show(line, { reads: { [PLAN.sha]: svg('<path d="M0 0"/>') } });
    expect(shapes.root.querySelector('[data-source="folded"]')).not.toBeNull();
    expect(shapes.root.querySelector('.fy-page-source__says')).toBeNull();
    await fire(shapes.root.querySelector('img'), 'load');
    expect(shapes.told.at(-1)?.whole).toBe(true);
    // One that cannot be drawn is read as its text instead: that is what the yes is for then.
    await view?.unmount();
    const undrawn = await show(line, { reads: { [PLAN.sha]: svg('<path d="M0 0"/>') } });
    await fire(undrawn.root.querySelector('img'), 'error');
    expect(undrawn.root.querySelector('[data-source="open"]')?.textContent).toContain('M0 0');
    expect(undrawn.told.at(-1)).toEqual({ whole: true, missing: [], broken: [] });
  });
});

describe('the pictures of one version', () => {
  type Answer = (part: DesignPart | Error) => void;
  /** The hook over a store that answers when the row says so. */
  const watch = async (tops: Readonly<Record<string, number>>) => {
    const asked: string[] = [];
    const answers = new Map<string, Answer>();
    const store = {
      designPart: (_machine: unknown, _task: string, sha: string) =>
        new Promise<DesignPart>((resolve, reject) => {
          asked.push(sha);
          answers.set(sha, part => (part instanceof Error ? reject(part) : resolve(part)));
        }),
    } as unknown as DaemonBoardStore;
    const design = { task: 'F1', pictures: [] };
    let seen: PagePictures | undefined;
    const Page = () => {
      const pictures = usePagePictures(store, THIS_MACHINE, design);
      seen = pictures;
      const { want } = pictures;
      const box = useRef<HTMLDivElement>(null);
      useEffect(() => {
        const undo = [...(box.current?.children ?? [])].map(each => {
          const sha = (each as HTMLElement).dataset.sha ?? '';
          const top = tops[sha] ?? 0;
          each.getBoundingClientRect = () => ({ top, bottom: top + 100 }) as DOMRect;
          return want(sha, each);
        });
        return () => {
          for (const each of undo) each();
        };
      }, [want]);
      return (
        <div ref={box}>
          {Object.keys(tops).map(sha => (
            <i data-sha={sha} key={sha} />
          ))}
        </div>
      );
    };
    view = await mount(<Page />);
    await interact(flush);
    const say = async (sha: string, part: DesignPart | Error): Promise<void> =>
      await interact(async () => {
        answers.get(sha)?.(part);
        await flush();
      });
    return { asked, say, pictures: () => seen as PagePictures };
  };
  const PNG: DesignPart = { kind: 'picture', type: 'png', base64: 'AAAA' };

  it('come three at a time, the one nearest to the screen first', async () => {
    const far = window.innerHeight;
    const { asked, say, pictures } = await watch({
      last: far + 900,
      above: -500,
      here: 10,
      next: far + 50,
      later: far + 600,
    });
    expect(asked).toEqual(['here', 'next', 'above']);
    await say('next', PNG);
    expect(pictures().read('next')).toEqual(PNG);
    expect(asked.slice(3)).toEqual(['later']);
    await say('here', PNG);
    expect(asked.slice(4)).toEqual(['last']);
  });

  it('that could not be read say why, and are asked for again when somebody wants it', async () => {
    const { asked, say, pictures } = await watch({ a: 0, b: 200, c: 400 });
    await say('a', new Error('the machine did not answer'));
    await say('b', { kind: 'page', text: 'words' });
    await say('c', PNG);
    expect(pictures().read('a')).toEqual({ why: 'the machine did not answer' });
    expect(pictures().read('b')).toEqual({ why: 'it is a page, not a picture' });
    expect(asked).toEqual(['a', 'b', 'c']);
    await interact(async () => {
      pictures().retry();
      await flush();
    });
    expect(asked.slice(3)).toEqual(['a', 'b']);
    expect(pictures().read('c')).toEqual(PNG);
  });
});
