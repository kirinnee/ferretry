/** The small readers an ask screen leans on: how long ago, Pacific moments, the ask a link names, and where rows link to. */

import { afterEach, describe, expect, it } from 'bun:test';
import { ScreenHrefProvider } from '@ferretry/app';
import { ensureDom, type Mounted, mount } from '@ferretry/app/testing';
import { type AgendaLinks, useAgendaLinks } from '../../../app/lib/agenda-links.ts';
import { askFromSearch } from '../../../app/lib/ask-link.ts';
import { askAge, pacificClock, pacificMoment } from '../../../app/lib/ask-time.ts';

ensureDom();

describe('askAge', () => {
  const NOW = Date.parse('2026-12-09T12:00:00.000Z');
  const ago = (ms: number): string => new Date(NOW - ms).toISOString();
  it('says the shortest honest words', () => {
    expect(askAge(ago(20_000), NOW)).toBe('now');
    expect(askAge(ago(5 * 60_000), NOW)).toBe('5m');
    expect(askAge(ago(59 * 60_000), NOW)).toBe('59m');
    expect(askAge(ago(3 * 3_600_000 + 1), NOW)).toBe('3h');
    expect(askAge(ago(2 * 86_400_000), NOW)).toBe('2d');
  });
  it('reads a time in the future as now, and a time it cannot read as nothing', () => {
    expect(askAge(new Date(NOW + 60 * 60_000).toISOString(), NOW)).toBe('now');
    expect(askAge('not a time', NOW)).toBe('');
  });
  it('measures from the clock when none is given', () => {
    expect(askAge(new Date(Date.now() - 5 * 60_000).toISOString())).toBe('5m');
  });
});

describe('Pacific moments', () => {
  it('draws a clock time and a snooze moment in the owner’s Pacific time, whatever the host zone', () => {
    // 18:42 UTC on 9 December is 10:42 in Pacific standard time.
    expect(pacificClock('2026-12-09T18:42:00.000Z')).toBe('10:42 AM');
    expect(pacificClock(Date.parse('2026-12-09T23:05:00.000Z'))).toBe('3:05 PM');
    expect(pacificMoment('2026-12-09T23:42:00.000Z')).toBe('Dec 9, 3:42 PM');
    // Daylight time in July: seven hours behind, not eight.
    expect(pacificMoment('2026-07-01T19:00:00.000Z')).toBe('Jul 1, 12:00 PM');
  });
});

describe('the ask a link names', () => {
  it('reads ?ask= from the address', () => {
    expect(askFromSearch('?ask=A3')).toBe('A3');
    expect(askFromSearch('?x=1&ask=A12')).toBe('A12');
  });
  it('is null for none, an empty one or a malformed id', () => {
    expect(askFromSearch('')).toBeNull();
    expect(askFromSearch('?other=A3')).toBeNull();
    expect(askFromSearch('?ask=')).toBeNull();
    expect(askFromSearch('?ask=../etc')).toBeNull();
  });
});

describe('where an Agenda row links to', () => {
  let mounted: Mounted | null = null;
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });
  const linksUnder = async (href: (...args: unknown[]) => string | undefined): Promise<AgendaLinks> => {
    let seen: AgendaLinks | undefined;
    const Probe = () => {
      seen = useAgendaLinks();
      return null;
    };
    mounted = await mount(
      <ScreenHrefProvider href={href as never}>
        <Probe />
      </ScreenHrefProvider>,
    );
    if (seen === undefined) throw new Error('no links');
    return seen;
  };

  it('asks the shell’s route table for every screen it can, and hard-codes no other plugin’s screen', async () => {
    const asked: string[] = [];
    const links = await linksUnder((daemon, plugin, screen, params) => {
      asked.push(`${String(daemon)}|${String(plugin)}.${String(screen)}|${JSON.stringify(params ?? {})}`);
      return `/spelled/${String(plugin)}/${String(screen)}`;
    });
    expect(links.chat('d1', 'f1')).toBe('/spelled/conversation/chat');
    expect(links.agenda('d1')).toBe('/spelled/agenda/agenda');
    expect(links.ask('d1', 'f1', 'A3')).toBe('/spelled/agenda/agenda-ask');
    expect(links.card('d1', 'T9')).toBe('/spelled/board/card');
    expect(asked).toEqual([
      'd1|conversation.chat|{"ferret":"f1"}',
      'd1|agenda.agenda|{}',
      'd1|agenda.agenda-ask|{"ferret":"f1","ask":"A3"}',
      'd1|board.card|{"id":"T9"}',
    ]);
  });

  it('falls back to the Agenda’s own pages where no plugin declares the screen, and to no card', async () => {
    const links = await linksUnder(() => undefined);
    expect(links.chat('d 1', 'f1')).toBe('/d/d%201/agenda');
    expect(links.agenda('d 1')).toBe('/d/d%201/agenda');
    expect(links.ask('d 1', 'f/1', 'A3')).toBe('/d/d%201/agenda/f%2F1/A3');
    expect(links.card('d1', 'T9')).toBeUndefined();
  });
});
