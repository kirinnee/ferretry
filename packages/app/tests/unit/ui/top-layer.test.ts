import { afterEach, describe, expect, it } from 'bun:test';
import { hasTopLayer, showInTopLayer } from '../../../src/ui/lib/top-layer.ts';
import '../../support/dom.ts';

/** THE BROWSER'S TOP LAYER: shown by hand, once, and a browser that lacks it or refuses still draws the layer in the page. */

const proto = HTMLElement.prototype as unknown as { showPopover?: () => void };
const own = Object.getOwnPropertyDescriptor(proto, 'showPopover');
afterEach(() => {
  if (own === undefined) delete proto.showPopover;
  else Object.defineProperty(proto, 'showPopover', own);
});

/** A browser with a top layer; `open` is what `:popover-open` answers, or a throw for one that does not know the word. */
const browser = (open: boolean | 'unknown', refuse = false) => {
  const shown: HTMLElement[] = [];
  proto.showPopover = function show(this: HTMLElement) {
    if (refuse) throw new Error('refused');
    shown.push(this);
  };
  const layer = document.createElement('div');
  layer.setAttribute('popover', 'manual');
  Object.defineProperty(layer, 'matches', {
    value: (): boolean => {
      if (open === 'unknown') throw new SyntaxError('no such selector');
      return open;
    },
  });
  return { layer, shown };
};

describe('the top layer', () => {
  it('is there only where the browser has it', () => {
    delete proto.showPopover;
    expect(hasTopLayer()).toBe(false);
    showInTopLayer(document.createElement('div'));
    browser(false);
    expect(hasTopLayer()).toBe(true);
  });

  it('takes a layer once: a shown one, one without the mark and no layer at all are left alone', () => {
    const { layer, shown } = browser(false);
    showInTopLayer(null);
    showInTopLayer(document.createElement('div'));
    expect(shown).toEqual([]);
    showInTopLayer(layer);
    expect(shown).toEqual([layer]);
    const open = browser(true);
    showInTopLayer(open.layer);
    expect(open.shown).toEqual([]);
  });

  it('a browser that cannot say whether it is shown is asked to show it', () => {
    const { layer, shown } = browser('unknown');
    showInTopLayer(layer);
    expect(shown).toEqual([layer]);
  });

  it('a browser that refuses loses the mark, so the layer is drawn in the page', () => {
    const { layer } = browser(false, true);
    showInTopLayer(layer);
    expect(layer.hasAttribute('popover')).toBe(false);
  });
});
