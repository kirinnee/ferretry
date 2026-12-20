/**
 * A lazy piece of a chat that fails to load: one inline line with Retry in its place, and everything around it still draws.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { type LazyPiece, lazyPiece } from '../../../app/lazy-piece.tsx';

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
const retry = async (view: Mounted): Promise<void> => {
  await interact(() =>
    must(view.container.querySelector<HTMLButtonElement>('[data-lazy-piece-failed] button'), 'Retry').click(),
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
    expect(alert.textContent).toContain('Retry');
    expect(alert.textContent).not.toContain('Dismiss');
    expect(view.container.querySelector('[data-chat]')?.textContent).toBe('the chat');
    expect(view.container.querySelector('[data-piece]')).toBeNull();
    expect(warnings.current).toHaveBeenCalled();
  });

  test('Retry asks for the chunk again, and the piece draws once it arrives', async () => {
    const piece = make();
    const loads = { n: 0 };
    failing(piece, loads);
    const view = await draw(piece);
    expect(loads.n).toBe(1);

    restores.push(piece.swapLoader(async () => ({ default: Word })));
    await retry(view);

    expect(view.container.querySelector('[role="alert"]')).toBeNull();
    expect(view.container.querySelector('[data-piece]')?.textContent).toBe('hello');
  });

  test('Retry on a chunk that is still gone draws the line again, and loads it again', async () => {
    const piece = make();
    const loads = { n: 0 };
    failing(piece, loads);
    const view = await draw(piece);

    await retry(view);

    expect(loads.n).toBe(2);
    expect(view.container.querySelector('[role="alert"]')).not.toBeNull();
    expect(view.container.querySelector('[data-chat]')).not.toBeNull();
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

  test('a second row keeps the chunk the first already holds, and a retry by one is taken by the other', async () => {
    const piece = make();
    const loads = { n: 0 };
    failing(piece, loads);
    const Piece = piece;
    const view = await mount(
      <>
        <Piece word="one" />
        <Piece word="two" />
      </>,
    );
    mounted.push(view);
    await settle();
    expect(view.container.querySelectorAll('[role="alert"]')).toHaveLength(2);

    restores.push(piece.swapLoader(async () => ({ default: Word })));
    const buttons = [...view.container.querySelectorAll<HTMLButtonElement>('[data-lazy-piece-failed] button')];
    await interact(() => must(buttons[0], 'first Retry').click());
    await settle();
    await interact(() =>
      must(view.container.querySelector<HTMLButtonElement>('[data-lazy-piece-failed] button'), 'second Retry').click(),
    );
    await settle();

    expect([...view.container.querySelectorAll('[data-piece]')].map(node => node.textContent)).toEqual(['one', 'two']);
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
