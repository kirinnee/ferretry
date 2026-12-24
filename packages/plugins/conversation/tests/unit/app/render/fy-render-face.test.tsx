/**
 * The preview of a face in the chat (piece 7): only a press on OUR button uses a face, a file that is not a face says why in one
 * line and can be handed back to the ferret, and the page that plays a face holds made-up ferrets only. `happy-dom` proves
 * what the parent DOES; the frame's confinement is the interactive frame's own business (`fy-render-html-frame.test.tsx`).
 */
import { afterEach, describe, test } from 'bun:test';
import type { ReactElement } from 'react';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import should from 'should';
import { chooseFace, MADE_UP_COUNTS, madeUpWorld, undoFace } from '@ferretry/app';
import { ensureDom, installManualClock, render as mountTree, run } from '@ferretry/app/testing';

ensureDom();
import { fitScale, FyRenderFace, type FyRenderFaceActions, MAY_FLASH, PREVIEW_STARTS_BY_PRESS_FOR_EVERYONE, previewWorld } from '../../../../app/render/fy-render-face.tsx';
import type { FyRenderHtmlPaint } from '../../../../app/render/fy-render-html-frame.tsx';
import { faceWorldProblem } from '../../../../contract/index.ts';

const PAINT: FyRenderHtmlPaint = { scheme: 'light', tokens: {} };
const mounted: ReactTestRenderer[] = [];
afterEach(() => {
  globalThis.localStorage?.clear();
  while (mounted.length > 0) {
    try {
      run(() => mounted.pop()?.unmount());
    } catch {
      // Already unmounted.
    }
  }
});

/** A face that paints a "Use this look" button of its own, as a hostile or merely cheeky one would. */
const GOOD = `<!-- fy face 1 -->
<title>Garden</title>
<script type="fy/face">
face(() => '<button data-tap="use">Use this look</button>')
</script>
`;

interface Calls {
  readonly used: string[];
  readonly undone: number[];
}

/** The app's own two presses, with a note of each: the line under the preview follows the app's store of the look, not these notes. */
const actions = (calls: Calls): FyRenderFaceActions => ({
  use: file => {
    calls.used.push(file);
    chooseFace(file);
  },
  undo: () => {
    calls.undone.push(1);
    undoFace();
  },
});

const calls = (): Calls => ({ used: [], undone: [] });

const element = (source: string, withActions: FyRenderFaceActions | undefined): ReactElement => (
  <FyRenderFace actions={withActions} alt="A garden" paint={PAINT} source={source} />
);

const mount = (el: ReactElement): ReactTestRenderer => {
  const tree = mountTree(el);
  mounted.push(tree);
  return tree;
};

const named = (tree: ReactTestRenderer, words: string): ReactTestInstance[] =>
  tree.root.findAllByType('button').filter(button => button.children.join('') === words);
const only = (tree: ReactTestRenderer, words: string): ReactTestInstance => {
  const found = named(tree, words);
  should(found.length).equal(1);
  return found[0] as ReactTestInstance;
};
const press = (button: ReactTestInstance): void => run(() => button.props.onClick());
const text = (tree: ReactTestRenderer): string => JSON.stringify(tree.toJSON());

