/** The request seam: a plugin's background view registers its kind for one machine, and the Requests modal reads it back. */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  COMING_MS,
  expectRequestOnScreen,
  holdRequestOnScreen,
  isRequestOnScreen,
  openRequest,
  type RequestKind,
  requestOpens,
  settleRequestComing,
  useRegisterRequestKind,
  useRequestHeld,
  useRequestKinds,
  useRequestOnScreen,
  useRequestOnScreenTitle,
  useRequestsOnScreen,
} from '../../../src/index.ts';
import {
  ensureDom,
  installManualClock,
  interact,
  type ManualClock,
  mount,
  WithViewPlace,
} from '../../../src/testing/index.ts';

ensureDom();

const kind = (): RequestKind => ({ list: async () => [] });

function Registrar({ daemon, id, of }: { readonly daemon: string; readonly id: string; readonly of: RequestKind }) {
  useRegisterRequestKind(daemon, id, of);
  return null;
}

describe('the request seam', () => {
  it('gives the reader the kinds of ITS machine, in registration order, and takes one back when its view unmounts', async () => {
    const seen: (readonly RequestKind[])[] = [];
    const Reader = ({ daemon }: { readonly daemon: string }) => {
      seen.push(useRequestKinds(daemon));
      return null;
    };
    const one = kind();
    const two = kind();
    const elsewhere = kind();
    const mounted = await mount(
      <>
        <Reader daemon="m" />
        <Registrar daemon="m" id="one" of={one} />
        <Registrar daemon="m" id="two" of={two} />
        <Registrar daemon="other" id="one" of={elsewhere} />
      </>,
    );
    expect(seen.at(-1)).toEqual([one, two]);
    await mounted.unmount();
    const after = await mount(<Reader daemon="m" />);
    await interact(() => undefined);
    expect(seen.at(-1)).toEqual([]);
    await after.unmount();
  });

  it('replaces a kind of the same id, and a stale leaver never removes its replacement', async () => {
    const seen: (readonly RequestKind[])[] = [];
    const Reader = () => {
      seen.push(useRequestKinds('m2'));
      return null;
    };
    const first = kind();
    const second = kind();
    const early = await mount(<Registrar daemon="m2" id="x" of={first} />);
    const late = await mount(<Registrar daemon="m2" id="x" of={second} />);
    const reader = await mount(<Reader />);
    expect(seen.at(-1)).toEqual([second]);
    await early.unmount();
    await interact(() => undefined);
    expect(seen.at(-1)).toEqual([second]);
    await late.unmount();
    await reader.unmount();
  });
});

describe('a device that may not answer', () => {
  const cards = async (authority: unknown, press?: string) => {
    let read: readonly RequestKind[] = [];
    const asked: string[] = [];
    const place = {
      authorityOf: (route: string) => {
        asked.push(route);
        return authority;
      },
    };
    const own: RequestKind = {
      list: async () => [
        { key: 'r', pending: true, rank: 1, raisedAt: '2026-12-28T10:00:00.000Z', title: 'A', render: () => null },
      ],
    };
    const Source = () => {
      useRegisterRequestKind('m3', 'x', own, press);
      return null;
    };
    const Reader = () => {
      read = useRequestKinds('m3');
      return null;
    };
    const mounted = await mount(
      <WithViewPlace place={place as never}>
        <Source />
        <Reader />
      </WithViewPlace>,
    );
    const listed = (await read[0]?.list()) ?? [];
    await mounted.unmount();
    return { notHere: listed.map(card => card.notHere), asked: [...new Set(asked)] };
  };

  it('has it said on every card of the kind, by the right of the route a press goes to', async () => {
    const press = 'POST /v1/config/confirm';
    expect(await cards({ kind: 'refused', refusal: 'device-not-granted' }, press)).toEqual({
      notHere: [true],
      asked: [press],
    });
    // A lock is opened with the press; what is not known yet is no refusal; a kind that names no route is asked nothing.
    for (const kind of ['open', 'locked', 'step-up', 'unknown'])
      expect((await cards({ kind }, press)).notHere).toEqual([undefined]);
    expect(await cards({ kind: 'refused', refusal: 'not-granted' })).toEqual({ notHere: [undefined], asked: [] });
  });
});

