/**
 * THE WAY TO SETTINGS ON THE CARD OF THE REQUESTS WINDOW for the sign-in asked for ahead of time (Logins raises it with no key, so the Request's own problem key
 * says which it is: one more read, for that row alone). The card is the card of the kind that was always there, drawn once: the way stands over its buttons,
 * a press puts the window off (it answers nothing), and a read that fails, is slow or finds the Request ended leaves the card as it was, or leaves it out.
 */
import { afterEach, describe, expect, it, jest } from 'bun:test';
import { type Mounted, mount } from '@ferretry/app/testing';
import { signInProblemKey } from '@ferretry/core-asks/contract/v2';
import { rightQuestionKind } from '../../../app/features/requests/right-question-kind.tsx';
import { fleetIn } from '../../../app/lib/agenda-fleet.ts';

let mounted: Mounted | undefined;
afterEach(async () => {
  jest.useRealTimers();
  await mounted?.unmount();
  mounted = undefined;
});

const at = '2026-12-30T21:00:00.000Z';
const AHEAD = signInProblemKey('renewals', 'machine');
const ROW = {
  ...{ state: 'open', urgency: 3, waiting: 'owner', about: { kind: 'machine' }, raisedBy: 'daemon', at },
  ...{ id: 'A5', ref: '^A5', type: 'agenda', title: 'Sign-ins end soon', raiser: 'logins', request: 'own' },
};
const WHOLE = { ...ROW, why: 'Two sign-ins end soon.', version: 2 };
const OTHER = { ...ROW, id: 'A6', ref: '^A6', raiser: 'tools', type: 'permission', title: 'build-bot wants kubectl' };
const OTHER_WHOLE = { ...OTHER, why: 'Install kubectl.', version: 1, raiseKey: 'tools.need:p:kubectl:1' };
const round = (over: Record<string, unknown>) => ({
  ...{ id: 'A5', etag: 'A5.v2', state: 'open', action: {}, agenda: { rounds: [] } },
  request: { problemKey: AHEAD },
  ...over,
});

const scripted = (read: () => Promise<unknown>, rows: readonly unknown[] = [ROW]) => {
  const calls: string[] = [];
  return {
    calls,
    client: {
      call: async (route: string, init?: { params?: Record<string, string> }) => {
        calls.push(route);
        if (route === 'GET /v1/agenda/asks')
          return { v: 1, entity: 'asks', next: null, version: 1, indexedAt: at, rows };
        if (route === 'GET /v1/agenda/asks/:ask') return init?.params?.ask === 'A6' ? OTHER_WHOLE : WHOLE;
        if (route === 'GET /v1/agenda/asks/:ask/:child')
          return { v: 1, entity: 'tabs', next: null, version: 1, indexedAt: at, rows: [] };
        if (route === 'GET /v1/agendas/:id') return await read();
        throw new Error(`unscripted ${route}`);
      },
    },
  };
};

const draw = async (read: () => Promise<unknown>, surface?: 'window' | 'item' | 'chat') => {
  const world = scripted(read);
  const cards = await rightQuestionKind('made-up', world.client as never, fleetIn({})).list();
  const hooks = {
    onDone: jest.fn(),
    onRefresh: jest.fn(),
    later: jest.fn(),
    ...(surface === undefined ? {} : { surface }),
  };
  mounted = cards[0] === undefined ? undefined : await mount(<>{cards[0].render(hooks as never)}</>);
  return { cards, hooks, root: mounted?.container, calls: world.calls };
};

const ways = (root: ParentNode | undefined): readonly string[] =>
  [...(root?.querySelectorAll<HTMLAnchorElement>('[data-notice-way]') ?? [])].map(
    a => `${a.dataset.noticeWay ?? ''} ${a.getAttribute('href')?.replace(/^\/d\/[^/]+/u, '') ?? ''}`,
  );

describe('the way on the card of the window', () => {
  it('stands over the buttons of the sign-in Request, and a press puts the window off and answers nothing', async () => {
    const { root, hooks } = await draw(async () => round({}));
    expect(ways(root)).toEqual(['logins /settings/logins/logins']);
    const way = root?.querySelector<HTMLElement>('[data-notice-way]') as HTMLElement;
    const buttons = root?.querySelector('[data-right-question-answer], [data-request-at-once]');
    if (buttons !== null && buttons !== undefined)
      expect(Boolean(way.compareDocumentPosition(buttons) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    way.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    expect(hooks.later).toHaveBeenCalledTimes(1);
    expect(hooks.onDone).not.toHaveBeenCalled();
  });

  it('is drawn on the window alone: the item and the chat draw their own', async () => {
    expect(ways((await draw(async () => round({}), 'item')).root)).toEqual([]);
  });

  it('is not there for another Request of Logins, and the card is whole', async () => {
    const { root, cards } = await draw(async () =>
      round({ request: { problemKey: signInProblemKey('renewals', 'elsewhere') } }),
    );
    expect(cards).toHaveLength(1);
    expect(ways(root)).toEqual([]);
    expect(root?.textContent).toContain('Two sign-ins end soon.');
  });

  it('leaves the card as it was when the read fails, and when it is slow', async () => {
    const failed = await draw(async () => {
      throw new Error('could not read');
    });
    expect(failed.cards).toHaveLength(1);
    expect(ways(failed.root)).toEqual([]);
    await mounted?.unmount();
    mounted = undefined;
    jest.useFakeTimers();
    const world = scripted(async () => await new Promise<never>(() => undefined));
    const listing = rightQuestionKind('made-up', world.client as never, fleetIn({})).list();
    await jest.advanceTimersByTimeAsync(3_100);
    const cards = await listing;
    expect(cards).toHaveLength(1);
    mounted = await mount(<>{cards[0]?.render({ onDone: () => undefined, onRefresh: () => undefined } as never)}</>);
    expect(ways(mounted.container)).toEqual([]);
    expect(mounted.container.textContent).toContain('Two sign-ins end soon.');
  });

  it('leaves out a Request that ended while it was read: no way is drawn on a card that is gone', async () => {
    const { cards } = await draw(async () => round({ state: 'answered' }));
    expect(cards).toEqual([]);
  });

  it('reads nothing more for a question of another raiser', async () => {
    const world = scripted(async () => round({}), [OTHER]);
    const cards = await rightQuestionKind('made-up', world.client as never, fleetIn({})).list();
    expect(cards).toHaveLength(1);
    expect(world.calls).not.toContain('GET /v1/agendas/:id');
  });
});
