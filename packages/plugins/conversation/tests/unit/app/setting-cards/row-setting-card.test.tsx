/**
 * The door to the setting card: the card's chunk is fetched when a row asked for a setting, a place of a card's height is kept while it
 * comes (the chat does not jump), and a chunk that cannot be fetched is one line, not a blank chat.
 */
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import { LazySettingRequestCard } from '../../../../app/setting-cards/row-setting-card.tsx';
import { ran } from './card-kit.ts';

ensureDom();

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
});

const props = { commands: [ran('voice.speed slower')], saidAt: 0, daemon: 'd1', ferret: 'f1' };

describe('the setting card’s door', () => {
  test('keeps the card’s place while the chunk comes, then draws the card in it', async () => {
    let arrive: (() => void) | undefined;
    const restore = LazySettingRequestCard.swapLoader(
      () =>
        new Promise(resolve => {
          arrive = () => resolve({ default: () => <section data-setting-card="offer" /> });
        }),
    );
    try {
      const view = await mount(<LazySettingRequestCard {...props} />);
      mounted.push(view);
      expect(view.container.querySelector('.fy-setting-reserve')).not.toBeNull();
      expect(view.container.querySelector('[data-setting-card]')).toBeNull();
      await interact(async () => {
        arrive?.();
        await new Promise(resolve => setTimeout(resolve, 350));
      });
      expect(view.container.querySelector('[data-setting-card]')).not.toBeNull();
      expect(view.container.querySelector('.fy-setting-reserve')).toBeNull();
    } finally {
      restore();
    }
  });

  test('a chunk that cannot be fetched is one line with Reload, and the rest of the chat is not asked to fall', async () => {
    const quiet = [
      spyOn(console, 'warn').mockImplementation(() => undefined),
      spyOn(console, 'error').mockImplementation(() => undefined),
    ];
    const restore = LazySettingRequestCard.swapLoader(() => Promise.reject(new Error('chunk failed')));
    try {
      const view = await mount(
        <div data-chat="">
          <LazySettingRequestCard {...props} />
          <p>the message above stays</p>
        </div>,
      );
      mounted.push(view);
      await interact(() => new Promise(resolve => setTimeout(resolve, 50)));
      const line = view.container.querySelector('[data-lazy-piece-failed]');
      expect(line?.textContent).toContain('Could not load the setting card');
      expect(view.container.textContent).toContain('the message above stays');
    } finally {
      restore();
      for (const spy of quiet) spy.mockRestore();
    }
  });
});
