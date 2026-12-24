/**
 * The preview of a face in the chat (piece 7): only a press on OUR button uses a face, a file that is not a face says why in one
 * line and can be handed back to the ferret, and the page that plays a face holds made-up ferrets only. `happy-dom` proves
 * what the parent DOES; the frame's confinement is the interactive frame's own business (`fy-render-html-frame.test.tsx`).
 */
import { afterEach, describe, test } from 'bun:test';
import type { ReactElement } from 'react';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import should from 'should';
import { MADE_UP_COUNTS, madeUpWorld } from '@ferretry/app';
import { ensureDom, render as mountTree, run } from '@ferretry/app/testing';

ensureDom();
import { FyRenderFace, type FyRenderFaceActions } from '../../../../app/render/fy-render-face.tsx';
import { facePreviewPage } from '../../../../app/render/fy-render-face-page.ts';
import type { FyRenderHtmlPaint } from '../../../../app/render/fy-render-html-frame.tsx';
import { type FaceFerret, faceWorldProblem, readFaceFile } from '../../../../contract/index.ts';

const PAINT: FyRenderHtmlPaint = { scheme: 'light', tokens: {} };
const mounted: ReactTestRenderer[] = [];
afterEach(() => {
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
  readonly told: string[];
}

const actions = (calls: Calls, withTell = true): FyRenderFaceActions => ({
  use: file => void calls.used.push(file),
  undo: () => void calls.undone.push(1),
  ...(withTell ? { tell: (words: string) => void calls.told.push(words) } : {}),
});

const calls = (): Calls => ({ used: [], undone: [], told: [] });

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

  test('a "Use this look" painted inside the face is not ours: the face is in a frame and holds nothing that calls use', () => {
    const seen = calls();
    const tree = mount(element(GOOD, actions(seen)));
    // The face's own button is inside the page text the frame receives; in OUR tree there is exactly one such button.
    should(named(tree, 'Use this look').length).equal(1);
    should(seen.used).eql([]);
    const frames = tree.root.findAllByType('iframe');
    should(frames.length).equal(1);
    const callable = Object.entries((frames[0] as ReactTestInstance).props).filter(
      ([, value]) => typeof value === 'function',
    );
    should(callable.map(([name]) => name)).eql([]);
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

  test('Tell the ferret hands the words to the message box and sends nothing', () => {
    const seen = calls();
    const tree = mount(element(BAD, actions(seen)));
    press(only(tree, 'Tell the ferret'));
    should(seen.told.length).equal(1);
    should(seen.told[0]).containEql('a face file starts with this line');
    should(seen.used).eql([]);
  });

  test('has no Tell the ferret when the app gave no message box', () => {
    const tree = mount(element(BAD, actions(calls(), false)));
    should(named(tree, 'Tell the ferret').length).equal(0);
  });
});

describe('the preview', () => {
  test('is a frame with a title that says the ferrets are made up, and two sizes to choose', () => {
    const tree = mount(element(GOOD, actions(calls())));
    const frame = tree.root.findByType('iframe');
    should(String(frame.props.title)).containEql('made-up ferrets');
    should(named(tree, 'Phone').length).equal(1);
    should(named(tree, 'Laptop').length).equal(1);
    should(tree.root.findAllByType('button').every(button => button.props.type === 'button')).equal(true);
  });

  test('both sizes are a press, and the one in use says so', () => {
    const tree = mount(element(GOOD, actions(calls())));
    press(only(tree, 'Phone'));
    should(only(tree, 'Phone').props['aria-pressed']).equal(true);
    press(only(tree, 'Laptop'));
    should(only(tree, 'Laptop').props['aria-pressed']).equal(true);
  });
});

describe('the page that plays a face', () => {
  const read = readFaceFile(GOOD);
  if (!read.ok) throw new Error('fixture is not a face');
  const worlds = [0, 4, 8].map(seconds => madeUpWorld(12, seconds));

  test('holds the made-up ferrets and nothing else of anybody', () => {
    const page = facePreviewPage(read, worlds, 'laptop');
    const embedded = /var WORLDS = ([^\n]*);\n/u.exec(page)?.[1];
    should(embedded).be.ok();
    const parsed = JSON.parse(embedded as string) as { ferrets: { name: string }[] }[];
    const madeUp = new Set(
      MADE_UP_COUNTS.flatMap(count =>
        [0, 4, 8].flatMap(seconds => madeUpWorld(count, seconds).ferrets.map(ferret => ferret.name)),
      ),
    );
    for (const world of parsed) {
      should(faceWorldProblem(world)).equal(undefined);
      for (const ferret of world.ferrets) should(madeUp.has(ferret.name)).equal(true);
    }
  });

  test("keeps the face's code in a script of its own and its CSS in a style of its own", () => {
    const page = facePreviewPage(read, worlds, 'phone');
    should(page).containEql(`<script>${read.code}</script>`);
    should(page).containEql(`<style>${read.css}</style>`);
    should(page).containEql('Here the real chat opens.');
  });

  test('cannot be ended early by a name with a tag in it', () => {
    const first = madeUpWorld(3, 0);
    const hostile = [
      { ...first, ferrets: [{ ...(first.ferrets[0] as FaceFerret), name: '</script><script>alert(1)</script>' }] },
    ];
    const page = facePreviewPage(read, hostile, 'laptop');
    should(page).not.containEql('</script><script>alert(1)');
    should(page).containEql('\\u003c/script>');
  });

  test("says nothing of ours inside the face: no Use this look but the face's own", () => {
    const plain = readFaceFile(GOOD.replace('Use this look', 'x'));
    if (!plain.ok) throw new Error('fixture is not a face');
    const page = facePreviewPage(plain, worlds, 'laptop');
    should(page).not.containEql('Use this look');
  });
});