describe('opening one Request', () => {
  it('hands a sibling plugin’s open to the modal of that machine, once, and tells a modal already listening', () => {
    // `openRequest` is the shell's own API: a sibling plugin's app half imports it from `@ferretry/app` (never from Asks).
    const heard: string[] = [];
    const stop = requestOpens.subscribe(daemon => heard.push(daemon));
    openRequest({ daemon: 'open-m', ask: 'A7' });
    expect(heard).toEqual(['open-m']);
    expect(requestOpens.take('open-m')).toBe('A7');
    expect(requestOpens.take('open-m')).toBeUndefined();
    // The last open of a machine wins, and another machine is not told of it.
    openRequest({ daemon: 'open-m', ask: 'A1' });
    openRequest({ daemon: 'open-m', ask: 'A2' });
    expect(requestOpens.take('open-m')).toBe('A2');
    expect(requestOpens.take('elsewhere')).toBeUndefined();
    stop();
    openRequest({ daemon: 'open-m', ask: 'A3' });
    expect(heard).toEqual(['open-m', 'open-m', 'open-m']);
    requestOpens.take('open-m');
  });
});

describe('an ask whose own card is on the page', () => {
  it('is on the screen until the LAST place that holds it lets go (counted), and only for its own machine', () => {
    const first = holdRequestOnScreen('own-m', 'A1');
    const second = holdRequestOnScreen('own-m', 'A1');
    expect(isRequestOnScreen('own-m', 'A1')).toBe(true);
    expect(isRequestOnScreen('own-m', 'A2')).toBe(false);
    expect(isRequestOnScreen('elsewhere', 'A1')).toBe(false);
    first();
    first();
    // The first place letting go twice does not take the second's hold away.
    expect(isRequestOnScreen('own-m', 'A1')).toBe(true);
    second();
    expect(isRequestOnScreen('own-m', 'A1')).toBe(false);
  });

  it('opens no modal for a tap: the newest place that can reveal it brings the card into view, and nothing is left waiting', () => {
    const revealed: string[] = [];
    const heard: string[] = [];
    const stop = requestOpens.subscribe(daemon => heard.push(daemon));
    const old = holdRequestOnScreen('own-m', 'A1', () => revealed.push('old'));
    const page = holdRequestOnScreen('own-m', 'A1', () => revealed.push('page'));
    openRequest({ daemon: 'own-m', ask: 'A1' });
    expect(revealed).toEqual(['page']);
    expect(heard).toEqual([]);
    expect(requestOpens.take('own-m')).toBeUndefined();
    // The page that held it last is gone: the older place reveals the card.
    page();
    openRequest({ daemon: 'own-m', ask: 'A1' });
    expect(revealed).toEqual(['page', 'old']);
    old();
    // The page is gone: the tap opens the modal as before.
    openRequest({ daemon: 'own-m', ask: 'A1' });
    expect(heard).toEqual(['own-m']);
    expect(requestOpens.take('own-m')).toBe('A1');
    stop();
  });

  it('gives the ask’s page the words of the NEWEST place that has any, and none once the last place lets go', async () => {
    const Probe = () => <span data-probe="">{useRequestOnScreenTitle('own-t', 'A1') ?? 'none'}</span>;
    const probe = await mount(<Probe />);
    const words = (): string | null | undefined => probe.container.querySelector('[data-probe]')?.textContent;
    const older = holdRequestOnScreen('own-t', 'A1', undefined, 'Older words');
    const silent = holdRequestOnScreen('own-t', 'A1');
    const newer = holdRequestOnScreen('own-t', 'A1', undefined, 'Newer words');
    await interact(() => undefined);
    expect(words()).toBe('Newer words');
    newer();
    await interact(() => undefined);
    // The newest place with words is gone: the next one with any is read, never a place without.
    expect(words()).toBe('Older words');
    older();
    silent();
    await interact(() => undefined);
    expect(words()).toBe('none');
    await probe.unmount();
  });

  it('keeps the modal from opening for a place that cannot reveal, and still opens another ask of that machine', () => {
    const release = holdRequestOnScreen('own-m', 'A1');
    openRequest({ daemon: 'own-m', ask: 'A1' });
    expect(requestOpens.take('own-m')).toBeUndefined();
    openRequest({ daemon: 'own-m', ask: 'A2' });
    expect(requestOpens.take('own-m')).toBe('A2');
    release();
  });

  it('is read back by the modal as a set that changes only when an ask arrives or leaves, and a hook holds only while it has an ask', async () => {
    const seen: ReadonlySet<string>[] = [];
    const Reader = () => {
      seen.push(useRequestsOnScreen('own-h'));
      return null;
    };
    const Holder = ({ ask }: { readonly ask: string | undefined }) => {
      useRequestOnScreen('own-h', ask);
      return null;
    };
    const reader = await mount(<Reader />);
    const empty = seen.at(-1);
    expect([...(empty ?? [])]).toEqual([]);
    const holder = await mount(<Holder ask={undefined} />);
    expect(seen.at(-1)).toBe(empty);
    const other = await mount(<Holder ask="A4" />);
    expect([...(seen.at(-1) ?? [])]).toEqual(['A4']);
    const once = seen.at(-1);
    // A second place holding the same ask is not a change: the same set comes back.
    const twice = await mount(<Holder ask="A4" />);
    expect(seen.at(-1)).toBe(once);
    await twice.unmount();
    expect(isRequestOnScreen('own-h', 'A4')).toBe(true);
    await other.unmount();
    expect(isRequestOnScreen('own-h', 'A4')).toBe(false);
    await holder.unmount();
    await reader.unmount();
  });
});

