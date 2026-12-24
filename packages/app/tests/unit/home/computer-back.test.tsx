import { describe, expect, test } from 'bun:test';
import { useState } from 'react';
import { staleAfterGap, useComputerBack } from '../../../src/home/computer-back.ts';
import { type ViewPlace, WithViewPlace } from '../../../src/shell/view-place.tsx';
import { interact, mount } from '../../support/dom.ts';

const place = (online: boolean): ViewPlace => ({
  daemon: 'd1',
  machine: 'laptop',
  online,
  authority: () => ({ kind: 'open' }),
  authorityOf: () => ({ kind: 'open' }),
  press: act => act(),
});

/** A view that hears the computer come back, and a handle to take the feed down and up. */
const harness = (startOnline: boolean, clock: { at: number }) => {
  const heard: number[] = [];
  let set: (online: boolean) => void = () => undefined;
  function Listener() {
    useComputerBack(
      since => heard.push(since),
      () => clock.at,
    );
    return null;
  }
  function Place() {
    const [online, setOnline] = useState(startOnline);
    set = setOnline;
    return (
      <WithViewPlace place={place(online)}>
        <Listener />
      </WithViewPlace>
    );
  }
  return { heard, Place, setOnline: async (online: boolean) => interact(async () => set(online)) };
};

describe('useComputerBack', () => {
  test('says nothing on a normal opening, nor while the computer stays up', async () => {
    const h = harness(true, { at: 100 });
    const view = await mount(<h.Place />);
    await h.setOnline(true);
    expect(h.heard).toEqual([]);
    await view.unmount();
  });

  test('says once as the feed turns live again, with that moment: a read made during the gap is old too', async () => {
    const clock = { at: 100 };
    const h = harness(true, clock);
    const view = await mount(<h.Place />);
    clock.at = 200;
    await h.setOnline(false);
    expect(h.heard).toEqual([]);
    clock.at = 900;
    await h.setOnline(true);
    expect(h.heard).toEqual([900]);
    await h.setOnline(true);
    expect(h.heard).toEqual([900]);
    await view.unmount();
  });

  test('a place drawn while the computer is down hears it come back, from when it was drawn', async () => {
    const h = harness(false, { at: 50 });
    const view = await mount(<h.Place />);
    expect(h.heard).toEqual([]);
    await h.setOnline(true);
    expect(h.heard).toEqual([50]);
    // A later drop is a drop like any other.
    await h.setOnline(false);
    await h.setOnline(true);
    expect(h.heard).toHaveLength(2);
    await view.unmount();
  });

  test('a feed that takes long to come live for the first time left a gap like any other: back only now', async () => {
    const clock = { at: 1_000 };
    const quick = harness(false, clock);
    const first = await mount(<quick.Place />);
    clock.at = 3_000;
    await quick.setOnline(true);
    expect(quick.heard).toEqual([1_000]);
    await first.unmount();
    clock.at = 1_000;
    const late = harness(false, clock);
    const second = await mount(<late.Place />);
    clock.at = 3_001;
    await late.setOnline(true);
    expect(late.heard).toEqual([3_001]);
    await second.unmount();
  });

  test('outside a computer’s view it never fires', async () => {
    const heard: number[] = [];
    function Alone() {
      useComputerBack(since => heard.push(since));
      return null;
    }
    const view = await mount(<Alone />);
    expect(heard).toEqual([]);
    await view.unmount();
  });
});

describe('staleAfterGap', () => {
  test('reads what never answered, or answered before the gap; keeps what answered after it began', () => {
    expect(staleAfterGap(undefined, 100)).toBe(true);
    expect(staleAfterGap(99, 100)).toBe(true);
    expect(staleAfterGap(100, 100)).toBe(true);
    expect(staleAfterGap(500, 100)).toBe(false);
  });
});
