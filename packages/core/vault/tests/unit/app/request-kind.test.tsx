/**
 * Vault's request kind: how this machine's input cards join the Requests modal Asks owns. A code says when it runs out, a card past
 * pending is not offered, a card raised over a minute ago is observed when it opens, the draw is the input form, and a
 * card carries facts and prompts only. The queue itself (order, seat, tap, dialog) is Asks' and is proved there.
 */
import { describe, expect, it } from 'bun:test';
import { NOT_HERE_WORDS, RequestBody, type RequestCard, type RequestKind, useRequestKinds } from '@ferretry/app';
import { WithViewPlace } from '@ferretry/app/testing';
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { type InputRequest, InputRequestSchema, InputsChanged } from '../../../contract/index.ts';
import {
  InputRequestSource,
  inputCard,
  inputRequestKind,
  SAVE_ANSWERED_STAYS_MS,
  STALE_CARD_MS,
} from '../../../app/features/input/request-kind.tsx';
import { interact, mount } from '../../support/app/dom.ts';
import { click, settle, typeInto } from '../../support/app/dom-form.ts';
import {
  FAKE_VALUE,
  pageRequest,
  pasteRequest,
  savedRequest,
  terminalRequest,
} from '../../support/app/input-fixtures.ts';

const id = (letter: string): string => letter.repeat(32);
const secretCard = (patch: Partial<Record<string, unknown>> = {}): InputRequest =>
  terminalRequest({ id: id('a'), agendaItemId: 'A7', ...patch });
const codeCard = (patch: Partial<Record<string, unknown>> = {}): InputRequest =>
  terminalRequest({
    id: id('c'),
    agendaItemId: 'A9',
    sensitivity: 'code',
    fields: [{ id: 'value', label: 'Code', sensitivity: 'code' }],
    prompt: 'Enter the code we sent you:',
    ...patch,
  });

function rig(open: readonly unknown[], ferrets: unknown = {}) {
  const calls: string[] = [];
  let changed: (() => void) | undefined;
  const client = {
    call: async (route: string) => {
      calls.push(route);
      if (route === 'GET /v1/ferrets') return ferrets;
      return route === 'GET /v1/input-requests' ? { requests: open } : {};
    },
    subscribe: (event: unknown, listener: () => void) => {
      if (event !== AsksChangedV2) return () => undefined;
      changed = listener;
      return () => {
        changed = undefined;
      };
    },
  } as never;
  return { client, calls, change: () => changed?.(), listening: () => changed !== undefined };
}

describe('Vault’s request kind', () => {
  it('turns a request into a card: its ask, instant, title, staleness and pending state', () => {
    const { client } = rig([]);
    const secret = inputCard(client, secretCard());
    expect(secret).toMatchObject({
      key: id('a'),
      ask: 'A7',
      pending: true,
      raisedAt: '2026-11-10T00:00:00.000Z',
      staleAfterMs: STALE_CARD_MS,
    });
    expect(secret.title.length).toBeGreaterThan(0);
    // A value is typed into it: the chat of the ferret that asked names it, and only the window draws it.
    expect([secret.from, secret.anywhere]).toEqual([secretCard().sessionId, undefined]);
    // Only a code says when it runs out.
    expect([secret.runsOutAt, inputCard(client, codeCard()).runsOutAt]).toEqual([undefined, codeCard().expiresAt]);
    // A card past pending stays listed (it says what happened) but is not offered.
    expect(inputCard(client, secretCard({ state: 'delivered' })).pending).toBe(false);
  });

  it('lists the machine’s open requests quietly, skips one this build cannot read, and follows ask changes', async () => {
    const world = rig([secretCard(), { id: id('z'), nonsense: true }, codeCard()]);
    const kind = inputRequestKind(world.client as never);
    const cards = await kind.list();
    expect(cards.map(each => each.key)).toEqual([id('a'), id('c')]);
    // The list of requests, then the ferrets' names for the sign-in cards' titles (both quiet reads).
    expect(world.calls).toEqual(['GET /v1/input-requests', 'GET /v1/ferrets']);
    let heard = 0;
    const stop = kind.subscribe?.(() => {
      heard += 1;
    });
    world.change();
    expect(heard).toBe(1);
    stop?.();
    expect(world.listening()).toBe(false);
  });

  it('hears Vault’s own wake-up as well as the ask’s, since the ask is announced before the request is held, and stops with both', async () => {
    const heard: unknown[] = [];
    const listeners = new Map<unknown, () => void>();
    const client = {
      subscribe: (event: unknown, listener: () => void) => {
        listeners.set(event, listener);
        return () => listeners.delete(event);
      },
    } as never;
    const kind = inputRequestKind(client);
    const stop = kind.subscribe?.(() => heard.push('read'));
    expect([...listeners.keys()]).toEqual([AsksChangedV2, InputsChanged]);
    listeners.get(AsksChangedV2)?.();
    listeners.get(InputsChanged)?.();
    expect(heard).toHaveLength(2);
    stop?.();
    expect(listeners.size).toBe(0);
  });

  it('has the machine look at the target again when asked to observe', async () => {
    const world = rig([]);
    const card = inputCard(world.client as never, secretCard());
    await card.observe?.();
    expect(world.calls).toEqual(['POST /v1/ferrets/:ferretId/input-requests/:requestId/observe']);
  });

  it('draws the input form, and draws no value', async () => {
    const world = rig([]);
    const card = inputCard(world.client as never, secretCard());
    const mounted = await mount(<>{card.render({ onDone: () => undefined, onRefresh: () => undefined })}</>);
    try {
      await settle();
      expect(document.body.querySelector('[data-input-value]')).not.toBeNull();
      expect(document.body.innerHTML).not.toContain(FAKE_VALUE);
    } finally {
      await mounted.unmount();
    }
  });
});