describe('using a face', () => {
  test('is a press on our button, and nothing else: not a mount, a new render or a new mount', () => {
    const seen = calls();
    const tree = mount(element(GOOD, actions(seen)));
    run(() => tree.update(element(GOOD, actions(seen))));
    run(() => tree.update(element(GOOD, actions(seen))));
    run(() => tree.unmount());
    mount(element(GOOD, actions(seen)));
    should(seen.used).eql([]);
  });

  test('a press calls use once with the file, then says so and offers Undo', () => {
    const seen = calls();
    const tree = mount(element(GOOD, actions(seen)));
    press(only(tree, 'Use this look'));
    should(seen.used).eql([GOOD]);
    should(text(tree)).containEql('This look is in use.');
    should(named(tree, 'Use this look').length).equal(0);
    press(only(tree, 'Undo'));
    should(seen.undone.length).equal(1);
    should(only(tree, 'Use this look')).be.ok();
  });

  test('the line follows what is really in use: another way back (the corner, Undo elsewhere) puts the button back', () => {
    const seen = calls();
    const tree = mount(element(GOOD, actions(seen)));
    press(only(tree, 'Use this look'));
    should(text(tree)).containEql('This look is in use.');
    run(() => undoFace());
    should(text(tree)).not.containEql('This look is in use.');
    should(only(tree, 'Use this look')).be.ok();
  });

  test('a look that was already in use before this message shows as in use, with no press here', () => {
    chooseFace(GOOD);
    const tree = mount(element(GOOD, actions(calls())));
    should(text(tree)).containEql('This look is in use.');
  });

  test('a "Use this look" painted inside the face is not ours: the face is in a frame, so our tree holds exactly one such button', () => {
    const seen = calls();
    const tree = mount(element(GOOD, actions(seen)));
    // The face's own button lives in the frame's page, never in this document: in OUR tree there is exactly one.
    should(named(tree, 'Use this look').length).equal(1);
    should(seen.used).eql([]);
  });

  test('the button waits 750 ms after the preview first shows, and the words have a place that is always there', () => {
    ensureDom();
    const clock = installManualClock();
    try {
      const tree = mount(element(GOOD, actions(calls())));
      should(only(tree, 'Use this look').props.disabled).equal(true);
      should(tree.root.findAllByProps({ 'data-fy-face-preview-says': 'true' }).length).equal(1);
      run(() => clock.advance(700));
      should(only(tree, 'Use this look').props.disabled).equal(true);
      run(() => clock.advance(100));
      should(only(tree, 'Use this look').props.disabled).equal(false);
    } finally {
      clock.restore();
    }
  });

  test('a stage in a column of 700 px keeps its scale after ten rounds of the observer: it is read from the column, not from the stage', () => {
    // The stage is as wide as its scale says, and has a border of 1 px each side. The old read took the stage's own width.
    let scale = 1;
    const wide = 1000;
    for (let round = 0; round < 10; round += 1) {
      scale = fitScale(700, wide, scale);
    }
    should(scale).equal(0.698);
    const first = scale;
    for (let round = 0; round < 10; round += 1) scale = fitScale(700, wide, scale);
    should(scale).equal(first);
    // A column that is not laid out (0) leaves the stage at its own size, and a change of a hair is no change.
    should(fitScale(0, wide, 1)).equal(1);
    should(fitScale(700.3, wide, 0.698)).equal(0.698);
    should(fitScale(1200, wide, 0.698)).equal(1);
  });

  test('only a device that asks for less motion gets our line about it', () => {
    const matchMedia = (globalThis as { matchMedia?: unknown }).matchMedia;
    const ask = (reduce: boolean): void => {
      (globalThis as { matchMedia?: unknown }).matchMedia = (query: string) => ({ matches: reduce && query.includes('reduce'), media: query });
    };
    try {
      ask(false);
      should(text(mount(element(GOOD, actions(calls()))))).not.containEql(MAY_FLASH);
      ask(true);
      should(text(mount(element(GOOD, actions(calls()))))).containEql(MAY_FLASH);
    } finally {
      (globalThis as { matchMedia?: unknown }).matchMedia = matchMedia;
    }
  });

  test('a device that asks for less motion shows no preview until "Show it" is pressed, and "Use this look" waits too', () => {
    const matchMedia = (globalThis as { matchMedia?: unknown }).matchMedia;
    (globalThis as { matchMedia?: unknown }).matchMedia = (query: string) => ({ matches: query.includes('reduce'), media: query });
    try {
      const given = calls();
      const tree = mount(element(GOOD, actions(given)));
      should(text(tree)).containEql(MAY_FLASH);
      should(tree.root.findAll(one => one.props['data-fy-face-preview-view'] !== undefined)).have.length(0);
      should(only(tree, 'Use this look').props.disabled).equal(true);
      press(only(tree, 'Show it'));
      should(tree.root.findAll(one => one.props['data-fy-face-preview-view'] !== undefined).length).be.above(0);
      should(text(tree)).containEql(MAY_FLASH);
      should(text(tree)).not.containEql('Show it');
    } finally {
      (globalThis as { matchMedia?: unknown }).matchMedia = matchMedia;
    }
  });

  test('a device that does not ask for less motion starts the preview by itself (the one switch is off)', () => {
    should(PREVIEW_STARTS_BY_PRESS_FOR_EVERYONE).equal(false);
    const tree = mount(element(GOOD, actions(calls())));
    should(text(tree)).not.containEql('Show it');
    should(tree.root.findAll(one => one.props['data-fy-face-preview-view'] !== undefined).length).be.above(0);
  });

  test('with no use given the button cannot be pressed, so it never claims a look is in use', () => {
    const tree = mount(element(GOOD, undefined));
    should(only(tree, 'Use this look').props.disabled).equal(true);
    should(text(tree)).not.containEql('This look is in use.');
  });
});

describe('a file that is not a face', () => {
  const BAD = '<title>x</title>\n<script type="fy/face">face(() => "")</script>';

  test('says why in one line, shows no preview and cannot be used', () => {
    const tree = mount(element(BAD, actions(calls())));
    should(text(tree)).containEql('a face file starts with this line');
    should(tree.root.findAllByType('iframe').length).equal(0);
    should(only(tree, 'Use this look').props.disabled).equal(true);
  });

  test('has no Tell the ferret button: the line is plain text a person can select', () => {
    const tree = mount(element(BAD, actions(calls())));
    should(named(tree, 'Tell the ferret').length).equal(0);
  });
});

describe('the preview', () => {
  test('has two sizes to choose, each a press, and the one in use says so', () => {
    const tree = mount(element(GOOD, actions(calls())));
    should(named(tree, 'Phone').length).equal(1);
    should(named(tree, 'Laptop').length).equal(1);
    should(tree.root.findAllByType('button').every(button => button.props.type === 'button')).equal(true);
    press(only(tree, 'Phone'));
    should(only(tree, 'Phone').props['aria-pressed']).equal(true);
    press(only(tree, 'Laptop'));
    should(only(tree, 'Laptop').props['aria-pressed']).equal(true);
  });
});

describe('the world a preview plays', () => {
  const madeUp = new Set(
    MADE_UP_COUNTS.flatMap(count =>
      [0, 4, 8].flatMap(seconds => madeUpWorld(count, seconds).ferrets.map(ferret => ferret.name)),
    ),
  );

  test('holds made-up ferrets and nothing else of anybody, at both sizes', () => {
    for (const view of ['phone', 'laptop'] as const)
      for (const seconds of [0, 4, 8, 60]) {
        const world = previewWorld(view, seconds, false, false);
        should(faceWorldProblem(world)).equal(undefined);
        for (const ferret of world.ferrets) should(madeUp.has(ferret.name)).equal(true);
      }
  });

  test('opens a made-up ferret only, and only one that is in the list', () => {
    const world = previewWorld('laptop', 0, true, true, 3);
    should(world.ferrets.some(ferret => ferret.id === 3)).equal(true);
    should(faceWorldProblem(world)).equal(undefined);
  });
});
