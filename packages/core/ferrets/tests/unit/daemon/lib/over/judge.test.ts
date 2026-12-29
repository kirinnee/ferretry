import { describe, it } from 'bun:test';
import should from 'should';
import {
  type AskedFact,
  decideOver,
  mayAsk,
  type OverFacts,
  presentTurnOver,
  wardenMayClaim,
} from '../../../../../daemon/lib/over/judge.ts';

/**
 * A helper that went idle at 90 s, ten seconds ago, after a turn that ended at 85 s, with nothing of its own going on and
 * nothing typed since, while somebody waits: the one case that asks.
 */
const quiet: OverFacts = {
  nowMs: 100_000,
  leased: true,
  helper: true,
  idleSinceMs: 90_000,
  declared: false,
  openWait: false,
  screen: 'clear',
  pending: 'none',
  lastHandedAtMs: undefined,
  lastWorkAtMs: undefined,
  helpers: 'none',
  background: 'none',
  ends: [{ atMs: 85_000, some: false }],
  beganAtMs: undefined,
  asked: undefined,
};
const facts = (change: Partial<OverFacts>): OverFacts => ({ ...quiet, ...change });
const end = (atMs: number, some = false) => ({ atMs, some });

describe('when a helper is asked whether its turn is over without done', () => {
  it('should ask once the wait begins on a helper that has long been idle', () => {
    should(decideOver(quiet)).eql({ do: 'ask', asked: false });
  });

  it('should be over only when an end was reported and nothing says another turn is on its way', () => {
    should(presentTurnOver(facts({ ends: [] }))).equal(false);
    should(presentTurnOver(facts({ beganAtMs: 85_000 }))).equal(false);
    should(presentTurnOver(facts({ beganAtMs: 86_000 }))).equal(false);
    should(presentTurnOver(facts({ beganAtMs: 84_999 }))).equal(true);
    should(presentTurnOver(facts({ lastHandedAtMs: 85_000 }))).equal(false);
    should(presentTurnOver(facts({ lastHandedAtMs: 86_000 }))).equal(false);
    should(presentTurnOver(facts({ lastHandedAtMs: 84_999 }))).equal(true);
    should(decideOver(facts({ ends: [] }))).eql({ do: 'nothing', asked: false });
    should(decideOver(facts({ lastHandedAtMs: 90_000 }))).eql({ do: 'nothing', asked: false });
  });

  it('should never ask when nobody waits', () => {
    should(decideOver(facts({ leased: false }))).eql({ do: 'nothing', asked: false });
  });

  it('should never ask a ferret that is not a helper on this machine (interactive, parentless, remote or ended)', () => {
    should(decideOver(facts({ helper: false }))).eql({ do: 'nothing', asked: false });
  });

  it('should never ask before it has been idle five seconds without a break, nor when it is not idle', () => {
    should(decideOver(facts({ idleSinceMs: 96_000 }))).eql({ do: 'nothing', asked: false });
    should(decideOver(facts({ idleSinceMs: 95_000 }))).eql({ do: 'ask', asked: false });
    should(decideOver(facts({ idleSinceMs: undefined }))).eql({ do: 'nothing', asked: false });
  });

  it('should never ask a helper that declared a wait or long work', () => {
    should(mayAsk(facts({ declared: true }))).equal(false);
  });

  it('should be over, unasked, when it waits for nothing it named, and only while nothing of its own goes on', () => {
    const open = (change: Partial<OverFacts> = {}) => decideOver(facts({ openWait: true, ...change }));
    const over = { do: 'over', asked: false, sinceMs: 85_000 } as const;
    should(open()).eql(over);
    const nothing = { do: 'nothing', asked: false } as const;
    for (const change of [
      { leased: false },
      { helper: false },
      { declared: true },
      { idleSinceMs: 96_000 },
      { screen: 'busy' as const },
      { pending: 'some' as const },
      { helpers: 'some' as const },
      // A job of its own, or one nobody can rule out: that is what it waits for.
      { background: 'some' as const },
      { background: 'unknown' as const },
      { ends: [] },
      { beganAtMs: 86_000 },
      { lastHandedAtMs: 86_000 },
    ])
      should(open(change)).eql(nothing);
    // A question that was refused was never put; one of older work is spent; the Warden's does not hold the word back.
    should(open({ asked: { over: { atMs: 80_000, refusedAtMs: 81_000 } } })).eql(over);
    should(open({ lastWorkAtMs: 82_000, asked: { over: { atMs: 80_000, deliveredAtMs: 81_000 } } })).eql(over);
    should(open({ asked: { warden: { atMs: 95_000 } } })).eql(over);
    // One that is still out is answered first.
    should(open({ asked: { over: { atMs: 91_000 } } })).eql({ do: 'resend', asked: true });
    should(open({ asked: { over: { atMs: 91_000, deliveredAtMs: 92_000 } } })).eql({ do: 'nothing', asked: true });
  });

  it('should never ask while its screen shows a question, a dialog, a draft or a usage limit, or cannot be read', () => {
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
});

describe('a claim of the Warden', () => {
  it('should hold a new question back while the same idle goes on, and never be followed up', () => {
    const asked: AskedFact = { warden: { atMs: 95_000 } };
    should(decideOver(facts({ asked, idleSinceMs: 90_000 }))).eql({ do: 'nothing', asked: true });
    should(decideOver(facts({ asked, idleSinceMs: undefined }))).eql({ do: 'nothing', asked: true });
  });

  it('should be spent as soon as the present idle began after it, and the judge may then ask its own', () => {
    const asked: AskedFact = { warden: { atMs: 80_000 } };
    should(decideOver(facts({ asked, idleSinceMs: 90_000 }))).eql({ do: 'ask', asked: false });
    should(decideOver(facts({ asked, idleSinceMs: 80_000 }))).eql({ do: 'nothing', asked: true });
  });

  it('should leave the judge’s question to the judge: over is said whatever the Warden claimed after it', () => {
    const asked: AskedFact = { over: { atMs: 86_000, deliveredAtMs: 86_500 }, warden: { atMs: 89_000 } };
    should(decideOver(facts({ asked, ends: [end(85_000), end(88_000), end(91_000)], lastHandedAtMs: 89_500 }))).eql({
      do: 'over',
      asked: true,
      sinceMs: 91_000,
    });
  });

  it('should not ask a second question for the same work after the Warden asked in between', () => {
    // The judge asked, the helper answered, the Warden asked and was answered without done: still the judge's one question.
    const asked: AskedFact = { over: { atMs: 86_000, deliveredAtMs: 86_500 }, warden: { atMs: 89_000 } };
    const after = decideOver(facts({ asked, ends: [end(85_000), end(88_000), end(91_000)], lastHandedAtMs: 89_500 }));
    should(after.do).equal('over');
  });
});

describe('when the Warden may claim', () => {
  const claimed: AskedFact = { over: { atMs: 86_000 } };

  it('should be free when the judge has no part', () => {
    should(wardenMayClaim({}, 90_000, undefined)).equal(true);
    should(wardenMayClaim({ warden: { atMs: 95_000 } }, undefined, undefined)).equal(true);
  });

  it('should wait for an idle that began after the judge’s question was delivered, else refused, else claimed', () => {
    should(wardenMayClaim({ over: { atMs: 86_000, deliveredAtMs: 86_500 } }, 90_000, undefined)).equal(true);
    should(wardenMayClaim({ over: { atMs: 86_000, deliveredAtMs: 86_500 } }, 86_500, undefined)).equal(false);
    should(wardenMayClaim({ over: { atMs: 86_000, refusedAtMs: 86_200 } }, 90_000, undefined)).equal(true);
    // A question nobody saw delivered (the wait was closed while it was queued) never blocks it for the whole launch.
    should(wardenMayClaim(claimed, 90_000, undefined)).equal(true);
    should(wardenMayClaim(claimed, 86_000, undefined)).equal(false);
    should(wardenMayClaim(claimed, undefined, undefined)).equal(false);
  });

  it('should be free too when a turn END was reported after the hand-over, even if the registry never saw an idle begin', () => {
    // A very short answer turn: no stateAt moved, but the end came after the question was delivered.
    const delivered: AskedFact = { over: { atMs: 86_000, deliveredAtMs: 86_500 } };
    should(wardenMayClaim(delivered, 86_000, 88_000)).equal(true);
    should(wardenMayClaim(delivered, 86_000, 86_500)).equal(false);
    should(wardenMayClaim(delivered, 86_000, 86_000)).equal(false);
    should(wardenMayClaim(delivered, undefined, undefined)).equal(false);
  });
});

describe('what the judge does after its own question was claimed', () => {
  const claimed: AskedFact = { over: { atMs: 86_000 } };
  /** Delivered at 86.5 s; the answering turn ended at 88 s and the registry says idle since 90 s. */
  const delivered: AskedFact = { over: { atMs: 86_000, deliveredAtMs: 86_500 } };
  const answered = { asked: delivered, ends: [end(85_000), end(88_000)], lastHandedAtMs: 86_400 };
  it('should hand the question over again until its delivery is known, only while somebody waits', () => {
    should(decideOver(facts({ asked: claimed }))).eql({ do: 'resend', asked: true });
    should(decideOver(facts({ asked: claimed, leased: false }))).eql({ do: 'nothing', asked: true });
  });

  it('should say nothing while the answering turn has not ended: the only end is the old turn’s', () => {
    should(decideOver(facts({ asked: delivered, lastHandedAtMs: 86_400 }))).eql({ do: 'nothing', asked: true });
    should(decideOver(facts({ asked: delivered, ends: [end(86_500)] }))).eql({ do: 'nothing', asked: true });
  });

  it('should say over at the LAST end after the delivery, however many ends came', () => {
    should(decideOver(facts(answered))).eql({ do: 'over', asked: true, sinceMs: 88_000 });
    // A Stop hook that blocks once: two reports for one answer turn.
    should(decideOver(facts({ ...answered, ends: [end(85_000), end(88_000), end(89_000)] }))).eql({
      do: 'over',
      asked: true,
      sinceMs: 89_000,
    });
  });

  it('should take the word away when a message is typed or a turn begins after that end', () => {
    should(decideOver(facts({ ...answered, lastHandedAtMs: 88_500 }))).eql({ do: 'nothing', asked: true });
    should(decideOver(facts({ ...answered, beganAtMs: 89_000 }))).eql({ do: 'nothing', asked: true });
  });

  it('should not say over while a fact does not hold again (it declared a wait, a message waits, or it works again)', () => {
    should(decideOver(facts({ ...answered, declared: true }))).eql({ do: 'nothing', asked: true });
    should(decideOver(facts({ ...answered, pending: 'some' }))).eql({ do: 'nothing', asked: true });
    should(decideOver(facts({ ...answered, idleSinceMs: 97_000 }))).eql({ do: 'nothing', asked: true });
  });

  it('should ask once more for NEW WORK: a message that is not Ferretry’s own, typed after the claim', () => {
    should(decideOver(facts({ ...answered, lastWorkAtMs: 85_900 }))).eql({ do: 'over', asked: true, sinceMs: 88_000 });
    should(decideOver(facts({ ...answered, lastWorkAtMs: 86_001, lastHandedAtMs: 86_001, ends: [end(88_000)] }))).eql({
      do: 'ask',
      asked: false,
    });
    should(decideOver(facts({ ...answered, lastWorkAtMs: 87_000, declared: true }))).eql({
      do: 'nothing',
      asked: false,
    });
  });

  it('should ask once more when the answer’s end said something runs in the background and a later end came', () => {
    const waiting = { asked: delivered, ends: [end(85_000), end(88_000, true), end(89_500)] };
    should(decideOver(facts(waiting))).eql({ do: 'ask', asked: false });
    // The same with no later end: still waiting, nothing is over (the word is background some, so nothing is asked anyway).
    should(decideOver(facts({ asked: delivered, ends: [end(85_000), end(88_000, true)], background: 'some' }))).eql({
      do: 'nothing',
      asked: true,
    });
    // A later end after an answer that said none is the same answer's: over.
    should(decideOver(facts({ asked: delivered, ends: [end(85_000), end(88_000), end(89_500)] }))).eql({
      do: 'over',
      asked: true,
      sinceMs: 89_500,
    });
  });

  it('should never ask again, nor say over, for a question Mailbox refused, until an idle began after the refusal', () => {
    const refused: AskedFact = { over: { atMs: 86_000, refusedAtMs: 86_200 } };
    should(decideOver(facts({ asked: refused, idleSinceMs: 86_000 }))).eql({ do: 'nothing', asked: false });
    should(decideOver(facts({ asked: refused, ends: [end(88_000), end(89_000)], idleSinceMs: 86_100 }))).eql({
      do: 'nothing',
      asked: false,
    });
    // One try for each idle: the present idle began after the refusal.
    should(decideOver(facts({ asked: refused, idleSinceMs: 90_000 }))).eql({ do: 'ask', asked: false });
  });
});
