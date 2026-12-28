import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { useRef } from 'react';
import { diffView } from '../../../src/diff/diff-view.ts';
import { DiffViewBar } from '../../../src/diff/diff-view-bar.tsx';
import { fewAtOnce, useNear } from '../../../src/diff/drawn.ts';
import { type PictureAnswer, type PictureSide, PictureSides } from '../../../src/diff/picture-sides.tsx';
import { settleUntil } from '../../../src/testing/settle.ts';
import { interact, type Mounted, mount, must } from '../../support/dom.ts';
import { watchedScreen } from '../../support/near.ts';
import { unitClock } from '../../support/unit-clock.ts';

/** A CHANGED FILE, DRAWN: only what comes near the screen is read, a picture only ever stands in an image element, and its address goes with it. */

let view: Mounted | undefined;
let screen: ReturnType<typeof watchedScreen>;
const made: Blob[] = [];
let given: string[] = [];
const own = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
beforeEach(() => {
  diffView.forget();
  unitClock.hold();
  screen = watchedScreen();
  made.length = 0;
  given = [];
  URL.createObjectURL = blob => `blob:made-up/${String(made.push(blob as Blob))}`;
  URL.revokeObjectURL = url => given.push(url);
});
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  unitClock.release();
  screen.restore();
  URL.createObjectURL = own.create;
  URL.revokeObjectURL = own.revoke;
  diffView.forget();
});

const pass = async (ms: number): Promise<void> => await interact(() => unitClock.advance(ms));
const picture = (text: string): PictureAnswer => ({ kind: 'picture', base64: btoa(text) });
const boat = picture('<svg width="40" height="30"><script>window.__ran = 1</script></svg>');

const sides = (answers: Partial<Record<PictureSide, PictureAnswer | Error>>, asked: PictureSide[] = []) => {
  const read = async (side: PictureSide): Promise<PictureAnswer> => {
    asked.push(side);
    const answer = answers[side];
    if (answer === undefined || answer instanceof Error) throw answer ?? new Error('not asked for');
    return answer;
  };
  return { read, asked };
};
const drawnNear = async (root: Element, what: string): Promise<void> => {
  await interact(() => screen.come());
  await pass(150);
  await settleUntil(() => root.querySelector(what) !== null, what, interact);
};

describe('a changed picture', () => {
  test('is read only once it is near, and is drawn before and after as images whose addresses are given back', async () => {
    const { read, asked } = sides({ old: boat, new: boat });
    view = await mount(<PictureSides after={'img/new\u202Egnp.svg'} before="img/old.svg" read={read} split />);
    const root = view.container;
    await interact(() => screen.come());
    await pass(149);
    await interact(() => screen.go());
    await pass(200);
    expect(asked, 'one that only passes by').toEqual([]);
    expect(root.querySelector('.fy-loading'), 'nothing is said to load that is not').toBeNull();
    await drawnNear(root, '[data-picture-side="new"] img');
    expect([...asked].sort()).toEqual(['new', 'old']);
    expect(
      [...root.querySelectorAll('[data-picture-side]')].map(each => each.getAttribute('data-picture-side')),
    ).toEqual(['old', 'new']);
    const images = [...root.querySelectorAll('img')];
    expect(images.map(each => each.getAttribute('alt'))).toEqual([
      'Before: img/old.svg',
      'After: img/new⟨U+202E⟩gnp.svg',
    ]);
    expect(images.every(each => each.getAttribute('src')?.startsWith('blob:') === true)).toBe(true);
    expect(images[0]?.getAttribute('width')).toBe('40');
    expect(root.textContent).toContain('After · 40 × 30');
    expect(made.map(blob => blob.type)).toEqual(['image/svg+xml', 'image/svg+xml']);
    // The file is never a part of the page.
    expect(root.querySelector('svg script, iframe, object, embed')).toBeNull();
    expect((window as unknown as { __ran?: number }).__ran).toBeUndefined();
    expect(given).toEqual([]);
    await view.unmount();
    view = undefined;
    expect(given.toSorted()).toEqual(['blob:made-up/1', 'blob:made-up/2']);
  });

  test('stands Before first also where there is no room, and one side alone where the file has only one', async () => {
    view = await mount(
      <PictureSides after="a.svg" before="a.svg" read={sides({ old: boat, new: boat }).read} split={false} />,
    );
    expect(
      [...view.container.querySelectorAll('[data-picture-side]')].map(each => each.getAttribute('data-picture-side')),
    ).toEqual(['old', 'new']);
    expect(view.container.querySelector('[data-picture-diff]')?.getAttribute('data-picture-diff')).toBe('stacked');
    await view.unmount();
    const { read, asked } = sides({ new: boat });
    view = await mount(<PictureSides after="a.svg" before={undefined} read={read} split />);
    await drawnNear(view.container, 'img');
    expect(asked).toEqual(['new']);
    expect(view.container.querySelector('[data-picture-diff]')?.getAttribute('data-picture-diff')).toBe('stacked');
  });

  test('each reason there is none is a sentence of its own with the name of the file, looked at again on this side', async () => {
    const huge = picture('<svg width="99999" height="99999"/>');
    for (const [answer, words] of [
      [{ kind: 'unreadable' }, 'a.png is not a picture that can be shown here.'],
      [{ kind: 'too_large' }, 'a.png is too large to show here.'],
      [{ kind: 'too_large_to_draw' }, 'a.png is too large to draw.'],
      [{ kind: 'absent' }, 'a.png is not there.'],
      [picture('PASSWORD=made-up'), 'a.png is not a picture that can be shown here.'],
      [{ kind: 'picture', base64: '%%%' }, 'a.png is not a picture that can be shown here.'],
      [huge, 'a.png is too large to draw.'],
    ] as const) {
      view = await mount(
        <PictureSides
          after="a.png"
          before={undefined}
          foot={<a href="#x">elsewhere</a>}
          read={sides({ new: answer }).read}
          split
        />,
      );
      await drawnNear(view.container, '[data-picture-notice]');
      const said = view.container.querySelector('[data-picture-notice]')?.textContent ?? '';
      expect(said).toBe(`${words} elsewhere`);
      expect(view.container.querySelector('img')).toBeNull();
      await view.unmount();
      view = undefined;
    }
    expect(made).toEqual([]);
  });

  test('a read that failed says so and is asked again by a press; a picture the browser cannot draw says that', async () => {
    const answers: Partial<Record<PictureSide, PictureAnswer | Error>> = { new: new Error('the line is down') };
    const { read, asked } = sides(answers);
    view = await mount(<PictureSides after="a.png" before={undefined} read={read} split />);
    await drawnNear(view.container, '[data-picture-notice="failed"]');
    expect(view.container.textContent).toContain('a.png could not be read: the line is down');
    answers.new = boat;
    await interact(() => must(view?.container.querySelector('button'), 'Try again').click());
    await settleUntil(() => view?.container.querySelector('img') !== null, 'the picture', interact);
    expect(asked).toEqual(['new', 'new']);
    await interact(() => {
      must(view?.container.querySelector('img'), 'the picture').dispatchEvent(new Event('error'));
    });
    expect(view.container.textContent).toContain('a.png is not a picture that can be shown here.');
    expect(given).toEqual(['blob:made-up/1']);
  });
});

