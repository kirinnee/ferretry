/** One page's cast follows the quickest wish of its viewers, changes at most once a second, and a viewer that leaves takes its wish along. */
import { describe, it } from 'bun:test';
import should from 'should';
import type { FrameClock, FrameTimer } from '../../../daemon/stream/contracts.ts';
import {
  CAST_PACE_CHANGE_MS,
  CastPace,
  castMsOf,
  crispOf,
  FASTEST_CAST_MS,
  ORDINARY_CAST_MS,
  SLOWEST_CAST_MS,
} from '../../../daemon/stream/cast-pace.ts';

class Clock implements FrameClock {
  at = 10_000;
  private due: { readonly at: number; readonly run: () => void } | undefined;
  cancelled = 0;
  now(): number {
    return this.at;
  }
  schedule(run: () => void, delayMs: number): FrameTimer {
    this.due = { at: this.at + delayMs, run };
    return {
      cancel: () => {
        this.cancelled += 1;
        this.due = undefined;
      },
    };
  }
  get armed(): number | undefined {
    return this.due === undefined ? undefined : this.due.at - this.at;
  }
  advance(ms: number): void {
    this.at += ms;
    const due = this.due;
    if (due === undefined || due.at > this.at) return;
    this.due = undefined;
    due.run();
  }
}

const build = () => {
  const clock = new Clock();
  const applied: number[] = [];
  const pace = new CastPace(clock, castMs => applied.push(castMs));
  return { clock, applied, pace };
};

describe('the pace wishes come to', () => {
  it('is the quickest wish, a viewer that said nothing counted at the ordinary pace, inside 33 to 200 ms', () => {
    should(castMsOf([])).equal(ORDINARY_CAST_MS);
    should(castMsOf([undefined])).equal(ORDINARY_CAST_MS);
    should(castMsOf([34, undefined, 200])).equal(ORDINARY_CAST_MS - 32);
    should(castMsOf([200, 120])).equal(120);
    should(castMsOf([5])).equal(FASTEST_CAST_MS);
    should(castMsOf([900])).equal(SLOWEST_CAST_MS);
    should(castMsOf([40.4])).equal(40);
  });
});

describe('one page cast pace', () => {
  it('starts at the ordinary pace, and puts the first change in effect at once', () => {
    const { applied, pace } = build();
    should(pace.current()).equal(ORDINARY_CAST_MS);
    pace.want([{ castMs: 34 }]);
    should(applied).deepEqual([34]);
    should(pace.current()).equal(34);
  });

  it('applies nothing when the wishes come to the pace already in effect', () => {
    const { applied, pace } = build();
    pace.want([{ castMs: undefined }]);
    pace.want([{ castMs: ORDINARY_CAST_MS }, { castMs: 200 }]);
    should(applied).deepEqual([]);
  });

  it('holds a second change until the second is over, and then puts in effect the newest wish only', () => {
    const { clock, applied, pace } = build();
    pace.want([{ castMs: 34 }]);
    clock.advance(100);
    pace.want([{ castMs: 200 }]);
    pace.want([{ castMs: 100 }]);
    should(applied).deepEqual([34]);
    should(clock.armed).equal(CAST_PACE_CHANGE_MS - 100);
    clock.advance(CAST_PACE_CHANGE_MS - 100);
    should(applied).deepEqual([34, 100]);
    should(pace.current()).equal(100);
  });

  it('puts nothing in effect when the wishes are back where they were by the time the second is over', () => {
    const { clock, applied, pace } = build();
    pace.want([{ castMs: 34 }]);
    clock.advance(100);
    pace.want([{ castMs: 200 }]);
    pace.want([{ castMs: 34 }]);
    clock.advance(CAST_PACE_CHANGE_MS);
    should(applied).deepEqual([34]);
  });

  it('puts a change in effect at once when the last change is a second old', () => {
    const { clock, applied, pace } = build();
    pace.want([{ castMs: 34 }]);
    clock.advance(CAST_PACE_CHANGE_MS);
    pace.want([{ castMs: 120 }]);
    should(applied).deepEqual([34, 120]);
  });

  it('says nothing more after it is disposed, and leaves no timer behind', () => {
    const { clock, applied, pace } = build();
    pace.want([{ castMs: 34 }]);
    clock.advance(10);
    pace.want([{ castMs: 200 }]);
    should(clock.armed).not.be.undefined();
    pace.dispose();
    should(clock.cancelled).equal(1);
    pace.want([{ castMs: 100 }]);
    clock.advance(CAST_PACE_CHANGE_MS);
    should(applied).deepEqual([34]);
  });
});

describe('crisp pictures while the page moves', () => {
  it('are asked for only when every viewer wishes them, and for nobody when nobody watches', () => {
    should(crispOf([])).equal(false);
    should(crispOf([{ crisp: true }])).equal(true);
    should(crispOf([{ crisp: true }, { crisp: false }])).equal(false);
    should(crispOf([{ crisp: true }, {}])).equal(false);
  });

  it('are put in effect as the pace is: at once, then at most once a second, the newest wish last', () => {
    const clock = new Clock();
    const applied: unknown[] = [];
    const pace = new CastPace(clock, (castMs, crisp) => applied.push([castMs, crisp]));
    pace.want([{ castMs: 67, crisp: true }]);
    should(pace.crisp()).equal(true);
    pace.want([{ castMs: 67, crisp: true }, {}]);
    pace.want([{ castMs: 67, crisp: true }, {}]);
    should(pace.crisp()).equal(true);
    clock.advance(1_000);
    should(pace.crisp()).equal(false);
    should(applied).deepEqual([
      [67, true],
      [66, false],
    ]);
  });
});
