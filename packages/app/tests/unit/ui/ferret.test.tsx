import { afterEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { BrandMark } from '../../../src/ui/brand-mark.tsx';
import { Ferret } from '../../../src/ui/ferret/ferret.tsx';
import { POSE_NAMES } from '../../../src/ui/ferret/poses.ts';
import { interact, type Mounted, mount, must } from '../../support/dom.ts';

const svgOf = (view: Mounted, index = 0): SVGSVGElement => {
  const found = view.container.querySelectorAll('svg')[index];
  return must(found ?? null, 'the ferret drawing') as SVGSVGElement;
};

describe('Ferret', () => {
  let view: Mounted | undefined;
  // The test that stands in its own `matchMedia` gives back the one it found: deleting it left the window with none, and a later file
  // that reads `window.matchMedia` (the Files tab's pointer test) failed with "not a function" depending on which file ran before it.
  const media = Object.getOwnPropertyDescriptor(window, 'matchMedia');
  afterEach(async () => {
    await view?.unmount();
    view = undefined;
    delete document.documentElement.dataset.motion;
    Reflect.deleteProperty(document, 'visibilityState');
    if (media === undefined) Reflect.deleteProperty(window, 'matchMedia');
    else Object.defineProperty(window, 'matchMedia', media);
  });

  it('draws every pose, decorative, with no script, style or foreign markup in it', async () => {
    for (const pose of POSE_NAMES) {
      view = await mount(<Ferret pose={pose} />);
      const drawing = svgOf(view);
      expect(drawing.getAttribute('data-pose')).toBe(pose);
      expect(drawing.getAttribute('aria-hidden')).toBe('true');
      expect(drawing.getAttribute('focusable')).toBe('false');
      expect(drawing.querySelector('script, style, foreignObject, [onload], [onclick]')).toBeNull();
      await view.unmount();
    }
  });

  it('gives two ferrets on one page their own ids, and every reference points inside its own drawing', async () => {
    view = await mount(
      <>
        <Ferret pose="sit" />
        <Ferret pose="wave" />
      </>,
    );
    const idsOf = (drawing: SVGSVGElement): string[] => Array.from(drawing.querySelectorAll('[id]'), node => node.id);
    const [first, second] = [idsOf(svgOf(view, 0)), idsOf(svgOf(view, 1))];
    expect(first.length).toBeGreaterThan(5);
    expect(first.filter(id => second.includes(id))).toEqual([]);
    for (const drawing of [svgOf(view, 0), svgOf(view, 1)]) {
      const own = idsOf(drawing);
      const used = Array.from(drawing.innerHTML.matchAll(/url\(#([^)]+)\)/g), match => match[1] ?? '');
      expect(used.length).toBeGreaterThan(5);
      expect(used.filter(id => !own.includes(id))).toEqual([]);
    }
  });

  it('draws the head alone at 72 px and under, by size, and the paper only from 200 px', async () => {
    const headAt = async (size: number): Promise<string | null> => {
      view = await mount(<Ferret pose="sit" size={size} />);
      const head = svgOf(view).getAttribute('data-mascot-head');
      await view.unmount();
      return head;
    };
    expect([await headAt(16), await headAt(20), await headAt(32), await headAt(48), await headAt(72)]).toEqual([
      '16',
      '32',
      '32',
      '64',
      '64',
    ]);
    expect(await headAt(73)).toBeNull();
    const paperAt = async (size: number): Promise<boolean> => {
      view = await mount(<Ferret pose="sit" size={size} />);
      const paper = view.container.querySelector('pattern') !== null;
      await view.unmount();
      return paper;
    };
    expect([await paperAt(120), await paperAt(200)]).toEqual([false, true]);
  });

  it('is still under the app Motion = Reduced and paused in a hidden tab', async () => {
    view = await mount(<Ferret pose="cheer" />);
    expect(svgOf(view).hasAttribute('data-live')).toBe(true);
    expect(svgOf(view).hasAttribute('data-paused')).toBe(false);
    await interact(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(svgOf(view).hasAttribute('data-paused')).toBe(true);
    await interact(() => {
      document.documentElement.dataset.motion = 'reduced';
    });
    await interact(() => undefined);
    expect(svgOf(view).hasAttribute('data-live')).toBe(false);
  });

  it('is still when the OS asks for reduced motion', async () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    });
    view = await mount(<Ferret pose="cheer" />);
    expect(svgOf(view).hasAttribute('data-live')).toBe(false);
  });

  it('stops every loop in a hidden tab, whatever pose rule set it', () => {
    const css = readFileSync(new URL('../../../src/ui/ferret/ferret.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.fy-mascot\[data-paused\] \*\s*\{[^}]*animation-play-state: paused !important/);
  });

  const framed = (drawing: SVGSVGElement): void => {
    drawing.getBoundingClientRect = () => ({
      bottom: 880,
      height: 880,
      left: 0,
      right: 600,
      top: 0,
      width: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
  };
  const lookX = (drawing: SVGSVGElement): number => Number(drawing.style.getPropertyValue('--fy-look-x'));
  const pointerTo = (x: number, y: number) =>
    interact(async () => {
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: x, clientY: y }));
      await new Promise(resolve => requestAnimationFrame(resolve));
    });

  it('looks where the pointer is without a render, and lets go of the page when it unmounts', async () => {
    view = await mount(<Ferret pose="sit" />);
    const drawing = svgOf(view);
    framed(drawing);
    await pointerTo(600, 230);
    expect(lookX(drawing)).toBeGreaterThan(0);
    await view.unmount();
    view = undefined;
    expect(lookX(drawing)).toBe(0);
    await pointerTo(600, 230);
    expect(lookX(drawing)).toBe(0);
  });

  it('does not follow the pointer with its eyes shut, and hops when tapped', async () => {
    view = await mount(<Ferret pose="cheer" />);
    const drawing = svgOf(view);
    framed(drawing);
    await pointerTo(600, 230);
    expect(drawing.style.getPropertyValue('--fy-look-x')).toBe('');
    await interact(() => drawing.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 600, clientY: 230 })));
    expect(drawing.hasAttribute('data-poke')).toBe(true);
  });
});

describe('BrandMark', () => {
  it('draws the head for the room it has, and one colour on request', async () => {
    const boxOf = async (element: React.ReactElement): Promise<string | null> => {
      const view = await mount(element);
      const box = svgOf(view).getAttribute('viewBox');
      const fills = Array.from(svgOf(view).querySelectorAll('[fill]'), node => node.getAttribute('fill'));
      await view.unmount();
      return `${box}|${fills.includes('currentColor')}`;
    };
    expect(await boxOf(<BrandMark size={12} />)).toBe('0 0 16 16|false');
    expect(await boxOf(<BrandMark />)).toBe('0 0 32 32|false');
    expect(await boxOf(<BrandMark size={48} />)).toBe('0 0 64 64|false');
    expect(await boxOf(<BrandMark mono size={20} />)).toBe('0 0 64 64|true');
  });
});
