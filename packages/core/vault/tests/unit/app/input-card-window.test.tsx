/**
 * A card that takes a value, drawn in the Requests window: its Send stands in the row of answers at the foot, greyed until something is typed; Enter in a box
 * is a press on that very button, with every rule of it; what came of a press stands beside the button; and nothing typed is lost to a press that did not count.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { forgetStoodPress, RequestBody, STOOD_STILL } from '@ferretry/app';
import { installManualClock, type ManualClock } from '@ferretry/app/testing';
import { useState } from 'react';
import { inputCard } from '../../../app/features/input/request-kind.tsx';
import { pressSend } from '../../../app/lib/press-send.ts';
import type { InputRequest } from '../../../contract/index.ts';
import { press, typeInto } from '../../support/app/dom-form.ts';
import { interact, mount, must } from '../../support/app/dom.ts';
import { pageRequest, pasteRequest, recordingClient, terminalRequest } from '../../support/app/input-fixtures.ts';

const PLAIN = 'Not secret: the ferret can see this value.';
const realObserver = globalThis.IntersectionObserver;
/** Whether the end of the card is in front of the person. */
let endInSight = true;
let tell: (() => void)[] = [];
/** The page's time moves only here. */
let clock: ManualClock;
const live: { unmount: () => Promise<void> }[] = [];

