/**
 * The door to the setting card: the card's chunk is fetched when a row asked for a setting, a place of a card's height is kept while it
 * comes (the chat does not jump), and a chunk that cannot be fetched is one line, not a blank chat.
 */
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import type { ReactElement } from 'react';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import { LazySettingRequestCard, namesAKnownSetting } from '../../../../app/setting-cards/row-setting-card.tsx';
import { ran } from './card-kit.ts';

ensureDom();

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
});

const props = { commands: [ran('voice.speed slower')], saidAt: 0, daemon: 'd1', ferret: 'f1' };

describe('the setting card’s door', () => {
  test('keeps the card’s place while the chunk comes, then draws the card (at once, once the chunk is there)', async () => {
    let arrive: (() => void) | undefined;
    // One chunk, however often it is asked for: it arrives when the test says so.
    const chunk = new Promise<{ readonly default: () => ReactElement }>(resolve => {
      arrive = () => resolve({ default: () => <section data-setting-card="offer" /> });
    });
    const restore = LazySettingRequestCard.swapLoader(() => chunk);
    try {
      const waiting = await mount(<LazySettingRequestCard {...props} />);
      mounted.push(waiting);
      expect(waiting.container.querySelector('.fy-setting-reserve')).not.toBeNull();
      expect(waiting.container.querySelector('[data-setting-card]')).toBeNull();
      arrive?.();
      await LazySettingRequestCard.preload();
      // A second row that mounts now has the chunk: its card draws in the first pass, with no place held.
      const next = await mount(<LazySettingRequestCard {...props} />);
      mounted.push(next);
      expect(next.container.querySelector('[data-setting-card]')).not.toBeNull();
      expect(next.container.querySelector('.fy-setting-reserve')).toBeNull();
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
      expect(line?.textContent).toContain('Could not load the setting box');
      expect(view.container.textContent).toContain('the message above stays');
    } finally {
      restore();
      for (const spy of quiet) spy.mockRestore();
    }
  });
});

describe('the place a row keeps', () => {
  test('is kept only for a row that names a setting this app has: an unknown one draws nothing and holds nothing', () => {
    const known = ['voice.speed', 'layout.menu'];
    expect(namesAKnownSetting([ran('voice.speed slower')], known)).toBe(true);
    expect(namesAKnownSetting([ran('layout.menu bottom')], known)).toBe(true);
    // A setting of a plugin this app does not have, and a word that is no name at all.
    expect(namesAKnownSetting([ran('mesh.speed slower')], known)).toBe(false);
    expect(namesAKnownSetting([ran('speed')], known)).toBe(false);
    expect(namesAKnownSetting([], known)).toBe(false);
    // Several commands in a row: one known setting is enough.
    expect(namesAKnownSetting([ran('mesh.speed slower'), ran('layout.menu bottom')], known)).toBe(true);
  });
});