describe('nobody knows whether what was sent arrived', () => {
  const lost = () => Object.assign(new Error('x'), { status: 503, code: 'arrival_unknown' });
  const unsure = '[data-input-unsure]';

  /** The view of machine `m` beside the one of another machine, and the card of the one request, as the window draws it. */
  async function sent(request: InputRequest, act: (root: ParentNode) => Promise<void>) {
    let kinds: readonly RequestKind[] = [];
    const Probe = () => {
      kinds = useRequestKinds('m');
      return null;
    };
    let delivers = 0;
    const client = {
      call: async (route: string) => {
        if (route === 'GET /v1/ferrets') return {};
        if (route === 'GET /v1/input-requests') return { requests: [request] };
        if (route.endsWith('/deliver')) {
          delivers += 1;
          throw lost();
        }
        return {};
      },
    } as never;
    const page = await mount(
      <>
        <Probe />
        <div data-m="">
          <InputRequestSource client={client} daemon="m" />
        </div>
        <div data-other="">
          <InputRequestSource client={client} daemon="other" />
        </div>
      </>,
    );
    await settle();
    const done: string[] = [];
    const taken: string[] = [];
    const [card] = (await kinds[0]?.list()) ?? [];
    const drawn = await mount(
      <>
        {(card as RequestCard).render({
          onDone: () => done.push('done'),
          onTaken: () => taken.push('taken'),
          onRefresh: () => undefined,
        })}
      </>,
    );
    await settle();
    expect(page.container.querySelector(unsure)).toBeNull();
    await act(drawn.container);
    await settle();
    return { page, drawn, done, taken, delivers: () => delivers };
  }

  const cases = [
    {
      what: 'a typed value',
      request: pageRequest({ id: id('a'), agendaItemId: 'A7' }),
      act: async (root: ParentNode) => {
        await typeInto(root.querySelector('[data-input-value]'), FAKE_VALUE);
        await click(root.querySelector('[data-input-send]'));
      },
      words:
        'We are not sure that what you sent arrived. Look at the page: it may be in another box. If you can read it there, take it out.',
    },
    {
      what: 'a saved account',
      request: savedRequest({ id: id('b'), agendaItemId: 'A7' }),
      act: async (root: ParentNode) => await click(root.querySelector('[data-input-offer]')),
      words: 'We are not sure that what you sent arrived. Look at the terminal.',
    },
    {
      what: 'a paste',
      request: pasteRequest({ id: id('d'), agendaItemId: 'A7' }),
      act: async (root: ParentNode) => await click(root.querySelector('[data-input-allow]')),
      words: 'We are not sure that what you sent arrived. Look at the terminal.',
    },
  ];
  for (const { what, request, act, words } of cases)
    it(`says so for ${what} on the page, where it stands after its card is gone, until the person closes it`, async () => {
      const { page, drawn, done, taken, delivers } = await sent(request, act);
      try {
        expect([done, delivers()]).toEqual([['done'], 1]);
        // Nobody knows whether it arrived: the press was not taken, so none of his words go along.
        expect(taken).toEqual([]);
        // The card has ended: nothing more to press, and it says the same.
        expect(drawn.container.querySelector('[data-input-send], [data-input-allow], [data-input-offer]')).toBeNull();
        expect(drawn.container.textContent).toContain(words);
        await drawn.unmount();
        const line = page.container.querySelector(`[data-m] ${unsure}`);
        expect(line?.querySelector('p')?.textContent).toBe(words);
        expect(line?.getAttribute('role')).toBe('alert');
        expect(page.container.querySelectorAll(unsure)).toHaveLength(1);
        expect(page.container.innerHTML).not.toContain(FAKE_VALUE);
        await click(line?.querySelector('[data-input-unsure-close]') ?? null);
        expect(page.container.querySelector(unsure)).toBeNull();
      } finally {
        await page.unmount();
      }
    });
});

