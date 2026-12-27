import { describe, it } from 'bun:test';
import should from 'should';
import { askUnlessClaimed, TurnQuestionHeld, type TurnClaim } from '../../daemon/lib/over-guard.ts';

/** "Are you done?" and the over-without-done question: never both for one turn. */

const asking = () => {
  const asked: string[] = [];
  return { asked, ask: async () => (asked.push('asked'), { delivered: true, sendId: 's1' }) };
};

describe('the Warden’s question and the turn’s one claim', () => {
  it('should ask when it claimed the turn first', async () => {
    const { asked, ask } = asking();
    should(await askUnlessClaimed(async () => 'taken', ask)).eql({ delivered: true, sendId: 's1' });
    should(asked).have.length(1);
  });

  it('should stay quiet, saying the question is not its own, when the judge asked first or the claim could not be made or read', async () => {
    for (const claim of ['held', 'unknown'] as const) {
      const { asked, ask } = asking();
      await should(askUnlessClaimed(async (): Promise<TurnClaim> => claim, ask)).rejectedWith(TurnQuestionHeld);
      should(asked).have.length(0);
    }
    const { asked, ask } = asking();
    await should(
      askUnlessClaimed(async () => {
        throw new Error('down');
      }, ask),
    ).rejectedWith(TurnQuestionHeld);
    should(asked).have.length(0);
  });

  it('should ask as it always did when the Ferrets in front of it has no claim to make', async () => {
    const { asked, ask } = asking();
    await askUnlessClaimed(undefined, ask);
    should(asked).have.length(1);
  });
});
