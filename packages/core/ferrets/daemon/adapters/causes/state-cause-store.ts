import type { StatePort } from '@ferretry/kernel/contract';
import { FerretCauseFiles } from '../../../contract/index.ts';
import type { CauseStore } from '../../lib/ferrets/causes.ts';

/**
 * How much of the end of `causes.jsonl` a read looks at: about six thousand lines, where one ferret's starts, stops and
 * revives are a handful a day and the Warden's revive limits cap the rest.
 */
const READ_WINDOW_BYTES = 1024 * 1024;

/** A ferret's cause lines, kept in `state/ferrets/<ferret>/causes.jsonl` through the kernel's state port. */
export function stateCauseStore(state: Pick<StatePort, 'append' | 'tail'>): CauseStore {
  return {
    append: async (ferret, record) => {
      await state.append(FerretCauseFiles, record, ferret);
    },
    read: async ferret => (await state.tail(FerretCauseFiles, { maxBytes: READ_WINDOW_BYTES, name: ferret })).records,
  };
}
