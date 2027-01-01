import { afterEach, describe, expect, it } from 'bun:test';
import type { RequestCard } from '@ferretry/app';
import { footButtons } from '@ferretry/app/testing';
import { PAIR_ASK_TITLE, pairAskKind } from '../../../../../app/features/pair-ask/pair-ask-request.tsx';
import { pairPhoneRequests } from '../../../../../app/pair-phone-host.tsx';
import { interact, type Mounted, mount, must } from '../../../../support/app/dom.ts';

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  pairPhoneRequests.close();
});

const ASK = {
  id: 'ask1',
  ferret: 'f1',
  name: 'anna’s phone',
  askedRights: 'full',
  why: 'She wants to see her ferrets on the bus.',
  raisedAt: '2026-12-29T22:00:00.000Z',
  ask: 'A12',
};

/** A made-up machine client: the routes of the asks, and what each was called with. */
function client(world: { readonly refuse?: number; readonly calls?: string[]; readonly failAnswer?: true } = {}) {
  return {
    call: async (route: string, args?: { readonly body?: unknown }) => {
      world.calls?.push(`${route} ${args?.body === undefined ? '' : JSON.stringify(args.body)}`.trim());
      if (route === 'GET /v1/pair/asks') {
        if (world.refuse !== undefined) throw Object.assign(new Error('refused'), { status: world.refuse, code: 'x' });
        return { asks: [ASK] };
      }
      if (route === 'POST /v1/pair/asks/answer') {
        if (world.failAnswer === true) throw new Error('The machine did not take the answer.');
        return { ok: true };
      }
      throw new Error(`unexpected ${route}`);
    },
  } as never;
}

const cardsOf = async (given: ReturnType<typeof client>): Promise<readonly RequestCard[]> =>
  await pairAskKind('d1', given).list();

describe('the pairing ask on the request card', () => {
  it('lists one card with the ferret’s words as plain text and no code, link or picture anywhere', async () => {
    const [card] = await cardsOf(client());
    expect([card?.title, card?.from, card?.ask, card?.pending, card?.anywhere]).toEqual([
      PAIR_ASK_TITLE,
      'f1',
      'A12',
      true,
      true,
    ]);
    view = await mount(<>{card?.render({ onDone: () => undefined, onRefresh: () => undefined })}</>);
    const text = document.body.textContent ?? '';
    expect(text).toContain('“anna’s phone”');
    expect(text).toContain('The ferret says why');
    expect(text).toContain('She wants to see her ferrets on the bus.');
    expect(text).toContain(
      'limited rights on the next screen'.replace('limited rights on', 'You choose the rights on'),
    );
    expect(text).not.toMatch(/[A-Z0-9]{4}-[A-Z0-9]{4}/u);
    expect(document.querySelector('img, canvas, svg[data-qr], [data-pair-code], [data-pair-url]')).toBeNull();
  });

  it('stands in the foot of the window with both Allow and No from the start: nothing waits for its end', async () => {
    const [card] = await cardsOf(client());
    expect(await footButtons(must(card, 'a card'))).toEqual(['Allow: open Add a device', 'No']);
  });

  it('Allow opens this device’s own Add a device screen for the ask, and makes nothing itself', async () => {
    const calls: string[] = [];
    const [card] = await cardsOf(client({ calls }));
    view = await mount(<>{card?.render({ onDone: () => undefined, onRefresh: () => undefined })}</>);
    await interact(() => must(document.querySelector<HTMLButtonElement>('[data-pair-ask-allow]'), 'Allow').click());
    expect(pairPhoneRequests.snapshot()).toEqual({
      daemon: 'd1',
      ask: { id: 'ask1', name: 'anna’s phone', askedRights: 'full' },
    });
    // The only call was the read of the list: no mint, no answer.
    expect(calls).toEqual(['GET /v1/pair/asks']);
  });

  it('No sends the no for this ask and lets the card go', async () => {
    const calls: string[] = [];
    let done = 0;
    const [card] = await cardsOf(client({ calls }));
    view = await mount(
      <>
        {card?.render({
          onDone: () => {
            done += 1;
          },
          onRefresh: () => undefined,
        })}
      </>,
    );
    await interact(() => must(document.querySelector<HTMLButtonElement>('[data-pair-ask-no]'), 'No').click());
    await interact(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(calls).toEqual(['GET /v1/pair/asks', 'POST /v1/pair/asks/answer {"id":"ask1","answer":"no"}']);
    expect(done).toBe(1);
    expect(pairPhoneRequests.snapshot()).toBeNull();
  });

  it('says the machine took his press only for a No it took: never for Allow, which opens a screen, nor for a No that was refused', async () => {
    const taken: string[] = [];
    const press = async (selector: string, world: Parameters<typeof client>[0] = {}) => {
      const [card] = await cardsOf(client(world));
      view = await mount(
        <>
          {card?.render({
            onDone: () => undefined,
            onRefresh: () => undefined,
            onTaken: () => void taken.push('taken'),
          })}
        </>,
      );
      await interact(() => must(document.querySelector<HTMLButtonElement>(selector), selector).click());
      await interact(async () => {
        await new Promise(resolve => setTimeout(resolve, 0));
      });
      await view.unmount();
      view = null;
    };
    await press('[data-pair-ask-allow]');
    expect(taken).toEqual([]);
    await press('[data-pair-ask-no]', { failAnswer: true });
    expect(taken).toEqual([]);
    await press('[data-pair-ask-no]');
    expect(taken).toEqual(['taken']);
  });

  it('a device that may not pair, or a machine that has no such route, has no card at all; any other failure is a failure', async () => {
    expect(await cardsOf(client({ refuse: 403 }))).toEqual([]);
    expect(await cardsOf(client({ refuse: 404 }))).toEqual([]);
    await expect(cardsOf(client({ refuse: 500 }))).rejects.toThrow('refused');
  });
});
