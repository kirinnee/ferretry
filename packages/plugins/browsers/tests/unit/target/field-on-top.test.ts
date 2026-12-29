import { beforeEach, describe, expect, it } from 'bun:test';
import { observeInputFields } from '../../../daemon/target/lib/fields.ts';
import { type FakeElement, FakeFrame, FakeWorld } from '../../support/page-world.ts';

let world: FakeWorld;

beforeEach(() => {
  world = new FakeWorld();
});

/** Whether the field is said to be covered or off screen. */
async function isCovered(): Promise<boolean> {
  const seen = await observeInputFields(world.subject, [{ id: 'f', target: { kind: 'selector', selector: '#f' } }]);
  if (!seen.ok) throw new Error('the field is not on the page');
  return seen.facts.fields[0]?.covered === true;
}

/** Something that lies there in a document of its own accord, over whatever is under it. */
const lying = (frame: FakeFrame, box: NonNullable<FakeElement['box']>): FakeElement => ({
  backendNodeId: 99,
  nodeName: 'DIV',
  attributes: [],
  frame,
  box,
  visible: true,
});

/** A frame of another site in the page, with a frame of a third one in it, and the field in that. */
function nested(): { readonly outer: FakeFrame; readonly inner: FakeFrame } {
  const outer = new FakeFrame('https://shop.example.com/', 'outer-target', true);
  outer.offset = { x: 100, y: 100 };
  outer.parent = world.main;
  const inner = new FakeFrame('https://pay.example.com/', 'inner-target', true);
  inner.offset = { x: 150, y: 160 };
  inner.parent = outer;
  world.frames.push(outer);
  world.element('#f', 7, ['type', 'password'], inner).box = { x: 160, y: 180, width: 100, height: 20 };
  return { outer, inner };
}

describe('whether a field is the one on top', () => {
  it('holds on a page that is scrolled, and still sees what lies over it there', async () => {
    const field = world.element('#f', 7, ['type', 'password']);
    world.session('page-target').scrolled = { x: 30, y: 700 };
    expect(await isCovered()).toBe(false);
    world.session('page-target').onTop = lying(world.main, field.box as NonNullable<FakeElement['box']>);
    expect(await isCovered()).toBe(true);
  });

  it('asks each document around the field, wherever each is scrolled to', async () => {
    const { outer } = nested();
    world.session('page-target').scrolled = { x: 0, y: 900 };
    world.session('outer-target').scrolled = { x: 0, y: 40 };
    expect(await isCovered()).toBe(false);
    expect(world.session('outer-target').detached).toBe(true);
    // Something in the middle document, then in the page itself, over the frame.
    world.session('outer-target').onTop = lying(outer, { x: 200, y: 185, width: 20, height: 10 });
    expect(await isCovered()).toBe(true);
    world.session('outer-target').onTop = undefined;
    world.session('page-target').onTop = lying(world.main, { x: 200, y: 185, width: 20, height: 10 });
    expect(await isCovered()).toBe(true);
    // Beside the field it covers nothing of it.
    world.session('page-target').onTop = lying(world.main, { x: 300, y: 300, width: 20, height: 10 });
    expect(await isCovered()).toBe(false);
  });

  it('finds the place in a frame that is drawn at half its size', async () => {
    const { outer, inner } = nested();
    outer.drawn = { width: 400, height: 250 };
    // The middle of the field is (60, 30) in its own frame, (110, 90) in the one around it, and half of that in the page.
    inner.drawn = undefined;
    world.session('page-target').onTop = lying(world.main, { x: 150, y: 140, width: 10, height: 10 });
    expect(await isCovered()).toBe(true);
    world.session('page-target').onTop = lying(world.main, { x: 200, y: 185, width: 20, height: 10 });
    expect(await isCovered()).toBe(false);
  });

  it('does not hold where a document around the field cannot be measured or asked', async () => {
    const { outer } = nested();
    const page = world.session('page-target');
    for (const method of ['DOM.getFrameOwner', 'Page.getLayoutMetrics', 'DOM.getBoxModel', 'DOM.getNodeForLocation']) {
      page.failOn = asked => (asked === method ? new Error('gone') : undefined);
      expect(await isCovered()).toBe(true);
    }
    page.failOn = undefined;
    for (const viewport of ['none', {}, { pageX: 0, pageY: Number.NaN }]) {
      page.layoutViewport = viewport;
      expect(await isCovered()).toBe(true);
    }
    page.layoutViewport = undefined;
    for (const size of [{}, { width: 0, height: 500 }]) {
      page.laidOut = size;
      expect(await isCovered()).toBe(true);
    }
    page.laidOut = { width: 800, height: 500 };
    page.quad = [1, 2, 3];
    expect(await isCovered()).toBe(true);
    page.quad = undefined;
    expect(await isCovered()).toBe(false);
    // The document between them gives no session.
    outer.failAttach = true;
    expect(await isCovered()).toBe(true);
  });
});
