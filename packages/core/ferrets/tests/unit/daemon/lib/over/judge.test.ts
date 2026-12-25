import { describe, it } from 'bun:test';
import should from 'should';
import { claimHolds, decideOver, mayAsk, type OverFacts } from '../../../../../daemon/lib/over/judge.ts';

/** A helper that has sat idle for ten seconds with nothing of its own going on, and somebody waits: the one case that asks. */
const quiet: OverFacts = {
  nowMs: 100_000,
  leased: true,
  helper: true,
  idleMs: 10_000,
  declared: false,
  screen: 'clear',
  pending: 'none',
  helpers: 'none',
  background: 'none',
  ends: [{ atMs: 90_000 }],
  beganAtMs: undefined,
  asked: undefined,
};
const facts = (change: Partial<OverFacts>): OverFacts => ({ ...quiet, ...change });

describe('when a helper is asked whether its turn is over without done', () => {
  it('should ask once the wait begins on a helper that has long been idle', () => {
    should(decideOver(quiet)).eql({ do: 'ask', asked: false });
  });

  it('should ask only when the end of the present turn was reported: none seen, or a turn that began after the last end, is not over', () => {
    should(decideOver(facts({ ends: [] }))).eql({ do: 'nothing', asked: false });
    should(decideOver(facts({ beganAtMs: 95_000 }))).eql({ do: 'nothing', asked: false });
    should(decideOver(facts({ beganAtMs: 90_000 }))).eql({ do: 'ask', asked: false });
    should(decideOver(facts({ beganAtMs: 80_000 }))).eql({ do: 'ask', asked: false });
  });

  it('should never ask when nobody waits', () => {
    should(decideOver(facts({ leased: false }))).eql({ do: 'nothing', asked: false });
  });

  it('should never ask a ferret that is not a helper on this machine (interactive, parentless, remote or ended)', () => {
    should(decideOver(facts({ helper: false }))).eql({ do: 'nothing', asked: false });
  });

  it('should never ask before it has been idle five seconds without a break, nor when it is not idle', () => {
    should(decideOver(facts({ idleMs: 4_000 }))).eql({ do: 'nothing', asked: false });
    should(decideOver(facts({ idleMs: 5_000 }))).eql({ do: 'ask', asked: false });
    should(decideOver(facts({ idleMs: undefined }))).eql({ do: 'nothing', asked: false });
  });

  it('should never ask a helper that declared a wait or long work', () => {
    should(mayAsk(facts({ declared: true }))).equal(false);
  });

  it('should never ask while its screen shows a question, a dialog or a draft, or cannot be read', () => {
    should(mayAsk(facts({ screen: 'busy' }))).equal(false);
    should(mayAsk(facts({ screen: 'unknown' }))).equal(false);
  });

  it('should never ask while a message is queued or being typed, or when that cannot be read', () => {
    should(mayAsk(facts({ pending: 'some' }))).equal(false);
    should(mayAsk(facts({ pending: 'unknown' }))).equal(false);
  });

  it('should never ask a helper that leads a live helper, or whose helpers cannot be read', () => {
    should(mayAsk(facts({ helpers: 'some' }))).equal(false);
    should(mayAsk(facts({ helpers: 'unknown' }))).equal(false);
  });

  it('should never ask while anything runs in the background, or when that is not known', () => {
    should(mayAsk(facts({ background: 'some' }))).equal(false);
    should(mayAsk(facts({ background: 'unknown' }))).equal(false);
  });

  it('should stay quiet when the Warden already claimed this turn’s question, and never follow it up', () => {
    const asked = { by: 'warden', atMs: 50_000 } as const;
    should(decideOver(facts({ asked, ends: [{ atMs: 40_000 }] }))).eql({ do: 'nothing', asked: true });
  });

  it('should ask its own once the Warden’s claim is spent by ONE end of a turn after it', () => {
    const asked = { by: 'warden', atMs: 50_000 } as const;
    should(decideOver(facts({ asked, ends: [{ atMs: 60_000 }] }))).eql({ do: 'ask', asked: false });
  });
});

