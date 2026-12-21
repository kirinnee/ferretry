import type { SendLedger } from '../../../contract/index.ts';
import type { TailRouting } from './routing.ts';

/** Old pane actors see only their own rows. Public reads and the durable ledger retain every transport owner. */
export function mailboxActorLedger(ledger: SendLedger, tail: TailRouting | undefined): SendLedger {
  if (tail === undefined) return ledger;
  return {
    list: async id =>
      (await tail.trackerRows(id, await ledger.list(id))).filter(row => row.owner !== 'tail' && row.passive !== true),
    accept: ledger.accept.bind(ledger),
    settle: ledger.settle.bind(ledger),
    revise: ledger.revise.bind(ledger),
    withdraw: ledger.withdraw.bind(ledger),
  };
}
