/** What Status draws from the climbs the daemon sends: the viewer's quarters, hours and days in credits, the line, the bars not read. Invented numbers only. */
import { describe, expect, it } from 'bun:test';
import { type CreditsKind, creditViews } from '@ferretry/plugin-logins/contract';
import { burnViews, usedWords } from '../../../../app/features/status/status-section.tsx';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ZONE = 'America/Los_Angeles';
const NOW = Date.parse('2026-12-27T20:30:00Z');
type Maker = {
  kind: string;
  rises: { at: number; points: number }[];
  unknownSize: string[];
  apart: { at: number; points: number }[];
  sized: string[];
  held: number;
  since?: number;
};
const maker = (over: Partial<Maker> = {}): Maker => ({
  kind: 'claude',
  rises: [],
  unknownSize: [],
  apart: [],
  sized: ['a'],
  held: 2,
  since: NOW - 20 * DAY,
  ...over,
});
/** Two Ultra weeks held = 20 credits, 16 of them left. */
const claudeCredits: CreditsKind = {
  id: 'claude',
  label: 'Claude',
  unit: '1 credit = a week of a $20 plan (Claude Pro, Codex Plus)',
  total: 20,
  left: 16,
  percent: 80,
  line: '16 of 20 credits left',
  becomes: 'Sun 1:30 PM: 80% becomes 100%',
  back: [],
  counted: 2,
  notKnown: [],
};
const codexCredits: CreditsKind = {
  ...claudeCredits,
  id: 'chatgpt',
  label: 'Codex',
  unit: '1 credit = a week of a $20 plan (Claude Pro, Codex Plus)',
};
const views = (makers: Maker[], credits: readonly CreditsKind[] = [claudeCredits, codexCredits], now = NOW) =>
  burnViews({ format: 1, makers }, credits, now, ZONE);