describe('what the judge does after its own question was claimed', () => {
  const claimed = { by: 'over', atMs: 95_000 } as const;

  it('should hand the question over again until its delivery is known, only while somebody waits', () => {
    should(decideOver(facts({ asked: claimed }))).eql({ do: 'resend', asked: true });
    should(decideOver(facts({ asked: claimed, leased: false }))).eql({ do: 'nothing', asked: true });
  });

  it('should not count an end between the claim and the delivery: the question is out and no answer yet', () => {
    // 95 300 is the old turn's late report: it comes after the claim (95 000) but before the delivery (96 000).
    const asked = { ...claimed, deliveredAtMs: 96_000 };
    should(decideOver(facts({ asked, ends: [{ atMs: 95_300 }] }))).eql({ do: 'nothing', asked: true });
    // An end of a question that was handed over but is not known delivered counts for nothing at all.
    should(decideOver(facts({ asked: claimed, ends: [{ atMs: 95_300 }, { atMs: 95_900 }] }))).eql({
      do: 'resend',
      asked: true,
    });
  });

  it('should never ask again, nor say over, for a question Mailbox refused: it was never put', () => {
    const asked = { ...claimed, refused: true } as const;
    should(decideOver(facts({ asked }))).eql({ do: 'nothing', asked: false });
    should(decideOver(facts({ asked, ends: [{ atMs: 97_000 }, { atMs: 98_000 }, { atMs: 99_000 }] }))).eql({
      do: 'nothing',
      asked: false,
    });
  });

  it('should take the word away when the next turn BEGINS, not when it ends', () => {
    const asked = { ...claimed, deliveredAtMs: 96_000 };
    const ends = [{ atMs: 97_500 }];
    should(decideOver(facts({ asked, ends, beganAtMs: 97_000 }))).eql({ do: 'over', asked: true, sinceMs: 97_500 });
    should(decideOver(facts({ asked, ends, beganAtMs: 98_000 }))).eql({ do: 'nothing', asked: true });
  });

  it('should say nothing while the answering turn has not ended', () => {
    const asked = { ...claimed, deliveredAtMs: 96_000 };
    should(decideOver(facts({ asked }))).eql({ do: 'nothing', asked: true });
  });

  it('should say over when the first turn end after the delivery arrives and every fact holds again', () => {
    const asked = { ...claimed, deliveredAtMs: 96_000 };
    should(decideOver(facts({ asked, ends: [{ atMs: 90_000 }, { atMs: 97_500 }] }))).eql({
      do: 'over',
      asked: true,
      sinceMs: 97_500,
    });
  });

  it('should not take a turn end that was on its way before the delivery for the answer', () => {
    const asked = { ...claimed, deliveredAtMs: 96_000 };
    should(decideOver(facts({ asked, ends: [{ atMs: 95_900 }] }))).eql({ do: 'nothing', asked: true });
    should(decideOver(facts({ asked, ends: [{ atMs: 96_000 }] }))).eql({ do: 'nothing', asked: true });
  });

  it('should not say over while a fact does not hold again (it declared a wait, a message waits, or it works again)', () => {
    const asked = { ...claimed, deliveredAtMs: 96_000 };
    const ends = [{ atMs: 97_500 }];
    should(decideOver(facts({ asked, ends, declared: true }))).eql({ do: 'nothing', asked: true });
    should(decideOver(facts({ asked, ends, pending: 'some' }))).eql({ do: 'nothing', asked: true });
    should(decideOver(facts({ asked, ends, idleMs: 2_000 }))).eql({ do: 'nothing', asked: true });
  });

  it('should take the word away at a later turn and allow one new question', () => {
    const asked = { ...claimed, deliveredAtMs: 96_000 };
    const ends = [{ atMs: 97_500 }, { atMs: 98_500 }];
    should(decideOver(facts({ asked, ends }))).eql({ do: 'ask', asked: false });
    should(decideOver(facts({ asked, ends, declared: true }))).eql({ do: 'nothing', asked: false });
  });

  it('should keep asking nothing after signal waiting until the next turn ends', () => {
    const asked = { ...claimed, deliveredAtMs: 96_000 };
    should(decideOver(facts({ asked, ends: [{ atMs: 97_500 }], declared: true }))).eql({ do: 'nothing', asked: true });
  });
});

describe('how long a claim holds a turn', () => {
  it('should hold with no claim, never', () => {
    should(claimHolds(undefined, [])).equal(false);
  });

  it('should spend the Warden’s claim after one end of a turn, counted from the claim', () => {
    should(claimHolds({ by: 'warden', atMs: 5 }, [{ atMs: 10 }])).equal(false);
    should(claimHolds({ by: 'warden', atMs: 15 }, [{ atMs: 10 }, { atMs: 20 }])).equal(false);
    should(claimHolds({ by: 'warden', atMs: 25 }, [{ atMs: 10 }, { atMs: 20 }])).equal(true);
  });

  it('should hold the judge’s own claim for two ends counted from its DELIVERY, and for ever until it is delivered', () => {
    const ends = [{ atMs: 10 }, { atMs: 20 }];
    should(claimHolds({ by: 'over', atMs: 5 }, ends)).equal(true);
    should(claimHolds({ by: 'over', atMs: 5, deliveredAtMs: 15 }, ends)).equal(true);
    should(claimHolds({ by: 'over', atMs: 5, deliveredAtMs: 5 }, ends)).equal(false);
  });
});