test('near is said once and stays; where nothing can be watched, everything is near', async () => {
  const Probe = () => {
    const box = useRef<HTMLDivElement | null>(null);
    return <div ref={box}>{useNear(box) ? 'near' : 'far'}</div>;
  };
  view = await mount(<Probe />);
  expect(view.container.textContent).toBe('far');
  await interact(() => screen.come());
  await pass(150);
  expect(view.container.textContent).toBe('near');
  await interact(() => screen.go());
  await pass(200);
  expect(view.container.textContent).toBe('near');
  await view.unmount();
  screen.restore();
  const real = globalThis.IntersectionObserver;
  try {
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = undefined;
    view = await mount(<Probe />);
    expect(view.container.textContent).toBe('near');
  } finally {
    globalThis.IntersectionObserver = real;
  }
});

test('few at once: the rest wait their turn, in order, and one that fails gives its place on', async () => {
  const turn = fewAtOnce(2);
  const ends: ((failed: boolean) => void)[] = [];
  const began: number[] = [];
  const all = [0, 1, 2, 3].map(at =>
    turn(async () => {
      began.push(at);
      await new Promise<void>((resolve, reject) => {
        ends[at] = failed => (failed ? reject(new Error('no')) : resolve());
      });
      return at;
    }).catch(() => 'failed'),
  );
  await Bun.sleep(0);
  expect(began).toEqual([0, 1]);
  ends[1]?.(true);
  await Bun.sleep(0);
  expect(began).toEqual([0, 1, 2]);
  ends[0]?.(false);
  await Bun.sleep(0);
  expect(began).toEqual([0, 1, 2, 3]);
  ends[2]?.(false);
  ends[3]?.(false);
  expect(await Promise.all(all)).toEqual([0, 'failed', 2, 3]);
});

test('Code or Rendered is asked where something can be drawn, and is one choice kept with the others', async () => {
  view = await mount(<DiffViewBar room={false} />);
  expect(view.container.querySelector('[data-segment]')).toBeNull();
  await view.unmount();
  view = await mount(<DiffViewBar drawable lines={false} room />);
  expect(view.container.querySelector('input')).toBeNull();
  const radio = (name: string): HTMLElement =>
    must(view?.container.querySelector<HTMLElement>(`[data-segment="${name}"]`), name);
  expect(radio('code').getAttribute('aria-checked')).toBe('true');
  await interact(() => radio('drawn').click());
  expect(radio('drawn').getAttribute('aria-checked')).toBe('true');
  expect(diffView.get()).toEqual({ split: true, wrap: true, drawn: true });
});