describe('burnViews', () => {
  it('puts each climb in the viewer’s quarter hour, hour and day, in credits (10 points of an Ultra week are one credit)', () => {
    const view = views([
      maker({
        rises: [
          { at: NOW - HOUR, points: 14 },
          { at: NOW - 2 * DAY, points: 56 },
        ],
      }),
    ]).get('claude');
    expect(view?.hours[22]).toBe(1.4);
    expect(view?.quarters[91]).toBe(1.4);
    expect(view?.days[11]).toBe(5.6);
    expect(view?.unit).toBe('1 credit = a week of a $20 plan (Claude Pro, Codex Plus)');
    expect(view?.quarterFrom).toBe(0);
    expect(view?.hourFrom).toBe(0);
    expect(view?.dayFrom).toBe(0);
  });
  it('says a used amount in credits and in percent of the total, never finer than was read', () => {
    const view = views([maker()]).get('claude');
    expect(view?.words(1.4)).toBe('1.4 credits, 7%');
    expect(view?.words(1)).toBe('1 credit, 5%');
    expect(view?.words(0.004)).toBe('<0.01 credits, <1%');
    expect(usedWords(2, undefined)).toBe('2 credits');
    expect(usedWords(2, 0)).toBe('2 credits');
  });
  it('says what the last 7 FINISHED days used, in words that name what is counted: today so far is left out', () => {
    // 3 finished days of 20 points each and 90 today: 60 points = 6 credits needed (today's 90 would make it 15).
    const rises = [
      { at: NOW - 1 * DAY, points: 20 },
      { at: NOW - 2 * DAY, points: 20 },
      { at: NOW - 3 * DAY, points: 20 },
      { at: NOW - HOUR, points: 90 },
    ];
    expect(views([maker({ rises })]).get('claude')?.line).toBe(
      'In the last 7 full days you used 6 credits; you have 20 a week.',
    );
  });
  it('before a whole day was read there is no sentence of days, and the line says since when: one day of readings', () => {
    const view = views([maker({ since: NOW - HOUR, rises: [{ at: NOW - HOUR / 2, points: 30 }] })]).get('claude');
    expect(view?.line).toBe('Counted since Dec 27. The last days are said once a day is whole.');
    expect(view?.dayFrom).toBe(13);
    expect(view?.hourFrom).toBe(22);
    expect(view?.quarterFrom).toBe(91);
  });
  it('says the TRUE number of days read whole: 8 days read is 7, 6 days read is 5, one whole day is "1 full day"', () => {
    const rises = [{ at: NOW - 2 * DAY, points: 70 }];
    expect(views([maker({ since: NOW - 8 * DAY, rises })]).get('claude')?.line).toBe(
      'In the last 7 full days you used 7 credits; you have 20 a week.',
    );
    expect(views([maker({ since: NOW - 6 * DAY, rises })]).get('claude')?.line).toBe(
      'In the last 5 full days you used 7 credits; you have 20 a week.',
    );
    expect(views([maker({ since: NOW - 2 * DAY, rises: [{ at: NOW - DAY, points: 30 }] })]).get('claude')?.line).toBe(
      'In the last 1 full day you used 3 credits; you have 20 a week.',
    );
  });
  it('a maker with no reading yet says counting starts with the next one, and draws every bar as not read', () => {
    const view = views([maker({ since: undefined })]).get('claude');
    expect(view?.line).toBe('Counting starts with the next reading.');
    expect(view?.dayFrom).toBe(14);
    expect(view?.hourFrom).toBe(24);
    expect(view?.quarterFrom).toBe(96);
  });
  it('says no line when nothing was spent or no week is held, and keeps the names of logins of unknown size', () => {
    expect(views([maker({ unknownSize: ['x'] })]).get('claude')?.line).toBeUndefined();
    // A login of unknown size is drawn by itself in percent of one week, beside the credits of the others.
    const apartView = views([maker({ unknownSize: ['x'], apart: [{ at: NOW - HOUR / 2, points: 40 }] })]).get('claude');
    expect(apartView?.sized).toBe(true);
    expect(apartView?.apart?.hours.at(-1)).toBe(40);
    expect(apartView?.apart?.words(40)).toBe('40% of one week');
    expect(apartView?.apart?.words(0.4)).toBe('<1% of one week');
    // Only logins of unknown size: no credits are drawn at all, and what was used is still there, never "nothing".
    const only = views([
      maker({ sized: [], held: 0, unknownSize: ['x'], apart: [{ at: NOW - HOUR / 2, points: 40 }] }),
    ]).get('claude');
    expect(only?.sized).toBe(false);
    expect(only?.apart?.hours.at(-1)).toBe(40);
    expect(views([maker()]).get('claude')?.apart).toBeUndefined();
    expect(views([maker({ held: 0, rises: [{ at: NOW - 2 * DAY, points: 5 }] })]).get('claude')?.line).toBeUndefined();
  });
  it('Codex is counted in the same unit as Claude (a week of a $20 plan), under its own block id, and a maker with no credits has no total in words', () => {
    const view = views([maker({ kind: 'chatgpt', held: 0.1, rises: [{ at: NOW - 2 * DAY, points: 5 }] })]).get(
      'chatgpt',
    );
    expect(view?.unit).toBe('1 credit = a week of a $20 plan (Claude Pro, Codex Plus)');
    expect(view?.days[11]).toBe(0.5);
    const none = views([maker({ kind: 'chatgpt' })], []).get('chatgpt');
    expect(none?.unit).toBe('');
    expect(none?.words(1)).toBe('1 credit');
  });
  it('says the quarter, hour or day of each bar in the viewer’s zone, the last bar being now’s quarter, hour and today', () => {
    const view = views([maker()]).get('claude');
    expect(view?.quarterLabels).toHaveLength(96);
    expect(view?.hourLabels).toHaveLength(24);
    expect(view?.dayLabels).toHaveLength(14);
    expect(view?.quarterLabels[95]).toBe('Sun 12:30 PM');
    expect(view?.quarterLabels[94]).toBe('Sun 12:15 PM');
    expect(view?.hourLabels[23]).toBe('Sun 12 PM');
    expect(view?.hourLabels[22]).toBe('Sun 11 AM');
    expect(view?.dayLabels[13]).toBe('Today');
    expect(view?.dayLabels[12]).toBe('Sat, Dec 26');
    expect(view?.dayLabels[0]).toBe('Mon, Dec 14');
  });
  it('no mark is drawn for anybody', () => {
    expect(JSON.stringify(views([maker()]).get('claude'))).not.toContain('Mark');
  });
});

describe('creditViews', () => {
  it('hands the page the line, the refreshes in words, the unit, and who is counted apart', () => {
    const view = creditViews([
      {
        ...claudeCredits,
        back: [{ at: NOW + HOUR, words: 'Sun 1:30 PM +4 (20%)' }],
        notKnown: [{ id: 'a', name: 'a' }],
      },
    ]).get('claude');
    expect(view).toEqual({
      line: '16 of 20 credits left',
      percent: 80,
      becomes: 'Sun 1:30 PM: 80% becomes 100%',
      back: ['Sun 1:30 PM +4 (20%)'],
      unit: '1 credit = a week of a $20 plan (Claude Pro, Codex Plus)',
      notKnown: 'Size not known for a: counted apart',
      counted: 2,
    });
  });
  it('says no total line and no counted-apart line where there is none', () => {
    const { line: _line, percent: _percent, becomes: _becomes, ...bare } = claudeCredits;
    const view = creditViews([bare]).get('claude');
    expect(view).toEqual({ back: [], unit: '1 credit = a week of a $20 plan (Claude Pro, Codex Plus)', counted: 2 });
  });
});
