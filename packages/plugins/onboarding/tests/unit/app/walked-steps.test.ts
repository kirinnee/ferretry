import { afterEach, describe, expect, test } from 'bun:test';
import { rememberWalkedSteps, WALKED_STEPS_KEY, type WalkedStorage } from '@ferretry/std';
import { EMPTY_LEDGER, flattenFlow, type PairedDaemon } from '../../../app/lib/index.ts';
import { pagesOf, progressOf } from '../../../app/features/setup-flow/flow-model.ts';
import { forgetWalkedSteps, walkedStepsOnce, withWalkedSteps } from '../../../app/features/setup-flow/walked-steps.ts';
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

afterEach(() => forgetWalkedSteps());

describe('the setup bar after a pairing from the /start stepper', () => {
  test('begins with the steps already walked, counted as done in front of its own', () => {
    expect(own).toBeDefined();
    const walked = withWalkedSteps(own, ['Computer', 'Install', 'Pair']);
    expect(walked?.segments.slice(0, 3)).toEqual([
      { id: 'walked-0', label: 'Computer' },
      { id: 'walked-1', label: 'Install' },
      { id: 'walked-2', label: 'Pair' },
    ]);
    expect(walked?.segments.slice(3)).toEqual(own?.segments ?? []);
    expect(walked?.step).toBe((own?.step ?? 0) + 3);
    expect(walked?.of).toBe((own?.of ?? 0) + 3);
    // the lit segment stays the flow's own page, so the three before it read as done
    expect(walked?.current).toBe(own?.current);
  });

  test('looks exactly as it does today when nothing was walked, or when there is no bar', () => {
    expect(withWalkedSteps(own, [])).toBe(own);
    expect(withWalkedSteps(undefined, ['Computer'])).toBeUndefined();
  });

  test('takes the labels from the tab once, keeps them for this document, and forgets them on request', () => {
    const storage = memory();
    rememberWalkedSteps(storage, ['Computer', 'Install', 'Pair']);
    expect(walkedStepsOnce(storage)).toEqual(['Computer', 'Install', 'Pair']);
    expect(storage.held.has(WALKED_STEPS_KEY)).toBe(false);
    // a later render of the same flow reads the kept ones, not the emptied storage
    expect(walkedStepsOnce(storage)).toEqual(['Computer', 'Install', 'Pair']);
    forgetWalkedSteps();
    expect(walkedStepsOnce(storage)).toEqual([]);
  });

  test('is nothing for a setup opened any other way', () => {
    expect(walkedStepsOnce(memory())).toEqual([]);
    expect(walkedStepsOnce(undefined)).toEqual([]);
  });
});
