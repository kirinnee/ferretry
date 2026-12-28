import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, mount, type Mounted } from '@ferretry/app/testing';
import { PageBody, type PageStands } from '../../../app/views/detail/page-body.tsx';
import type { PagePictures, PictureRead } from '../../../app/hooks/use-page-pictures.ts';
import type { DesignPicture } from '../../../contract/index.ts';
import { flush } from './board-support.ts';

ensureDom();
let view: Mounted | null = null;
// The page of these tests says "load" of a picture the moment it has an address. Here it is said by the row, when it is time.
const pictureEvent = HTMLImageElement.prototype.dispatchEvent;
let mine: Event | null = null;
beforeEach(() => {
  HTMLImageElement.prototype.dispatchEvent = function (event) {
    return event === mine ? pictureEvent.call(this, event) : true;
  };
});
afterEach(async () => {
  HTMLImageElement.prototype.dispatchEvent = pictureEvent;
  await view?.unmount();
  view = null;
});

const FENCE = '```';
const DRAWING = `${FENCE}mermaid\nflowchart TD\n  a --> b\n  %% water at noon\n${FENCE}`;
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

describe('a drawing on a page of a design', () => {
  it('has its source open under it while the version waits, whole and with no way to fold it', async () => {
    const { root, told } = await show(`Before.\n\n${DRAWING}\n\nAfter.`);
    expect(root.querySelector('[data-page-drawing]')).not.toBeNull();
    const source = root.querySelector('[data-source]') as HTMLElement;
    expect(source.dataset.source).toBe('open');
    expect(source.textContent).toContain('Source, 3 lines');
    // What the drawing does not show is read here, and the word behind the block's mark too.
    expect(source.textContent).toContain('%% water at noon');
    expect(source.textContent).toContain('mermaid');
    expect(source.querySelector('.fy-page-source__name')?.tagName).toBe('P');
    expect(told.at(-1)).toEqual({ whole: true, missing: [] });
  });

  it('has its source a press away when nobody is asked for a yes', async () => {
    const { root, told } = await show(DRAWING, { waits: false });
    const name = root.querySelector('.fy-page-source__name');
    expect(name?.textContent).toBe('Source, 3 lines');
    expect(name?.getAttribute('aria-expanded')).toBe('false');
    expect(root.querySelector('[data-source]')?.textContent).not.toContain('water at noon');
    expect(told.at(-1)).toEqual({ whole: true, missing: [] });
    await fire(name, 'click');
    expect(root.querySelector('[data-source="asked"]')?.textContent).toContain('water at noon');
    await fire(name, 'click');
    expect(root.querySelector('[data-source="folded"]')).not.toBeNull();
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
    expect(told.at(-1)).toEqual({ whole: true, missing: [] });
    expect(root.querySelector('[data-source]')).toBeNull();
  });

  it('that cannot be drawn says so and holds nothing; one that could not be read holds the yes by its name', async () => {
    const broken = await show(LINE, { reads: { [BED.sha]: { kind: 'picture', type: 'png', base64: 'AAAA' } } });
    await fire(broken.root.querySelector('img'), 'error');
    expect(broken.root.textContent).toContain('This picture cannot be drawn (3 KB).');
    expect(broken.root.textContent).toContain('pictures/bed.png');
    expect(broken.told.at(-1)?.whole).toBe(true);
    await view?.unmount();
    const lost = await show(LINE, { reads: { [BED.sha]: { why: 'the machine did not answer' } } });
    expect(lost.root.querySelector('[role="alert"]')?.textContent).toContain('the machine did not answer');
    expect(lost.told.at(-1)).toEqual({ whole: false, missing: ['pictures/bed.png'] });
    await fire(lost.root.querySelector('[role="alert"] button'), 'click');
    expect(lost.retried()).toBe(1);
  });

  it('of an SVG file has its text open while the version waits only when it holds more than shapes', async () => {
    const line = '![The plan](pictures/plan.svg)';
    const words = { [PLAN.sha]: svg('<title>water at noon</title>') };
    const asked = await show(line, { reads: words });
    expect(asked.root.querySelector('img')?.getAttribute('src')).toStartWith('data:image/svg+xml;base64,');
    // The file is never part of the page itself.
    expect(asked.root.querySelector('title')).toBeNull();
    expect(asked.root.querySelector('[data-source="open"]')?.textContent).toContain('water at noon');
    expect(asked.root.querySelector('.fy-page-source__name')?.textContent).toBe('Source, 3 lines');
    await fire(asked.root.querySelector('img'), 'load');
    expect(asked.told.at(-1)?.whole).toBe(true);
    await view?.unmount();
    expect(
      (await show(line, { reads: words, waits: false })).root.querySelector('[data-source="folded"]'),
    ).not.toBeNull();
    await view?.unmount();
    const shapes = await show(line, { reads: { [PLAN.sha]: svg('<path d="M0 0"/>') } });
    expect(shapes.root.querySelector('[data-source="folded"]')).not.toBeNull();
    await fire(shapes.root.querySelector('img'), 'load');
    expect(shapes.told.at(-1)?.whole).toBe(true);
  });
});
