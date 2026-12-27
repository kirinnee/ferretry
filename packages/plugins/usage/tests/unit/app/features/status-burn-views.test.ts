/** What Status draws from the climbs the daemon sends: the viewer's hours and days, the line, the bars not read. Invented numbers only. */
import { describe, expect, it } from 'bun:test';
import { burnViews } from '../../../../app/features/status/status-section.tsx';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ZONE = 'America/Los_Angeles';
const NOW = Date.parse('2026-12-27T20:30:00Z');
type Maker = {
  kind: string;
  rises: { at: number; points: number }[];
  unknownSize: string[];
  held: number;
  since?: number;
};
const maker = (over: Partial<Maker> = {}): Maker => ({
  kind: 'claude',
  rises: [],
  unknownSize: [],
  held: 2,
  since: NOW - 20 * DAY,
  ...over,
});
const views = (makers: Maker[], now = NOW) => burnViews({ format: 1, makers }, now, ZONE);

describe('burnViews', () => {
  it('puts each climb in the viewer’s hour and day', () => {
    const view = views([
      maker({
        rises: [
          { at: NOW - HOUR, points: 14 },
          { at: NOW - 2 * DAY, points: 56 },
        ],
      }),
    ]).get('claude');
    expect(view?.hours[22]).toBe(14);
    expect(view?.days[11]).toBe(56);
    expect(view?.unit).toBe('one Ultra week');
    expect(view?.hourFrom).toBe(0);
    expect(view?.dayFrom).toBe(0);
  });
  it('says the speed from the last 7 FINISHED days only: today so far is left out', () => {
    // 3 finished days of 20 each and 90 today: 60 points = 0.6 Ultras (today's 90 would make it 1.5).
    const rises = [
      { at: NOW - 1 * DAY, points: 20 },
      { at: NOW - 2 * DAY, points: 20 },
      { at: NOW - 3 * DAY, points: 20 },
      { at: NOW - HOUR, points: 90 },
    ];
    expect(views([maker({ rises })]).get('claude')?.line).toBe('At this speed the week needs 0.6 Ultras; you have 2.');
  });
  it('before 7 whole days were read there is no speed, and the line says since when: one day of readings', () => {
    const view = views([maker({ since: NOW - HOUR, rises: [{ at: NOW - HOUR / 2, points: 30 }] })]).get('claude');
    expect(view?.line).toBe('Counted since Dec 27. The speed comes after 7 days.');
    expect(view?.dayFrom).toBe(13);
    expect(view?.hourFrom).toBe(22);
  });
  it('8 days of readings is enough for the line; 7 days is not', () => {
    const rises = [{ at: NOW - 2 * DAY, points: 70 }];
    expect(views([maker({ since: NOW - 8 * DAY, rises })]).get('claude')?.line).toBe(
      'At this speed the week needs 0.7 Ultras; you have 2.',
    );
    expect(views([maker({ since: NOW - 6 * DAY, rises })]).get('claude')?.line).toContain('Counted since Dec 21.');
  });
  it('a maker with no reading yet says counting starts with the next one, and draws every bar as not read', () => {
    const view = views([maker({ since: undefined })]).get('claude');
    expect(view?.line).toBe('Counting starts with the next reading.');
    expect(view?.dayFrom).toBe(14);
    expect(view?.hourFrom).toBe(24);
  });
  it('says no line when nothing was spent or no week is held, and keeps the names of unknown plans', () => {
    expect(views([maker({ unknownSize: ['x'] })]).get('claude')?.line).toBeUndefined();
    expect(views([maker({ unknownSize: ['x'] })]).get('claude')?.unknown).toEqual(['x']);
    expect(views([maker({ held: 0, rises: [{ at: NOW - 2 * DAY, points: 5 }] })]).get('claude')?.line).toBeUndefined();
  });
  it('ChatGPT is one week of its own, with no Ultra word, under its own block id', () => {
    const view = views([maker({ kind: 'chatgpt', held: 1, rises: [{ at: NOW - 2 * DAY, points: 50 }] })]).get(
      'chatgpt',
    );
    expect(view?.unit).toBe('one week');
    expect(view?.line).toBe('At this speed the week needs 0.5 weeks; you have 1.');
    expect(JSON.stringify(view)).not.toContain('Ultra');
  });
  it('says the hour or day of each bar in the viewer’s zone, the last bar being now’s hour and today', () => {
    const view = views([maker()]).get('claude');
    expect(view?.hourLabels).toHaveLength(24);
    expect(view?.dayLabels).toHaveLength(14);
    expect(view?.hourLabels[23]).toBe('Sun 12 PM');
    expect(view?.hourLabels[22]).toBe('Sun 11 AM');
    expect(view?.dayLabels[13]).toBe('Today');
    expect(view?.dayLabels[12]).toBe('Sat, Dec 26');
    expect(view?.dayLabels[0]).toBe('Sun, Dec 14');
  });
  it('no mark is drawn for anybody', () => {
    expect(JSON.stringify(views([maker()]).get('claude'))).not.toContain('Mark');
  });
});