describe('the vault’s shell hooks', () => {
  it('gives the shell a background view that registers the kind for its machine and leaves with it', async () => {
    const { default: half } = await import('../../../app/index.ts');
    expect(Object.keys(half.shell.background ?? {})).toEqual(['input-requests']);
    // The modal itself and the tap are Asks' now: Vault hears no notification tap.
    expect(half.shell.notificationOpened).toBeUndefined();

    const seen: (readonly RequestKind[])[] = [];
    const Probe = () => {
      seen.push(useRequestKinds('m'));
      return null;
    };
    const world = rig([secretCard()]);
    const mounted = await mount(
      <>
        <Probe />
        <InputRequestSource client={world.client} daemon="m" />
      </>,
    );
    try {
      await settle();
      const registered = seen.at(-1) ?? [];
      expect(registered).toHaveLength(1);
      expect((await registered[0]?.list())?.map(each => each.key)).toEqual([id('a')]);
    } finally {
      await mounted.unmount();
    }
    await interact(() => undefined);
    // A machine this view was never mounted for has none.
    const other: (readonly RequestKind[])[] = [];
    const Elsewhere = () => {
      other.push(useRequestKinds('elsewhere'));
      return null;
    };
    const again = await mount(<Elsewhere />);
    await again.unmount();
    expect(other.at(-1)).toEqual([]);
  });

  it('on a device that may not answer the card says so in the place of what it asks for', async () => {
    let seen: readonly RequestKind[] = [];
    function Probe() {
      seen = useRequestKinds('m');
      return null;
    }
    const asked: string[] = [];
    const place = {
      authorityOf: (route: string) => {
        asked.push(route);
        return { kind: 'refused', refusal: 'device-not-granted' };
      },
    };
    const limited = rig([secretCard()]);
    const view = await mount(
      <WithViewPlace place={place as never}>
        <InputRequestSource client={limited.client} daemon="m" />
        <Probe />
      </WithViewPlace>,
    );
    const [card] = (await seen[0]?.list()) ?? [];
    expect(new Set(asked)).toEqual(new Set(['POST /v1/ferrets/:ferretId/input-requests/:requestId/deliver']));
    expect(card?.notHere).toBe(true);
    const drawn = await mount(
      <RequestBody
        card={card as RequestCard}
        live
        onDone={() => undefined}
        onRefresh={() => undefined}
        surface="window"
      />,
    );
    expect(drawn.container.textContent).toContain(NOT_HERE_WORDS);
    expect(drawn.container.querySelector('button, input, textarea')).toBeNull();
    await drawn.unmount();
    await view.unmount();
  });
});

describe('Vault’s request kind: a sign-in in the dialog', () => {
  const signInCard = (): InputRequest =>
    InputRequestSchema.parse({
      ...terminalRequest({ id: id('d'), agendaItemId: 'A11' }),
      target: { kind: 'sign-in', key: 'run' },
      prompt: 'Sign in',
      observed: undefined,
      fields: [{ id: 'code', label: 'Code', sensitivity: 'secret' }],
      signIn: {
        start: 'https://login.example.com',
        mode: 'steps',
        phase: 'ask',
        steps: [{ origin: 'https://login.example.com', kind: 'code', state: 'now' }],
      },
    });

  it('should leave by itself once the Save question is answered, and at no other step', () => {
    const { client } = rig([]);
    const asking = signInCard();
    const saving = InputRequestSchema.parse({ ...asking, signIn: { ...asking.signIn, phase: 'save' } });
    expect(inputCard(client, saving).leaveAfterMs).toBe(SAVE_ANSWERED_STAYS_MS);
    expect(inputCard(client, asking).leaveAfterMs).toBeUndefined();
    expect(inputCard(client, secretCard()).leaveAfterMs).toBeUndefined();
    // Answered on another device, its window closes at once, whatever was pressed here.
    for (const each of [secretCard(), codeCard(), saving, asking])
      expect(inputCard(client, each)).not.toHaveProperty('staysForAnswer');
  });

  it('should title a sign-in "signs in" at every step, not "needs a password", with the ferret name when there is one', () => {
    const { client } = rig([]);
    expect(inputCard(client, signInCard()).title).toMatch(/A11 · The ferret signs in$/);
    expect(inputCard(client, signInCard(), 'Tal').title).toMatch(/A11 · Tal signs in$/);
    expect(inputCard(client, secretCard()).title).toContain('needs');
  });

  it('should read the ferret names once and give the card its name, in its title and in the sentence under a box', async () => {
    const request = signInCard();
    const { client } = rig([request], [{ id: request.sessionId, name: 'tal' }]);
    const [card] = await inputRequestKind(client).list();
    expect(card?.title).toMatch(/A11 · Tal signs in$/);
    const { container } = await mount(<>{card?.render({ onDone: () => undefined, onRefresh: () => undefined })}</>);
    await settle();
    expect(container.textContent).toContain('Tal never sees your code.');
  });

  it('should name the card "The ferret" when the list of ferrets cannot be read or has no name for it', async () => {
    const request = signInCard();
    const broken = rig([request], 'not a list');
    expect((await inputRequestKind(broken.client).list())[0]?.title).toMatch(/A11 · The ferret signs in$/);
    const stranger = rig([request], [{ id: 'other', name: 'tal' }]);
    expect((await inputRequestKind(stranger.client).list())[0]?.title).toMatch(/A11 · The ferret signs in$/);
  });
});