describe('an ask whose card is COMING (its page knows the address, the card has not read yet)', () => {
  let clock: ManualClock;
  beforeEach(() => {
    clock = installManualClock();
  });
  afterEach(() => clock.restore());

  it('is on the screen for the window but not held by a card, and only for its own machine and ask', () => {
    const leave = expectRequestOnScreen('soon-m', 'A1');
    expect(isRequestOnScreen('soon-m', 'A1')).toBe(true);
    expect(isRequestOnScreen('soon-m', 'A2')).toBe(false);
    expect(isRequestOnScreen('elsewhere', 'A1')).toBe(false);
    leave();
    expect(isRequestOnScreen('soon-m', 'A1')).toBe(false);
  });

  it('ends after 3 seconds in any case: an ask is never hidden by a page that does not draw it', () => {
    expectRequestOnScreen('soon-m', 'A1');
    clock.advance(COMING_MS - 1);
    expect(isRequestOnScreen('soon-m', 'A1')).toBe(true);
    clock.advance(1);
    expect(isRequestOnScreen('soon-m', 'A1')).toBe(false);
  });

  it('ends at once when a card holds the ask, and the hold then stands for itself until it goes', () => {
    const leave = expectRequestOnScreen('soon-m', 'A1');
    const release = holdRequestOnScreen('soon-m', 'A1');
    // The page leaving does not matter now, and the 3 seconds are not waited for: the hold is what keeps the ask on screen.
    clock.advance(COMING_MS + 1);
    expect(isRequestOnScreen('soon-m', 'A1')).toBe(true);
    release();
    expect(isRequestOnScreen('soon-m', 'A1')).toBe(false);
    leave();
  });

  it('ends at once when the card says it will not come (no request, gone, failed)', () => {
    const leave = expectRequestOnScreen('soon-m', 'A1');
    settleRequestComing('soon-m', 'A2');
    settleRequestComing('elsewhere', 'A1');
    expect(isRequestOnScreen('soon-m', 'A1')).toBe(true);
    settleRequestComing('soon-m', 'A1');
    expect(isRequestOnScreen('soon-m', 'A1')).toBe(false);
    leave();
  });

  it('is counted: one page leaving does not take away another that still says it is coming', () => {
    const first = expectRequestOnScreen('soon-m', 'A1');
    const second = expectRequestOnScreen('soon-m', 'A1');
    first();
    first();
    expect(isRequestOnScreen('soon-m', 'A1')).toBe(true);
    second();
    expect(isRequestOnScreen('soon-m', 'A1')).toBe(false);
  });

  it('is not HELD: the page draws by the card it really has, never by one that is only coming', async () => {
    const Held = () => <span data-held="">{String(useRequestHeld('soon-m', 'A1'))}</span>;
    const reader = await mount(<Held />);
    const read = (): string | null | undefined => reader.container.querySelector('[data-held]')?.textContent;
    const leave = expectRequestOnScreen('soon-m', 'A1');
    await interact(() => undefined);
    expect(read()).toBe('false');
    const release = holdRequestOnScreen('soon-m', 'A1');
    await interact(() => undefined);
    expect(read()).toBe('true');
    release();
    leave();
    await interact(() => undefined);
    expect(read()).toBe('false');
    await reader.unmount();
  });
});
