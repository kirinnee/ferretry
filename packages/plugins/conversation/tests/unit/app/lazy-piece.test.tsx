/**
 * A lazy piece of a chat that fails to load: one inline line with Reload in its place, and everything around it still draws.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { useSavedDraft } from '../../../app/composer/use-saved-draft.ts';
import { daemonConnection, daemonFerretScope } from '../../../app/composer/seam.ts';
import { type LazyPiece, lazyPiece, reloadPage } from '../../../app/lazy-piece.tsx';

ensureDom();

interface Props {
  readonly word: string;
  readonly close?: () => void;
}

const Word = ({ word }: Props) => <b data-piece="">{word}</b>;
const mounted: Mounted[] = [];
const restores: (() => void)[] = [];
const warnings = { current: spyOn(console, 'warn'), errors: spyOn(console, 'error') };

beforeEach(() => {
  // React logs the error it handed to the boundary; the boundary's own report is asserted on instead.
  warnings.current = spyOn(console, 'warn').mockImplementation(() => undefined);
  warnings.errors = spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
  for (const restore of restores.splice(0)) restore();
  warnings.current.mockRestore();
  warnings.errors.mockRestore();
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
};
const make = (over: Partial<Parameters<typeof lazyPiece<Props>>[1]> = {}): LazyPiece<Props> =>
  lazyPiece<Props>(async () => ({ default: Word }), { what: 'the word', ...over });
const draw = async (Piece: LazyPiece<Props>, word = 'hello'): Promise<Mounted> => {
  const view = await mount(
    <main>
      <p data-chat="">the chat</p>
      <Piece word={word} />
    </main>,
  );
  mounted.push(view);
  await settle();
  return view;
};
const failing = (piece: LazyPiece<Props>, loads: { n: number }) => {
  restores.push(
    piece.swapLoader(async () => {
      loads.n += 1;
      throw new Error('Failed to fetch dynamically imported module');
    }),
  );
};
const reload = async (view: Mounted): Promise<void> => {
  await interact(() =>
    must(view.container.querySelector<HTMLButtonElement>('[data-lazy-piece-failed] button'), 'Reload').click(),
  );
  await settle();
};

describe('lazyPiece', () => {
  test('draws its fallback while the chunk loads, then the piece', async () => {
    const gate = { release: (): void => undefined };
    const piece = make({ fallback: <i data-fallback="">loading</i> });
    restores.push(
      piece.swapLoader(
        () =>
          new Promise(resolve => {
            gate.release = () => resolve({ default: Word });
          }),
      ),
    );
    const view = await draw(piece);
    expect(view.container.querySelector('[data-fallback]')).not.toBeNull();
    expect(view.container.querySelector('[data-piece]')).toBeNull();

    gate.release();
    await settle();

    expect(view.container.querySelector('[data-fallback]')).toBeNull();
    expect(view.container.querySelector('[data-piece]')?.textContent).toBe('hello');
  });

  test('draws nothing for a fallback it was not given', async () => {
    const piece = make();
    const view = await draw(piece);
    expect(view.container.querySelector('[data-piece]')?.textContent).toBe('hello');
  });

  test('a failed chunk draws one inline line where the piece was, and the chat around it stays', async () => {
    const piece = make();
    const loads = { n: 0 };
    failing(piece, loads);

    const view = await draw(piece);

    const alert = must(view.container.querySelector('[role="alert"]'), 'the inline line');
    expect(alert.textContent).toContain('Could not load the word.');
    expect(alert.textContent).toContain('Reload');
    expect(alert.textContent).not.toContain('Dismiss');
    expect(view.container.querySelector('[data-chat]')?.textContent).toBe('the chat');
    expect(view.container.querySelector('[data-piece]')).toBeNull();
    expect(warnings.current).toHaveBeenCalled();
  });

  test('Reload reloads the page, because a browser keeps a failed import failed: it never asks the network again', async () => {
    const reloads = spyOn(window.location, 'reload').mockImplementation(() => undefined);
    restores.push(() => reloads.mockRestore());
    const piece = make();
    const loads = { n: 0 };
    failing(piece, loads);
    const view = await draw(piece);
    expect(loads.n).toBe(1);

    await reload(view);

    expect(reloads).toHaveBeenCalledTimes(1);
    // Nothing tried to import in place: the line stays until the page is gone.
    expect(loads.n).toBe(1);
    expect(view.container.querySelector('[role="alert"]')).not.toBeNull();
    expect(view.container.querySelector('[data-chat]')).not.toBeNull();
  });

  test('docks its line to the screen for a piece that is a dialog, and inline otherwise', async () => {
    const inline = make();
    failing(inline, { n: 0 });
    const docked = make({ dock: 'screen' });
    failing(docked, { n: 0 });
    const View = inline;
    const Dock = docked;
    const view = await mount(
      <>
        <View word="a" />
        <Dock word="b" />
      </>,
    );
    mounted.push(view);
    await settle();

    const lines = [...view.container.querySelectorAll<HTMLElement>('[data-lazy-piece-failed]')];
    expect(lines.map(line => line.dataset.lazyPieceDock)).toEqual(['inline', 'screen']);
    expect(lines[0]?.className).not.toContain('fixed');
    expect(lines[1]?.className).toContain('fixed');
  });

  test('a screen-docked line stands at the TOP of the screen, never on the bottom edge where the composer is', async () => {
    const docked = make({ dock: 'screen' });
    failing(docked, { n: 0 });
    const view = await draw(docked);
    const line = must(view.container.querySelector<HTMLElement>('[data-lazy-piece-dock="screen"]'), 'the card');
    expect(line.className).toContain('top-');
    expect(line.className).not.toContain('bottom-');
  });

  test('Reload writes the words still waiting for their 400 ms save before it reloads the page', async () => {
    const saves: string[] = [];
    const order: string[] = [];
    const reloads = spyOn(window.location, 'reload').mockImplementation(() => void order.push('reload'));
    restores.push(() => reloads.mockRestore());
    const scope = daemonFerretScope(daemonConnection('lazy-piece-flush'), 's1');
    const store = {
      save: (_scope: unknown, text: string) => {
        saves.push(text);
        order.push('save');
      },
    };
    const Box = () => {
      useSavedDraft(store, scope, 'the whole sentence, typed a moment ago');
      return <textarea />;
    };
    const piece = make();
    failing(piece, { n: 0 });
    const Piece = piece;
    const view = await mount(
      <>
        <Box />
        <Piece word="x" />
      </>,
    );
    mounted.push(view);
    await settle();
    expect(saves).toEqual([]);

    await reload(view);

    expect(saves).toEqual(['the whole sentence, typed a moment ago']);
    expect(order).toEqual(['save', 'reload']);
  });

  test('says what the button does: Reload, and that the chat comes back', async () => {
    const piece = make();
    failing(piece, { n: 0 });
    const view = await draw(piece);
    const line = must(view.container.querySelector('[data-lazy-piece-failed]'), 'the line');
    expect(line.textContent).toContain('Reloading brings this chat back.');
    expect(must(line.querySelector('button'), 'the button').textContent).toBe('Reload');
    expect(line.textContent).not.toContain('Retry');
  });

  test('reloadPage asks the browser to reload the current page', () => {
    const reloads = spyOn(window.location, 'reload').mockImplementation(() => undefined);
    try {
      reloadPage();
      expect(reloads).toHaveBeenCalledTimes(1);
    } finally {
      reloads.mockRestore();
    }
  });

  test('offers Dismiss only for a piece the reader can close, and Dismiss does that', async () => {
    const closed = { n: 0 };
    const piece = make({ dismiss: props => props.close ?? (() => undefined) });
    failing(piece, { n: 0 });
    const Piece = piece;
    const view = await mount(
      <Piece
        close={() => {
          closed.n += 1;
        }}
        word="x"
      />,
    );
    mounted.push(view);
    await settle();

    const dismiss = [...view.container.querySelectorAll<HTMLButtonElement>('button')].find(
      button => button.textContent === 'Dismiss',
    );
    await interact(() => must(dismiss, 'Dismiss').click());

    expect(closed.n).toBe(1);
  });

  test('a second row keeps the chunk the first already holds', async () => {
    const piece = make();
    const loads = { n: 0 };
    restores.push(
      piece.swapLoader(async () => {
        loads.n += 1;
        return { default: Word };
      }),
    );
    const Piece = piece;
    const view = await mount(
      <>
        <Piece word="one" />
        <Piece word="two" />
      </>,
    );
    mounted.push(view);
    await settle();

    expect([...view.container.querySelectorAll('[data-piece]')].map(node => node.textContent)).toEqual(['one', 'two']);
    expect(loads.n).toBe(1);
  });

  test('swapLoader gives the real chunk back when its restore runs', async () => {
    const piece = make();
    const restore = piece.swapLoader(async () => {
      throw new Error('gone');
    });
    restore();
    const view = await draw(piece);
    expect(view.container.querySelector('[data-piece]')?.textContent).toBe('hello');
  });
});
