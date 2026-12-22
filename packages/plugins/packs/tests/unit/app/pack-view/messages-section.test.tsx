import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { act } from 'react';
import { type Mounted, mount } from '../../support/dom.ts';
import { mockupMessages, PACK_NOW } from '../../support/pack-fixtures.ts';
import { steeredClock } from '../../support/timers.ts';
import { mockUi, testClock } from '../../support/ui-doubles.tsx';

mockUi();
const { MessagesSection } = await import('../../../../app/features/pack-messages/messages-section.tsx');
const { messagesOpenPreference } = await import('../../../../app/features/pack-messages/message-diagram.tsx');

/**
 * THE MESSAGES SECTION IS A FOLD THAT STARTS CLOSED AND COSTS NOTHING CLOSED: it asks the daemon for the pack's messages only while
 * it is open and live, one request at a time, and the open choice is kept on this device.
 */
let view: Mounted | null = null;
let clock = steeredClock(PACK_NOW);
beforeEach(() => {
  clock = steeredClock(PACK_NOW);
  testClock.impl = clock;
  messagesOpenPreference.write('closed');
});
afterEach(async () => {
  await view?.unmount();
  view = null;
  messagesOpenPreference.write('closed');
});

const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise<void>(done => setTimeout(done, 5));
  });
};
const tick = async (ms: number): Promise<void> => {
  await act(async () => {
    clock.advance(ms);
  });
  await settle();
};
const port = () => {
  const calls: { ferretId: string; query: Record<string, string> }[] = [];
  let inFlight = 0;
  let most = 0;
  return {
    calls,
    get most() {
      return most;
    },
    api: {
      messages: async (input: { params: { ferretId: string }; query?: Record<string, string> }) => {
        calls.push({ ferretId: input.params.ferretId, query: input.query ?? {} });
        inFlight += 1;
        most = Math.max(most, inFlight);
        await new Promise<void>(done => setTimeout(done, 1));
        inFlight -= 1;
        return mockupMessages();
      },
    },
  };
};
const toggle = () => view?.container.querySelector<HTMLButtonElement>('[data-pack-messages-toggle]');
const draw = async (fake: ReturnType<typeof port>, live = true, phone = false) =>
  await mount(<MessagesSection api={fake.api as never} live={live} phone={phone} subject="f-mara" />);

describe('the Pack page’s messages section', () => {
  it('starts closed and reads no messages', async () => {
    const fake = port();
    view = await draw(fake);
    await settle();
    await tick(60_000);
    expect(toggle()?.getAttribute('aria-expanded')).toBe('false');
    expect(fake.calls).toEqual([]);
  });
  it('reads the newest 200 once opened, draws them, keeps the choice, and reads again every ten seconds', async () => {
    const fake = port();
    view = await draw(fake);
    await settle();
    await act(async () => toggle()?.click());
    await settle();
    expect(fake.calls).toEqual([{ ferretId: 'f-mara', query: { limit: '200' } }]);
    expect(view.container.querySelectorAll('[data-pack-message]')).toHaveLength(7);
    expect(messagesOpenPreference.read()).toBe('open');
    await tick(10_000);
    expect(fake.calls).toHaveLength(2);
    expect(fake.most).toBe(1);
  });
  it('reads nothing while not live (the page is hidden), and again when it comes back', async () => {
    messagesOpenPreference.write('open');
    const fake = port();
    view = await draw(fake, false);
    await settle();
    await tick(30_000);
    expect(fake.calls).toEqual([]);
    await view.render(<MessagesSection api={fake.api as never} live phone={false} subject="f-mara" />);
    await settle();
    expect(fake.calls).toHaveLength(1);
  });
  it('asks for Ferretry’s own notices only when they are switched on', async () => {
    const fake = port();
    view = await draw(fake);
    await settle();
    await act(async () => toggle()?.click());
    await settle();
    await act(async () => view?.container.querySelector<HTMLButtonElement>('[data-pack-messages-ferretry]')?.click());
    await settle();
    expect(fake.calls.at(-1)?.query).toEqual({ limit: '200', ferretry: '1' });
  });
  it('starts clean for another ferret: its page shows nothing of the first one’s answer', async () => {
    messagesOpenPreference.write('open');
    const fake = port();
    view = await mount(<MessagesSection api={fake.api as never} live phone={false} subject="f-mara" />);
    await settle();
    expect(view.container.querySelectorAll('[data-pack-message]')).toHaveLength(7);
    const hold: { release: () => void } = { release: () => {} };
    const slow = {
      messages: async () =>
        await new Promise(done => {
          hold.release = () => done({ ...mockupMessages(), messages: [], total: 0 });
        }),
    };
    await view.render(<MessagesSection api={slow as never} live phone={false} subject="f-other" />);
    await settle();
    expect(view.container.querySelectorAll('[data-pack-message]')).toHaveLength(0);
    expect(view.container.textContent).toContain('Reading the messages');
    hold.release();
  });
  it('draws a list on a phone', async () => {
    messagesOpenPreference.write('open');
    view = await draw(port(), true, true);
    await settle();
    expect(view.container.querySelectorAll('[data-pack-messages-list] li')).toHaveLength(7);
  });
});