beforeEach(() => {
  clock = installManualClock();
  endInSight = true;
  tell = [];
  STOOD_STILL.ms = 20;
  forgetStoodPress();
  globalThis.IntersectionObserver = class {
    #say: () => void;
    constructor(seen: (entries: readonly unknown[]) => void) {
      this.#say = () =>
        seen([
          {
            isIntersecting: endInSight,
            intersectionRatio: endInSight ? 1 : 0,
            intersectionRect: { height: 0 },
            rootBounds: { height: 800 },
          },
        ]);
      tell.push(this.#say);
    }
    observe(): void {
      this.#say();
    }
    disconnect(): void {}
  } as unknown as typeof IntersectionObserver;
});
afterEach(async () => {
  for (const mounted of live.splice(0)) await mounted.unmount();
  globalThis.IntersectionObserver = realObserver;
  STOOD_STILL.ms = 500;
  clock.restore();
});

const turns = (count: number, ms: number): Promise<void> =>
  interact(async () => {
    for (let turn = 0; turn < count; turn += 1) {
      if (ms > 0) clock.advance(ms);
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  });
/** An answer that is on its way comes back; no time goes by. */
const settle = (): Promise<void> => turns(8, 0);
/** The end of the card had its moment, and its buttons stood still: they are looked at every tenth of a second. */
const still = (): Promise<void> => turns(40, 10);

function Window({ request, client }: { readonly request: InputRequest; readonly client: never }) {
  const [foot, setFoot] = useState<HTMLElement | null>(null);
  return (
    <>
      <main>
        <RequestBody
          buttonsAt={foot}
          card={inputCard(client, request, 'Tal')}
          live
          onDone={() => undefined}
          onRefresh={() => undefined}
          stillMs={20}
          surface="window"
        />
      </main>
      <footer ref={setFoot} />
    </>
  );
}

async function opened(request: InputRequest, answer: () => unknown = () => ({ state: 'delivered' })) {
  const rig = recordingClient(async route => (route.endsWith('/deliver') ? await answer() : {}));
  const mounted = await mount(<Window client={rig.client as never} request={request} />);
  live.push(mounted);
  await settle();
  const root = mounted.container;
  const part = <T extends Element = HTMLElement>(selector: string) => must(root.querySelector<T>(selector), selector);
  return {
    root,
    part,
    send: () => part<HTMLButtonElement>('footer [data-input-send]'),
    box: (at = 0) => must(root.querySelectorAll<HTMLInputElement>('main input:not([type="checkbox"])')[at], 'a box'),
    sent: () => rig.calls.filter(call => call.route.endsWith('/deliver')).length,
    again: async (next: InputRequest) => {
      await mounted.render(<Window client={rig.client as never} request={next} />);
      await settle();
    },
  };
}

const login = () =>
  terminalRequest({
    target: { kind: 'sign-in', key: 'run' },
    observed: undefined,
    fields: [
      { id: 'username', label: 'Username', sensitivity: 'plain' },
      { id: 'password', label: 'Password', sensitivity: 'secret' },
    ],
    signIn: {
      start: 'https://example.test',
      mode: 'steps',
      phase: 'ask',
      steps: [{ origin: 'https://example.test', kind: 'login', state: 'now' }],
    },
  });
const many = () =>
  terminalRequest({
    target: {
      kind: 'secrets',
      key: 'set',
      rows: ['ROSE', 'FERN'].map(name => ({ id: name, kind: 'secret', name: `GARDEN_${name}`, why: 'opens a shed' })),
    },
    observed: {
      kind: 'secrets',
      rows: ['ROSE', 'FERN'].map(name => ({ id: name, name: `GARDEN_${name}`, exists: false })),
    },
  });

describe('a card that takes a value, in the window', () => {
  it.each([
    ['one value', () => terminalRequest()],
    ['a login', login],
    ['several secrets', many],
  ])('%s: Send and the way out stand at the foot; Send is greyed until something is typed', async (_name, request) => {
    const card = await opened(request());
    expect(card.root.querySelector('main [data-input-send]')).toBeNull();
    expect(card.root.querySelector('main [data-input-cancel]')).toBeNull();
    expect(card.part('footer [data-input-cancel]').hasAttribute('data-request-at-once')).toBe(true);
    expect(card.send().disabled).toBe(true);
    for (const at of request().signIn === undefined ? [0] : [0, 1]) await typeInto(card.box(at), 'roses');
    expect(card.send().disabled).toBe(false);
  });

  it('a paste has its answer there too', async () => {
    const card = await opened(pasteRequest());
    await still();
    expect(card.root.querySelector('main [data-input-allow]')).toBeNull();
    expect(card.part('footer [data-input-allow]')).toBeDefined();
  });

  it('Enter before the card stood still sends nothing, says so and keeps the words; Enter after it sends once', async () => {
    const card = await opened(terminalRequest());
    await typeInto(card.box(), 'roses');
    await press(card.box(), 'Enter');
    expect(card.sent()).toBe(0);
    expect(card.part('footer [data-request-too-soon]').textContent).toBe('Too soon, not sent. Press again.');
    expect(card.box().value).toBe('roses');
    await still();
    await press(card.box(), 'Enter');
    await settle();
    expect(card.sent()).toBe(1);
  });

  it('a login at another address: what is pasted there does not go at once, though Send stood greyed all the time', async () => {
    const card = await opened(login());
    await still();
    const moved = login();
    const steps = [{ origin: 'https://other.example', kind: 'login', state: 'now' }];
    await card.again({ ...moved, signIn: { ...moved.signIn, steps } } as unknown as InputRequest);
    await typeInto(card.box(0), 'rose');
    await typeInto(card.box(1), 'fern');
    await press(card.box(1), 'Enter');
    await settle();
    expect(card.sent()).toBe(0);
    await still();
    await press(card.box(1), 'Enter');
    await settle();
    expect(card.sent()).toBe(1);
  });

  it.each([
    ['one value', () => pageRequest()],
    ['a login', () => login()],
  ])(
    '%s: Send that was off because the machine still looks at the field begins anew when it comes free, typed or not',
    async (_name, asked) => {
      const card = await opened({ ...asked(), observedDigest: undefined } as InputRequest);
      const boxes = [...card.root.querySelectorAll<HTMLInputElement>('main input:not([type="checkbox"])')];
      for (const box of boxes) await typeInto(box, 'roses');
      await still();
      await still();
      expect(card.send().disabled).toBe(true);
      expect(card.send().hasAttribute('data-waits-for-typing')).toBe(false);
      await card.again(asked());
      expect(card.send().disabled).toBe(false);
      await press(card.box(boxes.length - 1), 'Enter');
      await settle();
      expect(card.sent()).toBe(0);
      await still();
      await press(card.box(boxes.length - 1), 'Enter');
      await settle();
      expect(card.sent()).toBe(1);
    },
  );

  it('a value that is pasted and sent at once goes, once the card stood there', async () => {
    const card = await opened(terminalRequest());
    await still();
    await typeInto(card.box(), 'roses');
    await press(card.box(), 'Enter');
    await settle();
    expect(card.sent()).toBe(1);
  });

  const seenAt = (origin: string): InputRequest => {
    const request = pageRequest();
    return { ...request, observed: { ...request.observed, origin } } as InputRequest;
  };
  it.each([
    ['a new warning', () => pageRequest({ risks: [{ level: 'amber', reason: 'Something lies over the field.' }] })],
    ['another site', () => seenAt('https://other.example')],
  ])(
    '%s while Send waits for the typing begins its half second anew: it is read before a value goes',
    async (_name, next) => {
      const card = await opened(pageRequest());
      await still();
      await card.again(next());
      await typeInto(card.box(), 'roses');
      await press(card.box(), 'Enter');
      await settle();
      expect(card.sent()).toBe(0);
      expect(card.box().value).toBe('roses');
      // Its end is read anew first, and then its Send stands still.
      await still();
      await still();
      await press(card.box(), 'Enter');
      await settle();
      expect(card.sent()).toBe(1);
    },
  );

  it('a login: Enter in the first of two boxes does nothing, in the last it is Send', async () => {
    const card = await opened(login());
    await typeInto(card.box(0), 'rose');
    await still();
    await press(card.box(0), 'Enter');
    expect(card.sent()).toBe(0);
    await typeInto(card.box(1), 'fern');
    await still();
    await press(card.box(1), 'a');
    expect(card.sent()).toBe(0);
    await press(card.box(1), 'Enter');
    await settle();
    expect(card.sent()).toBe(1);
  });

  it('typed before the end was in sight: the way to it stands in the place of Send, Enter takes it, and the words are kept', async () => {
    endInSight = false;
    const card = await opened(terminalRequest());
    expect(card.send().disabled).toBe(true);
    await typeInto(card.box(), 'roses');
    await still();
    expect(card.root.querySelector('[data-input-send]')).toBeNull();
    expect(card.part('footer [data-request-look]')).toBeDefined();
    await press(card.box(), 'Enter');
    expect(card.sent()).toBe(0);
    endInSight = true;
    await interact(() => {
      for (const say of tell) say();
    });
    await still();
    expect(card.box().value).toBe('roses');
    expect(card.send().disabled).toBe(false);
    // Seen stays seen: a keyboard that comes up pushes the end away, and Send stays Send.
    endInSight = false;
    await interact(() => {
      for (const say of tell) say();
    });
    await still();
    await press(card.box(), 'Enter');
    await settle();
    expect(card.sent()).toBe(1);
  });

  it('a new warning is another version of the card: its answers wait again, and what was typed stays', async () => {
    const card = await opened(pageRequest());
    await typeInto(card.box(), 'roses');
    await still();
    expect(card.send().disabled).toBe(false);
    endInSight = false;
    await interact(() => {
      for (const say of tell) say();
    });
    await card.again(pageRequest({ risks: [{ level: 'amber', reason: 'Something lies over the field.' }] }));
    expect(card.root.querySelector('footer [data-input-send]')).toBeNull();
    expect(card.box().value).toBe('roses');
  });

  it('is read up to its last box: a tick that is off holds nobody up below it, one that is on is read too', async () => {
    const ends = (card: Awaited<ReturnType<typeof opened>>) =>
      card.root.querySelectorAll('[data-input-field] [data-request-end="kind"]').length;
    const off = await opened(terminalRequest({ submit: 'offer-owner', sensitivity: 'plain' }));
    expect(off.part<HTMLInputElement>('[data-input-enter]').checked).toBe(false);
    expect(ends(off)).toBe(1);
    const on = await opened(terminalRequest({ submit: 'owner-default' }));
    expect(on.part<HTMLInputElement>('[data-input-enter]').checked).toBe(true);
    expect(ends(on)).toBe(0);
  });

  it('a press that did not go through says why beside the button', async () => {
    const card = await opened(terminalRequest(), () => {
      throw Object.assign(new Error('The field is gone.'), { status: 409, code: 'conflict' });
    });
    await typeInto(card.box(), 'roses');
    await still();
    await interact(() => card.send().click());
    await settle();
    expect(card.sent()).toBe(1);
    expect(card.root.querySelector('main [data-input-failure]')).toBeNull();
    expect(card.part('footer [data-input-failure]').textContent).toBe('The field is gone.');
  });

  it('that the ferret can see a value is said once, and at each field when the card does not say it', async () => {
    const fields = [{ id: 'value', label: 'Garden', sensitivity: 'plain' }];
    const once = await opened(terminalRequest({ fields, sensitivity: 'plain', risk: { level: 'red', reason: PLAIN } }));
    expect((once.root.textContent ?? '').split(PLAIN)).toHaveLength(2);
    const field = await opened(terminalRequest({ fields, sensitivity: 'plain' }));
    expect(field.root.querySelector('[data-input-plain-flag]')?.textContent).toContain(PLAIN);
  });

  it('the box one types into is brought back into sight when the room changes, and nothing else is', async () => {
    const card = await opened(terminalRequest());
    let brought = 0;
    card.box().scrollIntoView = () => {
      brought += 1;
    };
    const room = window.visualViewport ?? window;
    await interact(() => room.dispatchEvent(new Event('resize')));
    expect(brought).toBe(0);
    await interact(() => card.box().focus());
    await interact(() => room.dispatchEvent(new Event('resize')));
    expect(brought).toBe(1);
  });
});

it('a key presses nothing where there is no Send, or a greyed one', () => {
  let pressed = 0;
  const row = document.createElement('div');
  pressSend(null);
  pressSend(row);
  const button = document.createElement('button');
  button.setAttribute('data-input-send', '');
  button.addEventListener('click', () => {
    pressed += 1;
  });
  button.disabled = true;
  row.append(button);
  pressSend(row);
  expect(pressed).toBe(0);
  button.disabled = false;
  pressSend(row, true);
  expect(pressed, 'a key held down').toBe(0);
  pressSend(row);
  expect(pressed).toBe(1);
});

describe('a sign-in with a saved account, in the window: one press covers what stands there', () => {
  const START = 'https://example.test';
  const OTHER = 'https://other.example.net';
  const offered = (origin: string, digest: string, phase: 'ask' | 'typing' = 'ask') =>
    terminalRequest({
      target: { kind: 'sign-in', key: 'run' },
      observed: undefined,
      observedDigest: digest.repeat(64),
      fields: [{ id: 'password', label: 'Password', sensitivity: 'secret' }],
      signIn: {
        start: START,
        mode: 'all',
        phase,
        steps: [{ origin, kind: 'password', state: 'now' }],
        ...(phase === 'ask' ? { saved: { entry: 'EXAMPLE', label: 'Example', makesCode: false } } : {}),
      },
    });
  const button = (root: ParentNode) =>
    must(root.querySelector<HTMLButtonElement>('footer [data-sign-in-with-saved]'), 'Sign in');

  it('a press on a card that has just come sends nothing and says so; one after it stood still sends once', async () => {
    const card = await opened(offered(START, 'a'));
    await interact(() => button(card.root).click());
    await settle();
    expect(card.sent()).toBe(0);
    expect(card.part('footer [data-request-too-soon]').textContent).toBe('Too soon, not sent. Press again.');
    await still();
    await interact(() => button(card.root).click());
    await settle();
    expect(card.sent()).toBe(1);
  });

  it('a second tap never approves the next address: it asks again there, and the button counts its half second anew', async () => {
    const card = await opened(offered(START, 'a'), () => ({ state: 'pending' }));
    await still();
    await interact(() => button(card.root).click());
    await settle();
    expect(card.sent()).toBe(1);
    await still();
    // The site went to another address: the same button in the same place now means something else.
    await card.again(offered(OTHER, 'b'));
    await interact(() => button(card.root).click());
    await settle();
    expect(card.sent()).toBe(1);
    await still();
    await interact(() => button(card.root).click());
    await settle();
    expect(card.sent()).toBe(2);
  });
});
