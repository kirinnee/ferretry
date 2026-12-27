import { describe, expect, test } from 'bun:test';
import { ENTER_PAUSE_MS, useEnterPause } from '../../../src/ui/hooks/use-enter-pause.ts';
import { interact, mount, must } from '../../support/dom.ts';

/**
 * Two boxes change places (an item is answered, opened or closed) while Enter is still down: the Enter that did it must not send the words
 * of the box that comes next.
 */
const world = async (atFirst: boolean) => {
  const seen = { now: 10_000, sent: 0 };
  const Box = ({ turn }: { readonly turn: string }) => {
    const pause = useEnterPause(turn, atFirst, () => seen.now);
    return (
      <div onKeyDownCapture={pause}>
        <textarea
          onKeyDown={event => {
            if (event.key === 'Enter') seen.sent += 1;
          }}
        />
      </div>
    );
  };
  const view = await mount(<Box turn="one" />);
  const key = (init: KeyboardEventInit) =>
    interact(() => {
      must(view.container.querySelector('textarea'), 'the box').dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
      );
    });
  return { seen, view, key, turn: (turn: string) => view.render(<Box turn={turn} />) };
};

describe('Enter after a box came to the front', () => {
  test('a box that was there from the start takes Enter at once', async () => {
    const { key, seen, view } = await world(false);
    await key({ key: 'Enter' });
    expect(seen.sent).toBe(1);
    await view.unmount();
  });

  test('a second Enter within half a second sends nothing, a later one does', async () => {
    const { key, seen, turn, view } = await world(false);
    await turn('two');
    seen.now += ENTER_PAUSE_MS - 1;
    await key({ key: 'Enter' });
    expect(seen.sent).toBe(0);
    seen.now += 2;
    await key({ key: 'Enter' });
    expect(seen.sent).toBe(1);
    await view.unmount();
  });

  test('an Enter held down never sends, however long, until it was let go and pressed again', async () => {
    const { key, seen, turn, view } = await world(false);
    await turn('two');
    for (let step = 0; step < 40; step += 1) {
      seen.now += 50;
      await key({ key: 'Enter', repeat: true });
    }
    expect(seen.sent).toBe(0);
    await key({ key: 'Enter' });
    expect(seen.sent).toBe(1);
    await view.unmount();
  });

  test('the first box counts too when it was opened by a key, and other keys are never held back', async () => {
    const { key, seen, view } = await world(true);
    let typed = 0;
    must(view.container.querySelector('textarea'), 'the box').addEventListener('keydown', () => {
      typed += 1;
    });
    await key({ key: 'a' });
    expect(typed).toBe(1);
    await key({ key: 'Enter' });
    expect(seen.sent).toBe(0);
    await view.unmount();
  });
});
