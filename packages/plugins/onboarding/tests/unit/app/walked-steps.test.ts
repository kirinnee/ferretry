import { describe, expect, test } from 'bun:test';
import { rememberWalkedSteps, WALKED_STEPS_KEY, type WalkedStorage } from '@ferretry/std';
import { EMPTY_LEDGER, flattenFlow, type PairedDaemon } from '../../../app/lib/index.ts';
import { pagesOf, progressOf } from '../../../app/features/setup-flow/flow-model.ts';
import {
  keepWalkedStepsFresh,
  walkedStepsNow,
  withWalkedSteps,
} from '../../../app/features/setup-flow/walked-steps.ts';
import { fakeDaemon } from '../../fixtures/fake-steps/index.ts';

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
const daemon = (): PairedDaemon => ({ ...fakeDaemon(A, 'Studio') });
const flow = flattenFlow({ journey: 'add-daemon', target: A, daemons: [daemon()], ledger: EMPTY_LEDGER });
const pages = pagesOf(flow);
const none = new Set<string>();
const own = progressOf(flow, pages, none, none, pages[0]?.key ?? '');

describe('the setup bar after a pairing from the /start stepper', () => {
  test('begins with the steps already walked, counted as done in front of its own', () => {
    expect(own).toBeDefined();
    const walked = withWalkedSteps(own, ['Computer', 'Install', 'Pair']);
    expect(walked?.segments.slice(0, 3)).toEqual([
      { id: 'walked-0', label: 'Computer' },
      { id: 'walked-1', label: 'Install' },
      { id: 'walked-2', label: 'Pair' },
    ]);
    expect(walked?.segments.slice(3)).toEqual([...(own?.segments ?? [])]);
    expect(walked?.step).toBe((own?.step ?? 0) + 3);
    expect(walked?.of).toBe((own?.of ?? 0) + 3);
    // the lit segment stays the flow's own page, so the three before it read as done
    expect(walked?.current).toBe(own?.current);
  });

  test('looks exactly as it does today when nothing was walked, or when there is no bar', () => {
    expect(withWalkedSteps(own, [])).toBe(own);
    expect(withWalkedSteps(undefined, ['Computer'])).toBeUndefined();
  });

  test('reads the labels from the tab on every render and keeps them in storage, so a reload or a sign-in inside the setup loses none', () => {
    const storage = memory();
    rememberWalkedSteps(storage, ['Computer', 'Install', 'Pair']);
    for (let render = 0; render < 3; render += 1)
      expect(walkedStepsNow(storage)).toEqual(['Computer', 'Install', 'Pair']);
    expect(storage.held.has(WALKED_STEPS_KEY)).toBe(true);
    // "Step 5 of 9" stays 5 of 9 on the page after a leave-and-return
    const first = withWalkedSteps(own, walkedStepsNow(storage));
    const again = withWalkedSteps(own, walkedStepsNow(storage));
    expect(again).toEqual(first);
  });

  test('stays while a setup is open (each page shown renews the time), and is plain when a setup opens after 11 idle minutes', () => {
    const storage = memory();
    const start = Date.now() - 25 * 60_000;
    rememberWalkedSteps(storage, ['Computer', 'Install', 'Pair'], start);
    // the first page is shown 9 minutes in, then every 9: the flow draws 5 of 9 at minute 25 too
    const realNow = Date.now;
    try {
      for (const minute of [9, 18]) {
        Date.now = () => start + minute * 60_000;
        keepWalkedStepsFresh(storage);
      }
      Date.now = () => start + 25 * 60_000;
      expect(walkedStepsNow(storage)).toEqual(['Computer', 'Install', 'Pair']);
      // nobody has the setup open for 11 minutes, then it opens new
      Date.now = () => start + 25 * 60_000 + 11 * 60_000;
      keepWalkedStepsFresh(storage);
      expect(walkedStepsNow(storage)).toEqual([]);
      expect(withWalkedSteps(own, walkedStepsNow(storage))).toBe(own);
    } finally {
      Date.now = realNow;
    }
  });

  test('is nothing after ten minutes, and for a setup opened any other way', () => {
    const old = memory();
    rememberWalkedSteps(old, ['Computer', 'Pair'], Date.now() - 11 * 60_000);
    expect(walkedStepsNow(old)).toEqual([]);
    expect(walkedStepsNow(memory())).toEqual([]);
    expect(walkedStepsNow(undefined)).toEqual([]);
  });
});
