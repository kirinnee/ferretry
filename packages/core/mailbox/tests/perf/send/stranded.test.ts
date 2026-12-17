import { describe, it } from 'bun:test';
import should from 'should';
import {
  type LedgerRecord as SendRecord,
  retractedText,
  strandedSend,
  turnFileInstruction,
} from '../../../contract/index.ts';
import { at } from '../../support/instant.ts';

/**
 * The taken-back rule on a long-lived lead's ledger. Its answer is proved in `tests/unit/send/stranded.test.ts` at a small
 * size; the claim here is the SPEED: every delivered send used to be compared with every other (133 s for 20,154 sends on
 * 2026-12-16, holding the daemon's event loop), and one look is now one pass over the ledger.
 */
describe('a 20,000-send lead’s box', () => {
  it('is looked at in well under a second', () => {
    const home = '/Users/erng/.ferretry/state/sessions';
    const size = 20_154;
    const start = Date.parse('2026-11-07T00:00:00.000Z');
    const records: SendRecord[] = Array.from({ length: size }, (_, index) => ({
      sendId: `send-${String(index)}`,
      acceptedAt: at(new Date(start + index * 60_000).toISOString()),
      acceptedTurn: 11,
      path: 'turn-file',
      message: 'a long message the person wrote',
      matchText: turnFileInstruction(`${home}/mvgrhw4h-8d1d074e/turns/turn-${String(index + 1)}.md`),
      turn: index + 1,
      fate: 'delivered',
    }));
    const newest = records[size - 1];

    const began = performance.now();
    const retracted = records.filter(candidate => retractedText(candidate, records) !== undefined);
    const stranded = strandedSend(newest?.matchText ?? '', records);
    const took = performance.now() - began;

    should(retracted).eql([newest]);
    should(stranded?.sendId).equal(newest?.sendId);
    should(took).be.below(1_000);
  });
});
