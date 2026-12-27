/** What Status draws from the climbs the daemon sends: the viewer's hours and days, the line, the mark. Invented numbers only. */
import { describe, expect, it } from 'bun:test';
import { burnViews } from '../../../../app/features/status/status-section.tsx';

const HOUR = 3_600_000;
const ZONE = 'America/Los_Angeles';
const NOW = Date.parse('2026-12-27T20:30:00Z');
const maker = (
  over: Partial<{
    kind: 'claude' | 'codex';
    rises: { at: number; points: number }[];
    unknownSize: string[];
    held: number;
  }> = {},
) => ({
  kind: 'claude' as const,
  rises: [] as { at: number; points: number }[],
  unknownSize: [] as string[],
  held: 2,
  ...over,
});

describe('burnViews', () => {
  it('puts each climb in the viewer’s hour and day, and says the speed in Ultras', () => {
    const rises = [
      { at: NOW - HOUR, points: 14 },
      { at: NOW - 2 * 24 * HOUR, points: 56 },
    ];
    const view = burnViews({ format: 1, makers: [maker({ rises })] }, NOW, ZONE).get('claude');
    expect(view?.hours[22]).toBe(14);
    expect(view?.days[11]).toBe(56);
    expect(view?.unit).toBe('one Ultra week');
    // 70 points over the last 7 days = 0.7 Ultras.
    expect(view?.line).toBe('At this speed the week needs 0.7 Ultras; you have 2.');
  });
  it('says no line when nothing was spent or no week is held, and keeps the names of unknown plans', () => {
    const views = burnViews(
      {
        format: 1,
        makers: [
          maker({ unknownSize: ['x'] }),
          maker({ kind: 'codex', held: 0, rises: [{ at: NOW - HOUR, points: 5 }] }),
        ],
      },
      NOW,
      ZONE,
    );
    expect(views.get('claude')?.line).toBeUndefined();
    expect(views.get('claude')?.unknown).toEqual(['x']);
    expect(views.get('chatgpt')?.line).toBeUndefined();
  });
  it('Codex is one week of its own, with no Ultra word', () => {
    const view = burnViews(
      { format: 1, makers: [maker({ kind: 'codex', held: 1, rises: [{ at: NOW - HOUR, points: 50 }] })] },
      NOW,
      ZONE,
    ).get('chatgpt');
    expect(view?.unit).toBe('one week');
    expect(view?.line).toBe('At this speed the week needs 0.5 weeks; you have 1.');
    expect(JSON.stringify(view)).not.toContain('Ultra');
  });
  it('the mark is drawn only on Claude, and only once the end of the double quota is inside the bars', () => {
    const before = burnViews({ format: 1, makers: [maker(), maker({ kind: 'codex' })] }, NOW, ZONE);
    expect(before.get('claude')?.dayMark).toBeUndefined();
    const after = Date.parse('2027-01-05T20:30:00Z');
    const views = burnViews({ format: 1, makers: [maker(), maker({ kind: 'codex' })] }, after, ZONE);
    expect(views.get('claude')?.dayMark).toBe(11);
    expect(views.get('claude')?.hourMark).toBeUndefined();
    expect(views.get('chatgpt')?.dayMark).toBeUndefined();
    const sameDay = Date.parse('2027-01-04T01:30:00Z');
    expect(burnViews({ format: 1, makers: [maker()] }, sameDay, ZONE).get('claude')?.hourMark).toBe(22);
  });
});
