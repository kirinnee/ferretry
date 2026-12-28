/** One page's cast follows the quickest wish of its viewers, changes at most once a second, and a viewer that leaves takes its wish along. */
import { describe, it } from 'bun:test';
import should from 'should';
import type { FrameClock, FrameTimer } from '../../../daemon/stream/contracts.ts';
import {
  CAST_PACE_CHANGE_MS,
  CastPace,
  castMsOf,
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
    pace.want([34]);
    should(applied).deepEqual([34]);
    should(pace.current()).equal(34);
  });

  it('applies nothing when the wishes come to the pace already in effect', () => {
    const { applied, pace } = build();
    pace.want([undefined]);
    pace.want([ORDINARY_CAST_MS, 200]);
    should(applied).deepEqual([]);
  });

  it('holds a second change until the second is over, and then puts in effect the newest wish only', () => {
    const { clock, applied, pace } = build();
    pace.want([34]);
    clock.advance(100);
    pace.want([200]);
    pace.want([100]);
    should(applied).deepEqual([34]);
    should(clock.armed).equal(CAST_PACE_CHANGE_MS - 100);
    clock.advance(CAST_PACE_CHANGE_MS - 100);
    should(applied).deepEqual([34, 100]);
    should(pace.current()).equal(100);
  });

  it('puts nothing in effect when the wishes are back where they were by the time the second is over', () => {
    const { clock, applied, pace } = build();
    pace.want([34]);
    clock.advance(100);
    pace.want([200]);
    pace.want([34]);
    clock.advance(CAST_PACE_CHANGE_MS);
    should(applied).deepEqual([34]);
  });

  it('puts a change in effect at once when the last change is a second old', () => {
    const { clock, applied, pace } = build();
    pace.want([34]);
    clock.advance(CAST_PACE_CHANGE_MS);
    pace.want([120]);
    should(applied).deepEqual([34, 120]);
  });

  it('says nothing more after it is disposed, and leaves no timer behind', () => {
    const { clock, applied, pace } = build();
    pace.want([34]);
    clock.advance(10);
    pace.want([200]);
    should(clock.armed).not.be.undefined();
    pace.dispose();
    should(clock.cancelled).equal(1);
    pace.want([100]);
    clock.advance(CAST_PACE_CHANGE_MS);
    should(applied).deepEqual([34]);
  });
});
