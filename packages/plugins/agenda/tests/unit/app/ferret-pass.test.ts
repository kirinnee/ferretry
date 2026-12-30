/** HIS WAY THROUGH ONE FERRET'S ITEMS (`lib/ferret-pass.ts`): what was skipped, when it is the end, and how long that is news. */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ferretPass } from '../../../app/lib/ferret-pass.ts';
import { unitClock } from '../../support/app/unit-clock.ts';

const NOVA = 'd1/nova';
const REMY = 'd1/remy';
const skipped = (of: string) => [...ferretPass.skippedOf(of)];

beforeEach(() => unitClock.hold());
afterEach(() => {
  for (const of of [NOVA, REMY]) ferretPass.again(of);
  unitClock.release();
});

describe('his way through one ferret’s items', () => {
  it('keeps what he skipped, and takes one out when he stands on it again', () => {
    ferretPass.skip(NOVA, 'A1');
    ferretPass.skip(NOVA, 'A2');
    expect(skipped(NOVA)).toEqual(['A1', 'A2']);
    ferretPass.at(NOVA, 'A1');
    expect(skipped(NOVA)).toEqual(['A2']);
    ferretPass.at(NOVA, 'A9');
    expect(skipped(NOVA)).toEqual(['A2']);
  });

  it('is of one ferret at a time', () => {
    ferretPass.skip(NOVA, 'A1');
    ferretPass.at(REMY, 'A5');
    ferretPass.again(REMY);
    ferretPass.away(REMY);
    expect(skipped(NOVA)).toEqual(['A1']);
    ferretPass.skip(REMY, 'A5');
    expect(skipped(NOVA)).toEqual([]);
    expect(ferretPass.of(NOVA)).toBeUndefined();
    expect(skipped(REMY)).toEqual(['A5']);
  });

  it('is news for eight seconds; the end itself stays until he goes on, puts it away or begins anew', () => {
    ferretPass.skip(NOVA, 'A1');
    ferretPass.end(NOVA);
    expect(ferretPass.of(NOVA)).toMatchObject({ ended: true, news: true });
    unitClock.advance(7_999);
    expect(ferretPass.of(NOVA)?.news).toBe(true);
    unitClock.advance(1);
    expect(ferretPass.of(NOVA)).toMatchObject({ ended: true, news: false });
    ferretPass.away(NOVA);
    expect(ferretPass.of(NOVA)).toMatchObject({ ended: false });
    expect(skipped(NOVA), 'put away is not looked at').toEqual(['A1']);
    ferretPass.end(NOVA);
    ferretPass.at(NOVA, 'A2');
    expect(ferretPass.of(NOVA)).toMatchObject({ ended: false, news: false });
    ferretPass.end(NOVA);
    ferretPass.again(NOVA);
    expect(ferretPass.of(NOVA)).toBeUndefined();
  });

  it('tells who listens, once for each change and not for none', () => {
    let told = 0;
    const stop = ferretPass.subscribe(() => {
      told += 1;
    });
    ferretPass.at(NOVA, 'A1');
    ferretPass.away(NOVA);
    ferretPass.again(NOVA);
    expect(told).toBe(0);
    ferretPass.end(NOVA);
    unitClock.advance(8_000);
    expect(told).toBe(2);
    stop();
    ferretPass.end(NOVA);
    expect(told).toBe(2);
  });
});
