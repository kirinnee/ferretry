import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { act, type ComponentType } from 'react';
import { type Mounted, mount } from '../../support/dom.ts';
import { mockupEvents, mockupMessages, mockupPack, PACK_NOW } from '../../support/pack-fixtures.ts';
import { steeredClock } from '../../support/timers.ts';
import { mockUi, resetOnScreen, testClock } from '../../support/ui-doubles.tsx';

mockUi();
const { createPanel } = await import('../../../../app/views/pack-panel.tsx');
const { messagesOpenPreference } = await import('../../../../app/features/pack-tree/message-diagram.tsx');

/**
 * THE MESSAGE DIAGRAM IS A FOLD THAT STARTS CLOSED AND COSTS NOTHING CLOSED: the panel asks the daemon for the pack's messages
 * only while the section is open, and the choice is kept on this device.
 */
let view: Mounted | null = null;
let clock = steeredClock(PACK_NOW);
beforeEach(() => {
  clock = steeredClock(PACK_NOW);
  testClock.impl = clock;
  resetOnScreen();
  globalThis.localStorage?.removeItem(messagesOpenPreference.key);
});
afterEach(async () => {
  await view?.unmount();
  view = null;
  globalThis.localStorage?.removeItem(messagesOpenPreference.key);
});

const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise<void>(done => setTimeout(done, 5));
  });
};
const client = () => {
  const calls: { route: string; query?: Record<string, string> }[] = [];
  return {
    calls,
    call: async (route: string, init?: { query?: Record<string, string> }) => {
      calls.push({ route, ...(init?.query === undefined ? {} : { query: init.query }) });
      return route.endsWith('/pack/messages')
        ? mockupMessages()
        : route.endsWith('/pack/events')
          ? mockupEvents()
          : mockupPack();
    },
  };
};
const draw = (fake: unknown) => createPanel(fake as never) as unknown as ComponentType<{ subject?: string }>;
const toggle = () => view?.container.querySelector<HTMLButtonElement>('[data-pack-messages-toggle]');

describe('the Pack panel’s message diagram', () => {
  it('starts closed and reads no messages', async () => {
    const fake = client();
    const Panel = draw(fake);
    view = await mount(<Panel subject="f-mara" />);
    await settle();
    expect(toggle()?.getAttribute('aria-expanded')).toBe('false');
    expect(fake.calls.map(call => call.route)).not.toContain('GET /v1/ferrets/:ferretId/pack/messages');
  });
  it('reads the newest 200 once opened, draws them, and keeps the choice', async () => {
    const fake = client();
    const Panel = draw(fake);
    view = await mount(<Panel subject="f-mara" />);
    await settle();
    await act(async () => toggle()?.click());
    await settle();
    expect(fake.calls.filter(call => call.route.endsWith('/pack/messages'))).toEqual([
      { route: 'GET /v1/ferrets/:ferretId/pack/messages', query: { limit: '200' } },
    ]);
    expect(
      view.container.querySelectorAll('[data-pack-message]').length +
        view.container.querySelectorAll('li[data-outcome]').length,
    ).toBeGreaterThan(0);
    expect(messagesOpenPreference.read()).toBe('open');
  });
  it('asks for Ferretry’s own notices only when they are switched on', async () => {
    const fake = client();
    const Panel = draw(fake);
    view = await mount(<Panel subject="f-mara" />);
    await settle();
    await act(async () => toggle()?.click());
    await settle();
    await act(async () => view?.container.querySelector<HTMLButtonElement>('[data-pack-messages-ferretry]')?.click());
    await settle();
    expect(fake.calls.filter(call => call.route.endsWith('/pack/messages')).at(-1)?.query).toEqual({
      limit: '200',
      ferretry: '1',
    });
  });
});
