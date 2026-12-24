import { describe, expect, it } from 'bun:test';
import { backAt, LATER_CHOICES, ownTime, tomorrowNine } from '../../../app/lib/later-times.ts';
import { laterStamp, swipeHint } from '../../../app/features/deck/deck-words.ts';

describe('tomorrow at 9', () => {
  it('is the next calendar day at 9:00 on the device clock, however late it is', () => {
    for (const now of [new Date(2026, 5, 10, 0, 1), new Date(2026, 5, 10, 8, 59), new Date(2026, 5, 10, 23, 59, 59)]) {
      const at = tomorrowNine(now);
      expect([at.getFullYear(), at.getMonth(), at.getDate(), at.getHours(), at.getMinutes()]).toEqual([
        2026, 5, 11, 9, 0,
      ]);
      expect(at.getTime()).toBeGreaterThan(now.getTime());
    }
  });
  it('rolls over a month and a year', () => {
    expect(tomorrowNine(new Date(2026, 11, 31, 22, 0)).getDate()).toBe(1);
    expect(tomorrowNine(new Date(2026, 11, 31, 22, 0)).getFullYear()).toBe(2027);
    expect(tomorrowNine(new Date(2026, 1, 28, 12, 0)).getMonth()).toBe(2);
  });
  it('stays at 9:00 on the wall through a clock change (the days the zone moves its hour)', () => {
    for (const day of [8, 9, 10, 29, 30, 31])
      for (const month of [2, 9, 10]) {
        const at = tomorrowNine(new Date(2026, month, day, 20, 0));
        expect([at.getHours(), at.getMinutes()]).toEqual([9, 0]);
      }
  });
});

describe('hours from now', () => {
  it('are hours of real time', () => {
    const now = new Date(2026, 5, 10, 12, 0);
    const [hour, four] = LATER_CHOICES;
    expect((hour?.at(now).getTime() ?? 0) - now.getTime()).toBe(3_600_000);
    expect((four?.at(now).getTime() ?? 0) - now.getTime()).toBe(4 * 3_600_000);
    expect(LATER_CHOICES.map(each => each.label)).toEqual(['1 hour', '4 hours', 'Tomorrow 9 AM']);
  });
});

describe("the owner's own time", () => {
  const now = new Date(2026, 5, 10, 12, 0);
  it('reads the device field as local time', () => {
    const at = ownTime('2026-06-12T07:30', now);
    expect(at && [at.getDate(), at.getHours(), at.getMinutes()]).toEqual([12, 7, 30]);
  });
  it('refuses what is not ahead, not a time, or not a date', () => {
    expect(ownTime('2026-06-10T11:59', now)).toBeUndefined();
    expect(ownTime('2026-06-10T12:00', now)).toBeUndefined();
    expect(ownTime('soon', now)).toBeUndefined();
    expect(ownTime('2026-04-31T09:00', now)).toBeUndefined();
    expect(ownTime('', now)).toBeUndefined();
  });
});

describe('how the bar says when', () => {
  const now = new Date(2026, 5, 10, 23, 30);
  it('says tomorrow across midnight, and today for a later hour', () => {
    expect(backAt(tomorrowNine(now), now)).toBe('9:00 AM tomorrow');
    expect(backAt(new Date(2026, 5, 11, 0, 30), now)).toBe('12:30 AM tomorrow');
    expect(backAt(new Date(2026, 5, 10, 23, 45), now)).toBe('11:45 PM today');
    expect(backAt(new Date(2026, 5, 13, 9, 0), now)).toContain('Sat');
  });
});

describe('what a Later swipe says while the finger is down', () => {
  const now = new Date(2026, 11, 23, 15, 0, 0);
  it('names the day and the hour of the usual Later', () => {
    expect(laterStamp(new Date(2026, 11, 24, 9, 0, 0), now)).toBe('Later: tomorrow 9 AM');
    expect(laterStamp(new Date(2026, 11, 23, 19, 0, 0), now)).toBe('Later: today 7 PM');
    expect(laterStamp(new Date(2026, 11, 24, 9, 30, 0), now)).toBe('Later: tomorrow 9:30 AM');
  });
});

describe('the line that says a card can be swiped', () => {
  it('is made from the settings: a side set to Nothing is not named, both Nothing says nothing', () => {
    expect(swipeHint('skip', 'later')).toBe('Swipe left: skip. Right: later.');
    expect(swipeHint('later', 'skip')).toBe('Swipe left: later. Right: skip.');
    expect(swipeHint('skip', 'nothing')).toBe('Swipe left: skip.');
    expect(swipeHint('nothing', 'later')).toBe('Swipe right: later.');
    expect(swipeHint('nothing', 'nothing')).toBeNull();
  });
});
