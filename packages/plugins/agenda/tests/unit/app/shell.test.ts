import { describe, expect, it } from 'bun:test';
import { agendaDeepLinkFromFragment, displayCallsign, parseTaskName } from '../../../app/shell.ts';

const DAEMON = `fy_daemon_${'a'.repeat(43)}`;

describe('the ask a link names', () => {
  it('reads the ask, the ferret and the machine', () => {
    expect(agendaDeepLinkFromFragment(`#agenda/A3?session=f1&machine=${DAEMON}`)).toEqual({
      id: 'A3',
      sessionId: 'f1',
      machine: DAEMON as never,
    });
    expect(agendaDeepLinkFromFragment('agenda/A3')).toEqual({ id: 'A3' });
    expect(agendaDeepLinkFromFragment('#agenda/A3?session=%20')).toEqual({ id: 'A3' });
  });

  it('is nothing for another fragment, an id that is not one, a bad escape or a machine that is not a daemon id', () => {
    expect(agendaDeepLinkFromFragment('#join/x')).toBeNull();
    expect(agendaDeepLinkFromFragment('#agenda/nope')).toBeNull();
    expect(agendaDeepLinkFromFragment('#agenda/%E0%A4%A')).toBeNull();
    expect(agendaDeepLinkFromFragment('#agenda/A3?machine=laptop')).toBeNull();
  });
});

describe('a ferret’s name', () => {
  it('splits a bracketed prefix from the task', () => {
    expect(parseTaskName('[Hayden] Fix the scroller')).toEqual({ prefix: 'Hayden', task: 'Fix the scroller' });
    expect(parseTaskName('Fix it')).toEqual({ prefix: null, task: 'Fix it' });
    expect(parseTaskName('[Only]')).toEqual({ prefix: null, task: 'Only' });
    expect(parseTaskName('[ ] x')).toEqual({ prefix: null, task: 'x' });
    expect(parseTaskName('  ')).toEqual({ prefix: null, task: '' });
    expect(parseTaskName(undefined)).toEqual({ prefix: null, task: '' });
  });

  it('title-cases a callsign, and shows a system one as its hex digits', () => {
    expect(displayCallsign('ms-98')).toBe('Ms-98');
    expect(displayCallsign('a--b')).toBe('A--B');
    expect(displayCallsign('warden-00002a')).toBe('warden-00002A');
    expect(displayCallsign('warden-000000')).toBe('Warden-000000');
    expect(displayCallsign('  ')).toBe('');
    expect(displayCallsign(null)).toBe('');
  });
});
