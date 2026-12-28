/**
 * A RUNNING SETUP HOLDS THE STEPS IT OPENED WITH. Read once at mount, used for the bar on every drawing, written again (dated now) each time a
 * page is shown: ten idle minutes on one page (a sign-in, a phone call) cannot turn "5 of 9" into "2 of 6" at the next drawing, and a setup
 * that OPENS after ten idle minutes looks as it always did.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { rememberWalkedSteps, WALKED_STEPS_KEY, type WalkedStorage } from '@ferretry/std';
import { EMPTY_LEDGER, flattenFlow, type PairedDaemon } from '../../../app/lib/index.ts';
import { pagesOf, progressOf } from '../../../app/features/setup-flow/flow-model.ts';
import { endWalkedSteps, useHeldWalkedSteps, withWalkedSteps } from '../../../app/features/setup-flow/walked-steps.ts';
import { fakeDaemon } from '../../fixtures/fake-steps/index.ts';
import { mount, type Mounted } from '../support/dom.ts';

const memory = (): WalkedStorage & { readonly held: Map<string, string> } => {
  const held = new Map<string, string>();
  return {
    held,
    getItem: key => held.get(key) ?? null,
    setItem: (key, value) => void held.set(key, value),
    removeItem: key => void held.delete(key),
  };
};

const A = 'fy_daemon_a';
const flow = flattenFlow({
  journey: 'add-daemon',
  target: A,
  daemons: [{ ...fakeDaemon(A, 'Studio') } as PairedDaemon],
  ledger: EMPTY_LEDGER,
});
const pages = pagesOf(flow);
const none = new Set<string>();
const own = progressOf(flow, pages, none, none, pages[0]?.key ?? '');

/** Draws "step of of" the way the setup's bar does: the flow's own bar with the held steps in front. */
function Bar({ pageKey, storage }: { readonly pageKey: string; readonly storage: WalkedStorage }) {
  const walked = useHeldWalkedSteps(pageKey, storage);
  const read = withWalkedSteps(own, walked);
  return <p data-bar="">{`${read?.step}/${read?.of}`}</p>;
}

const MINUTE = 60_000;
const realNow = Date.now;
let view: Mounted | undefined;
afterEach(async () => {
  Date.now = realNow;
  await view?.unmount();
  view = undefined;
});

const bar = (): string => view?.container.querySelector('[data-bar]')?.textContent ?? '';

describe('a running setup holds the steps it opened with', () => {
  test('one page open for 25 minutes, drawn again: still counted; the next page: still counted, and a reload then finds them', async () => {
    const start = realNow();
    const storage = memory();
    rememberWalkedSteps(storage, ['Computer', 'Install', 'Pair'], start - MINUTE);
    const plain = `${own?.step}/${own?.of}`;
    Date.now = () => start;
    view = await mount(<Bar pageKey="first" storage={storage} />);
    expect(bar()).toBe(`${(own?.step ?? 0) + 3}/${(own?.of ?? 0) + 3}`);
    expect(bar()).not.toBe(plain);
    // 25 minutes on this one page: the drawing again (a state change, a sign-in coming back) is still counted
    Date.now = () => start + 25 * MINUTE;
    await view.render(<Bar pageKey="first" storage={storage} />);
    expect(bar()).toBe(`${(own?.step ?? 0) + 3}/${(own?.of ?? 0) + 3}`);
    // the next page: still counted, and the labels are written again, dated now (a reload inside the setup finds them)
    await view.render(<Bar pageKey="second" storage={storage} />);
    expect(bar()).toBe(`${(own?.step ?? 0) + 3}/${(own?.of ?? 0) + 3}`);
    expect(JSON.parse(storage.held.get(WALKED_STEPS_KEY) ?? '{}')).toEqual({
      v: 1,
      at: start + 25 * MINUTE,
      labels: ['Computer', 'Install', 'Pair'],
    });
  });

  test('a setup that ENDS clears them: nothing writes them back, a reload in the middle keeps them, the next setup begins at its own step 1', async () => {
    const start = realNow();
    const storage = memory();
    rememberWalkedSteps(storage, ['Computer', 'Install', 'Pair'], start - MINUTE);
    Date.now = () => start;
    const walked = `${(own?.step ?? 0) + 3}/${(own?.of ?? 0) + 3}`;
    view = await mount(<Bar pageKey="first" storage={storage} />);
    // a reload in the MIDDLE (a new mount, the key still there): still counted
    await view.unmount();
    view = await mount(<Bar pageKey="second" storage={storage} />);
    expect(bar()).toBe(walked);
    expect(storage.held.has(WALKED_STEPS_KEY)).toBe(true);
    // the last page still shows them until it is left; leaving ends the setup
    endWalkedSteps(storage);
    expect(bar()).toBe(walked);
    expect(storage.held.has(WALKED_STEPS_KEY)).toBe(false);
    // a page shown after the clearing writes nothing back
    await view.render(<Bar pageKey="third" storage={storage} />);
    expect(storage.held.has(WALKED_STEPS_KEY)).toBe(false);
    await view.unmount();
    // a setup opened right after begins at its own first step
    view = await mount(<Bar pageKey="first" storage={storage} />);
    expect(bar()).toBe(`${own?.step}/${own?.of}`);
  });

  test('a setup that OPENS after eleven idle minutes is plain, and writes nothing back', async () => {
    const start = realNow();
    const storage = memory();
    rememberWalkedSteps(storage, ['Computer', 'Install', 'Pair'], start - 11 * MINUTE);
    Date.now = () => start;
    view = await mount(<Bar pageKey="first" storage={storage} />);
    expect(bar()).toBe(`${own?.step}/${own?.of}`);
    await view.render(<Bar pageKey="second" storage={storage} />);
    expect(bar()).toBe(`${own?.step}/${own?.of}`);
    expect(JSON.parse(storage.held.get(WALKED_STEPS_KEY) ?? '{}').at).toBe(start - 11 * MINUTE);
  });
});
