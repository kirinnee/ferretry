import type { StatePort } from '@ferretry/kernel/contract';
import { SUGGESTIONS_STATE } from '../../../contract/index.ts';
import { EMPTY_SUGGESTIONS_FILE, type SuggestionsStore } from './service.ts';

const DAMAGED = 'the project suggestions file is damaged and cannot be read';

/** The suggestions file through the kernel's state port. Missing is empty; damaged throws (nothing is guessed). */
export function kernelSuggestionsStore(state: StatePort): SuggestionsStore {
  return {
    read: async () => {
      const read = await state.read(SUGGESTIONS_STATE);
      if (!read.ok) throw new Error(DAMAGED);
      return read.value ?? EMPTY_SUGGESTIONS_FILE;
    },
    update: async change => {
      const done = await state.update(SUGGESTIONS_STATE, current => change(current ?? EMPTY_SUGGESTIONS_FILE));
      if (!done.ok) throw new Error(DAMAGED);
    },
  };
}
