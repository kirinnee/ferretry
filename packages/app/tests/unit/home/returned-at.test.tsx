import { describe, expect, test } from 'bun:test';
import { useState } from 'react';
import { ANSWERED_NOW_MS, answeredNow } from '../../../src/home/computer-back.ts';
import { isOfNow, useAnswersSince } from '../../../src/home/returned-at.ts';
import { type ViewPlace, WithViewPlace } from '../../../src/shell/view-place.tsx';
import { interact, mount } from '../../support/dom.ts';

describe('an answer of now', () => {
  test('is one read well within ten seconds, and never one that was not read', () => {
    expect(answeredNow(undefined, 1_000)).toBe(false);
    expect(answeredNow(1_000, 1_000)).toBe(true);
    expect(answeredNow(1_000, 1_000 + ANSWERED_NOW_MS)).toBe(true);
    expect(answeredNow(1_000, 1_001 + ANSWERED_NOW_MS)).toBe(false);
    // A read that landed after the moment asked about is of now.
    expect(answeredNow(5_000, 1_000)).toBe(true);
  });

  test('is one whose read left no earlier than the page asks for', () => {
    expect(isOfNow(undefined, 1_000)).toBe(false);
    expect(isOfNow(999, 1_000)).toBe(false);
    expect(isOfNow(1_000, 1_000)).toBe(true);
  });
});

const place = (online: boolean): ViewPlace => ({
  daemon: 'd1',
  machine: 'laptop',
  online,
  authority: () => ({ kind: 'open' }),
  authorityOf: () => ({ kind: 'open' }),
  press: act => act(),
});

/** What a place hears, with its clock and its computer's link in the test's hand. */
const probe = async (startOnline: boolean, at: number) => {
  const clock = { at };
  const now = () => clock.at;
  const seen: number[] = [];
  let set: (online: boolean) => void = () => undefined;
  function Probe() {
    seen.push(useAnswersSince(now));
    return null;
  }
  function Page() {
    const [online, setOnline] = useState(startOnline);
    set = setOnline;
    return (
      <WithViewPlace place={place(online)}>
        <Probe />
      </WithViewPlace>
    );
  }
  const view = await mount(<Page />);
  return {
    clock,
    since: () => seen.at(-1) as number,
    link: (online: boolean) => interact(async () => set(online)),
    showTab: () => interact(async () => void document.dispatchEvent(new Event('visibilitychange'))),
    unmount: () => view.unmount(),
  };
};

describe('how old an answer may be', () => {
  test('a few seconds when the place opens, and when the tab is shown again', async () => {
    const p = await probe(true, 100_000);
    expect(p.since()).toBe(100_000 - ANSWERED_NOW_MS);
    p.clock.at = 190_000;
    await p.showTab();
    expect(p.since()).toBe(190_000 - ANSWERED_NOW_MS);
    await p.unmount();
  });

  test('not at all after the link was down, however short, and a look at the tab right after does not undo that', async () => {
    const p = await probe(true, 100_000);
    p.clock.at = 102_000;
    await p.link(false);
    p.clock.at = 106_000;
    await p.link(true);
    expect(p.since()).toBe(106_000);
    p.clock.at = 107_000;
    await p.showTab();
    expect(p.since()).toBe(106_000);
    await p.unmount();
  });

  test('a page that opens while its computer still connects keeps the answers it asked for as it opened', async () => {
    const p = await probe(false, 100_000);
    p.clock.at = 100_300;
    await p.link(true);
    expect(isOfNow(100_000, p.since())).toBe(true);
    await p.unmount();
  });
});
