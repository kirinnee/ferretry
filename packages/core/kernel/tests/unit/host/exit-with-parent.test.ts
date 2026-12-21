import { describe, expect, test } from 'bun:test';
import { EXIT_WITH_PARENT, exitWithParent, type ParentWatch } from '../../../host/stop-signals.ts';

function watch(initial: number) {
  const state = {
    parent: initial,
    stops: 0,
    tick: undefined as (() => void) | undefined,
    inputEnd: undefined as (() => void) | undefined,
  };
  const seam: ParentWatch & { onInputEnd(fn: () => void): void } = {
    parent: () => state.parent,
    stop: () => {
      state.stops += 1;
    },
    every: (_ms, fn) => {
      state.tick = fn;
    },
    onInputEnd: fn => {
      state.inputEnd = fn;
    },
  };
  return { state, seam };
}

describe('a process that ends with its parent', () => {
  test('does nothing unless a parent pid is named', () => {
    for (const value of [undefined, '', 'abc', '0', '-4', '1.5']) {
      const { state, seam } = watch(7);
      exitWithParent(value === undefined ? {} : { [EXIT_WITH_PARENT]: value }, seam);
      expect(state.tick).toBeUndefined();
      expect(state.inputEnd).toBeUndefined();
      expect(state.stops).toBe(0);
    }
  });

  test('stays while the named process is still its parent, and stops once, when the parent changes', () => {
    const { state, seam } = watch(1234);
    exitWithParent({ [EXIT_WITH_PARENT]: '1234' }, seam);
    expect(state.stops).toBe(0);
    state.tick?.();
    expect(state.stops).toBe(0);
    state.parent = 1; // reparented to init
    state.tick?.();
    state.tick?.();
    expect(state.stops).toBe(1);
  });

  test('stops at once when the parent was already gone before it looked', () => {
    const { state, seam } = watch(1);
    exitWithParent({ [EXIT_WITH_PARENT]: '1234' }, seam);
    expect(state.stops).toBe(1);
  });

  test('stops on pipe EOF while the updater is still alive, only once across both stop sources', () => {
    const { state, seam } = watch(1234);
    exitWithParent({ [EXIT_WITH_PARENT]: '1234' }, seam);
    expect(state.inputEnd).toBeFunction();
    state.inputEnd?.();
    state.inputEnd?.();
    state.parent = 1;
    state.tick?.();
    expect(state.stops).toBe(1);
  });
});
